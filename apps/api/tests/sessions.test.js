import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { CODE_BYTES, IO_BYTES } from '@bugnary/shared';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Session, TraceChunk } from '@bugnary/shared/models';
import { User } from '../src/models/User.js';
import { createSessionQueue, LOCAL_REDIS_URL } from '../src/queues/sessions.js';
import { STRESS_CREATE_LIMIT } from '../src/routes/stressTests.js';
import { CREATE_LIMIT } from '../src/routes/sessions.js';

const secret = randomBytes(32);
const database = 'bugnary_test_' + randomUUID().replaceAll('-', '');
const submission = {
  site: 'web', language: 'C++17', problemId: 'example',
  code: 'opaque test text', input: '1 2\n', expected: '3\n',
};
let producer, api, owner, other;

async function account(name) {
  const user = await User.create({
    name, email: name + '@example.org', passwordHash: randomBytes(32).toString('hex'),
  });
  const token = jwt.sign({}, secret, { subject: user.id, expiresIn: '5m' });
  return { id: user.id, auth: 'Bearer ' + token };
}

beforeAll(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017', {
    dbName: database, serverSelectionTimeoutMS: 4000,
  });
  owner = await account('owner');
  other = await account('other');
  producer = createSessionQueue(LOCAL_REDIS_URL, database);
  await producer.queue.waitUntilReady();
}, 10000);

beforeEach(() => {
  api = request(createApp(secret, producer));
});

afterAll(async () => {
  try {
    if (producer?.connection.status === 'ready' && producer.queue.name === database) {
      await producer.queue.obliterate({ force: true });
    }
  } finally {
    producer?.connection.disconnect();
    if (producer) await producer.queue.close();
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === database) {
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
});

test('concurrent producers share a bounded queue for sessions, stress and imports', async () => {
  const name = database + '_capacity';
  const first = createSessionQueue(LOCAL_REDIS_URL, name, 2);
  const second = createSessionQueue(LOCAL_REDIS_URL, name, 2);
  try {
    await Promise.all([first.queue.waitUntilReady(), second.queue.waitUntilReady()]);
    const results = await Promise.allSettled([first.enqueue('session1'), second.enqueueImport('import1'),
      first.enqueueStress('stress1'), second.enqueue('session2')]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter(r => r.reason?.code === 'QUEUE_FULL')).toHaveLength(2);
    const jobs = await first.queue.getWaiting();
    expect(jobs).toHaveLength(2);
    await jobs[0].remove();
    await second.enqueueStress('stress2');
    expect(await second.queue.getWaitingCount()).toBe(2);
  } finally {
    await first.queue.obliterate({ force: true });
    for (const producer of [first, second]) {
      await producer.queue.close();
      producer.connection.disconnect();
    }
  }
});

function create(body = submission, account = owner) {
  return api.post('/api/sessions').set('Authorization', account.auth).send(body);
}

function fetchSession(id, account = owner) {
  return api.get('/api/sessions/' + id).set('Authorization', account.auth);
}

test('creation persists only the authenticated owner and returns a queued ID', async () => {
  const { body } = await create().expect(201);
  expect(body).toEqual({ id: expect.stringMatching(/^[a-f0-9]{24}$/), status: 'queued' });
  const saved = await Session.findById(body.id).lean();
  expect(saved).toMatchObject({ ...submission, status: 'queued', error: null });
  expect(saved.userId.toString()).toBe(owner.id);
  expect(saved.createdAt).toBeInstanceOf(Date);
});

test('BullMQ receives only sessionId and the job stays waiting', async () => {
  const { body } = await create().expect(201);
  const job = await producer.queue.getJob(body.id);
  expect(job.data).toEqual({ sessionId: body.id });
  expect(await job.getState()).toBe('waiting');
});

test('owner fetches status only and omitted language defaults to C++17', async () => {
  const { body } = await create({ site: 'leetcode', code: 'text', input: '' }).expect(201);
  await fetchSession(body.id).expect(200, { ...body, error: null });
  expect((await Session.findById(body.id)).language).toBe('C++17');
});

test('only the owner can reopen a submitted draft', async () => {
  const { body } = await create().expect(201);
  const url = '/api/sessions/' + body.id + '/submission';
  await api.get(url).expect(401);
  await api.get(url).set('Authorization', other.auth).expect(404);
  const res = await api.get(url).set('Authorization', owner.auth).expect('Cache-Control', 'no-store').expect(200);
  expect(res.body).toEqual({ ...body, site: 'web', code: submission.code, input: submission.input,
    expected: submission.expected, error: null });
});

test('foreign and absent sessions are indistinguishable', async () => {
  const { body } = await create().expect(201);
  const foreign = await fetchSession(body.id, other).expect(404);
  const missing = await fetchSession(new mongoose.Types.ObjectId()).expect(404);
  expect(foreign.body).toEqual(missing.body);
  await fetchSession('invalid').expect(400);
});

test('invalid payloads, forged owners and status overrides never create records', async () => {
  const before = await Session.countDocuments();
  for (const bad of [
    { language: 'Python' }, { site: 'bad' }, { code: '  ' }, { input: 1 },
    { expected: [] }, { problemId: '' }, { userId: other.id }, { status: 'done' },
  ]) {
    await create({ ...submission, ...bad }).expect(400);
  }
  expect(await Session.countDocuments()).toBe(before);
});

test('enforces UTF-8 byte limits and accepts exact boundaries', async () => {
  await create({ ...submission, code: 'é'.repeat(CODE_BYTES / 2 + 1) }).expect(413);
  await create({ ...submission, input: 'a'.repeat(IO_BYTES + 1) }).expect(413);
  await create({ ...submission, expected: 'a'.repeat(IO_BYTES + 1) }).expect(413);
  await create({ ...submission, code: 'a'.repeat(CODE_BYTES),
    input: 'a'.repeat(IO_BYTES), expected: 'a'.repeat(IO_BYTES) }).expect(201);
});

test('creation quota is per user and does not limit fetches', async () => {
  let id;
  for (let i = 0; i < CREATE_LIMIT; i++) {
    const result = await create().expect(201);
    id = result.body.id;
  }
  await create().expect(429);
  await fetchSession(id).expect(200);
  await create(submission, other).expect(201);
});

test('unavailable Redis marks the saved session failed and returns 503', async () => {
  const disconnected = createSessionQueue(LOCAL_REDIS_URL, database);
  await disconnected.queue.waitUntilReady();
  await disconnected.queue.close();
  const ended = once(disconnected.connection, 'end');
  disconnected.connection.disconnect();
  await ended;
  api = request(createApp(secret, disconnected));
  const { body } = await create().expect(503);
  expect(body.status).toBe('failed');
  await fetchSession(body.id).expect(200, body);
  expect(await producer.queue.getJob(body.id)).toBeFalsy();
});

test('a rejected queue add records a generic error without backend details', async () => {
  const add = vi.spyOn(producer.queue, 'add').mockRejectedValueOnce(new Error('internal failure'));
  try {
    const { body } = await create().expect(503);
    expect(body.error).toBe('Session queue unavailable');
    expect((await Session.findById(body.id)).status).toBe('failed');
  } finally {
    add.mockRestore();
  }
});

test('both endpoints require a token', async () => {
  await api.post('/api/sessions').send(submission).expect(401);
  await api.get('/api/sessions/' + new mongoose.Types.ObjectId()).expect(401);
});

test('missing published chunks are retriable while an empty trace ends normally', async () => {
  const session = await Session.create({ ...submission, userId: owner.id, status: 'done', traceChunkCount: 2 });
  const path = '/api/sessions/' + session.id + '/trace?chunk=';
  const get = index => api.get(path + index).set('Authorization', owner.auth);
  await get(0).expect(503, { error: 'Trace chunk unavailable' });
  await get(1).expect(503);
  await get(2).expect(404);
  await api.get(path + 1).set('Authorization', other.auth).expect(404);
  await Session.updateOne({ _id: session.id }, { traceChunkCount: 0 });
  await get(0).expect(404);
  await Session.updateOne({ _id: session.id }, { $unset: { traceChunkCount: 1 } });
  await TraceChunk.create({ sessionId: session.id, generation: 0, index: 1, events: [] });
  await get(0).expect(503);
  await get(2).expect(404);
});

test('slice validates a positive step, owner and published generation across chunk boundaries', async () => {
  const session = await Session.create({ ...submission, userId: owner.id, status: 'runtime_error' });
  const data = { sessionId: session.id, generation: 0 };
  await TraceChunk.create([
    { ...data, index: 0, events: [{ step: 1, type: 'write' },
      { step: 250, type: 'branch', reads: [{ fromStep: 1 }] }] },
    { ...data, index: 1, events: [{ step: 251, type: 'write', controlledBy: 250,
      reads: [{ fromStep: 1 }, { fromStep: 2 }] }] },
    { ...data, generation: 1, index: 2, events: [{ step: 501, type: 'write' }] },
  ]);
  const path = '/api/sessions/' + session.id + '/slice';
  const get = query => api.get(path + query).set('Authorization', owner.auth);
  await api.get(path + '?step=251').expect(401);
  await api.get(path + '?step=251').set('Authorization', other.auth).expect(404);
  for (const query of ['', '?step=0', '?step=-2', '?step=1.5', '?step=20001', '?step=1&step=2', '?step=1&userId=x'])
    await get(query).expect(400);
  await get('?step=501').expect(404);
  await get('?step=250').expect(404);
  const { body } = await get('?step=251').expect(200);
  expect(body.steps).toEqual([1, 250, 251]);
  expect(body.missing).toEqual([{ from: 2, to: 251, kind: 'data' }]);
  expect(body.truncated).toBe(false);
  await Session.updateOne({ _id: session.id }, { status: 'running' });
  await get('?step=251').expect(404);
});

test('sort slices select a cell across chunks, validate the index and respect ownership', async () => {
  const session = await Session.create({ ...submission, userId: owner.id, status: 'done' });
  const data = { sessionId: session.id, generation: 0 };
  await TraceChunk.create([
    { ...data, index: 0, events: [1, 2, 3].map(step => ({ step, type: 'write' })) },
    { ...data, index: 1, events: [
      { step: 251, type: 'sort', oldValues: [7, 2, 7], value: [2, 7, 7], fromSteps: [1, 2, 3] },
      { step: 252, type: 'write', reads: [{ fromStep: 251, index: 2 }] },
    ] },
  ]);
  const path = '/api/sessions/' + session.id + '/slice?step=';
  const get = (query, user = owner) => api.get(path + query).set('Authorization', user.auth);
  await get('251&index=0', other).expect(404);
  await get('251&index=-1').expect(400);
  await get('251&index=3').expect(404);
  await get('251').expect(404);
  const unique = await get('251&index=0').expect(200);
  expect(unique.body.steps).toEqual([2, 251]);
  const ties = await get('252').expect(200);
  expect(ties.body.steps).toEqual([1, 3, 251, 252]);
  expect(ties.body.sorts[251]).toEqual([{ before: [0, 2], after: [2] }]);
});

const stressPath = '/api/stress-tests';
const stress = { code: 'solution', brute: 'reference', generator: 'generator', size: 5 };
const postStress = (body, user = owner) => api.post(stressPath).set('Authorization', user.auth).send(body);

test('stress jobs require login and restrict private results to the authenticated owner', async () => {
  await api.post(stressPath).send(stress).expect(401);
  const { body } = await postStress(stress).expect(201);
  expect(body.status).toBe('queued');
  const job = await producer.queue.getJob(body.id);
  expect(job.data).toEqual({ stressTestId: body.id });
  expect(job.name).toBe('stress');
  const url = stressPath + '/' + body.id;
  await api.get(url).expect(401);
  await api.get(url).set('Authorization', other.auth).expect(404);
  await api.get(url).set('Authorization', owner.auth).expect(200, { ...body, size: 5, tested: 0 });
  await api.get(stressPath + '/invalid').set('Authorization', owner.auth).expect(400);
});

test.each([
  [{ code: ' ' }, 400], [{ generator: '' }, 400], [{ brute: null }, 400],
  [{ size: 0 }, 400], [{ size: 1.5 }, 400], [{ size: 100001 }, 400],
  [{ size: '5' }, 400], [{ userId: 'spoofed' }, 400], [{ seeds: 999 }, 400],
  [{ brute: 'a'.repeat(CODE_BYTES + 1) }, 413],
])('stress payload validation case %#', async (changes, expected) => {
  await postStress({ ...stress, ...changes }).expect(expected);
});

test('stress rate limit is per account', async () => {
  for (let i = 0; i < STRESS_CREATE_LIMIT; i++) await postStress(stress).expect(201);
  await postStress(stress).expect(429);
  await postStress(stress, other).expect(201);
});

test('stress queue failure records a safe result', async () => {
  const add = vi.spyOn(producer.queue, 'add').mockRejectedValueOnce(new Error('private details'));
  try {
    const { body } = await postStress(stress).expect(503);
    const res = await api.get(stressPath + '/' + body.id).set('Authorization', owner.auth).expect(200);
    expect(res.body).toMatchObject({ status: 'failed', message: 'Stress-test queue unavailable' });
  } finally { add.mockRestore(); }
});

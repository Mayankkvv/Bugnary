import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import * as stress from '../../../sandbox/stress.js';
import mongoose from 'mongoose';
import request from 'supertest';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
  CodeforcesImport, Mistake, Problem, Revision, Session, StressTest, Submission, TraceChunk, User, withAccountWrite,
} from '@bugnary/shared/models';
import { createApiServer } from '../../api/src/socket.js';
import { createSessionQueue } from '../../api/src/queues/sessions.js';
import { cleanTraces, retentionDays } from '../src/retention.js';
import { createWorker } from '../src/worker.js';

const database = 'bugnary_delete_test_' + randomUUID().replaceAll('-', '');
const secret = randomBytes(32);
const path = '/api/account';
let producer, live, api, url, problem;

beforeAll(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: database, serverSelectionTimeoutMS: 4000 });
  producer = createSessionQueue(undefined, database);
  await producer.queue.waitUntilReady();
  live = createApiServer(secret, producer);
  await live.ready;
  live.server.listen(0, '127.0.0.1');
  await once(live.server, 'listening');
  url = 'http://127.0.0.1:' + live.server.address().port;
  api = request(live.server);
  problem = await Problem.create({ site: 'codeforces', externalId: '1/A', title: 'Shared' });
}, 15000);

afterAll(async () => {
  await live?.io.close();
  if (producer?.connection.status === 'ready' && producer.queue.name === database)
    await producer.queue.obliterate({ force: true });
  await producer?.queue.close();
  producer?.connection.disconnect();
  if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}, 15000);

async function temporary() {
  const password = randomUUID();
  const { body } = await api.post('/api/auth/register').send({
    name: 'Throwaway', email: randomUUID() + '@example.org', password, codeforcesHandle: 'fake',
  }).expect(201);
  return { id: body.user.id, auth: 'Bearer ' + body.token, password, token: body.token };
}

function remove(account, body = { password: account.password }) {
  expect(mongoose.connection.name).toBe(database);
  return api.delete(path).set('Authorization', account.auth).send(body);
}

test('retention clears only old terminal traces, including earlier attempts, once', async () => {
  const owner = await temporary();
  const other = await temporary();
  const now = new Date('2025-03-08T00:00:00Z');
  const create = (status, age) => Session.create({ site: 'web', language: 'C++17', code: 'int main(){}', userId: owner.id,
    status, createdAt: new Date(now.getTime() - age * 86400000) });
  const old = await create('done', 8);
  const boundary = await create('runtime_error', 7);
  const running = await create('running', 10);
  for (const session of [old, boundary, running])
    await TraceChunk.create({ sessionId: session.id, index: 0, generation: 0, events: [{ step: 1 }] });
  await TraceChunk.create({ sessionId: old.id, index: 1, generation: 1, events: [{ step: 251 }] });
  expect(() => retentionDays({ TRACE_RETENTION_DAYS: '-1' })).toThrow();
  expect(await cleanTraces(retentionDays({ TRACE_RETENTION_DAYS: '7' }), now)).toBe(1);
  expect(await cleanTraces(7, now)).toBe(0);
  expect(await TraceChunk.countDocuments({ sessionId: old.id })).toBe(0);
  for (const session of [boundary, running])
    expect(await TraceChunk.countDocuments({ sessionId: session.id })).toBe(1);
  const base = '/api/sessions/' + old.id;
  await api.get(base).set('Authorization', owner.auth).expect(200);
  for (const suffix of ['/trace?chunk=0', '/slice?step=1']) {
    await api.get(base + suffix).set('Authorization', owner.auth).expect(410);
    await api.get(base + suffix).set('Authorization', other.auth).expect(404);
  }
  await remove(owner).expect(204);
  await remove(other).expect(204);
});

async function seed(account) {
  const userId = account.id;
  const { body: { id: sessionId } } = await api.post('/api/sessions').set('Authorization', account.auth)
    .send({ site: 'web', code: 'int main(){}', input: '' }).expect(201);
  const { body: stress } = await api.post('/api/stress-tests').set('Authorization', account.auth)
    .send({ code: 'x', brute: 'x', generator: 'x', size: 1 }).expect(201);
  const { body: task } = await api.post('/api/import/codeforces').set('Authorization', account.auth).expect(202);
  await TraceChunk.create({ sessionId, generation: 1, index: 0, events: [{ step: 1 }] });
  await Mistake.create({ userId, sessionId, category: 'overflow', detectedBy: 'auto' });
  await Submission.create({ userId, problemId: problem._id, source: 'cf_api', externalId: '1',
    submittedAt: new Date(), verdict: 'WRONG_ANSWER' });
  await Revision.create({ userId, problemId: problem._id, stage: 1, dueAt: new Date() });
  return [sessionId, stress.id, task.id];
}

async function verify(account, ids, count) {
  const userId = account.id;
  expect(await User.countDocuments({ _id: userId })).toBe(count);
  for (const model of [Session, StressTest, CodeforcesImport, Mistake, Revision, Submission]) {
    expect(await model.countDocuments({ userId }), model.modelName).toBe(count);
  }
  expect(await TraceChunk.countDocuments({ sessionId: ids[0] })).toBe(count);
  for (const id of ids) expect(Boolean(await producer.queue.getJob(id))).toBe(Boolean(count));
  expect(await Problem.findById(problem._id)).toBeTruthy();
}

test('password and identity checks, full cleanup, shared problems and token revocation', async () => {
  const owner = await temporary();
  const other = await temporary();
  const ids = await seed(owner);
  const others = await seed(other);
  const socket = io(url, { auth: { token: owner.token }, reconnection: false });
  try {
    await once(socket, 'connect');
    await api.delete(path).expect(401);
    await remove(owner, {}).expect(400);
    await remove(owner, { password: owner.password, userId: other.id }).expect(400);
    await remove(owner, { password: other.password }).expect(403);
    await verify(owner, ids, 1);
    const reopen = '/api/sessions/' + ids[0] + '/submission';
    await api.get(reopen).set('Authorization', other.auth).expect(404);
    expect((await api.get(reopen).set('Authorization', owner.auth)).body.mistake)
      .toMatchObject({ category: 'overflow', detectedBy: 'auto' });
    const disconnected = once(socket, 'disconnect');
    await remove(owner).expect(204);
    await disconnected;
    await verify(owner, ids, 0);
    await verify(other, others, 1);
    await api.get('/api/auth/me').set('Authorization', owner.auth).expect(401);
    const anotherToken = jwt.sign({}, secret, { subject: owner.id, expiresIn: '1h' });
    await api.get('/api/profile/stats').set('Authorization', 'Bearer ' + anotherToken).expect(401);
    await api.get('/api/auth/me').set('Authorization', other.auth).expect(200);
    const rejected = once(socket, 'connect_error');
    socket.connect();
    expect((await rejected)[0].message).toBe('Unauthorized');
    await remove(other).expect(204);
  } finally { socket.disconnect(); }
}, 18000);

test('deletion drains existing writes and rejects new writes', async () => {
  const account = await temporary();
  const pause = Promise.withResolvers();
  const started = Promise.withResolvers();
  const writer = withAccountWrite(account.id, async () => {
    started.resolve();
    await pause.promise;
    await Revision.create({ userId: account.id, problemId: problem._id, stage: 1, dueAt: new Date() });
  });
  await started.promise;
  const deletion = remove(account).expect(204).then(res => res.status);
  try {
    await vi.waitFor(async () => expect(await User.exists({ _id: account.id, deleting: true })).toBeTruthy(),
      { timeout: 5000 });
    expect(await withAccountWrite(account.id, () => { throw new Error('Admitted too late'); })).toBe(false);
  } finally { pause.resolve(); }
  await writer;
  expect(await deletion).toBe(204);
  expect(await Revision.countDocuments({ userId: account.id })).toBe(0);
}, 12000);

test('queue removal errors keep the account available for a new deletion request', async () => {
  const account = await temporary();
  const ids = await seed(account);
  const failure = vi.spyOn(producer.queue, 'remove').mockRejectedValue(new Error('offline'));
  try {
    await remove(account).expect(503);
    await vi.waitFor(async () => expect((await User.findById(account.id)).deleting).toBe(false));
    await verify(account, ids, 1);
  } finally {
    failure.mockRestore();
  }
  await remove(account).expect(204);
  await verify(account, ids, 0);
}, 10000);

test.each(['session', 'import', 'stress'])('an active %s finishing after deletion cannot recreate data', async kind => {
  const account = await temporary();
  const pause = Promise.withResolvers();
  const started = Promise.withResolvers();
  const comparison = vi.spyOn(stress, 'runStress').mockImplementation(async () => {
    started.resolve();
    await pause.promise;
    return { status: 'no_mismatch', tested: 1 };
  });
  const worker = await createWorker({
    name: database,
    sandbox: async (submission, limits, running) => {
      await running();
      started.resolve();
      await pause.promise;
      return { status: 'runtime_error', trace: [{ type: 'warning', value: 'signed_overflow', line: 1 }] };
    },
    fetchPage: async () => {
      started.resolve();
      await pause.promise;
      return Response.json({ status: 'OK', result: [{ id: 123, creationTimeSeconds: 1704067200,
        verdict: 'OK', problem: { contestId: 1, index: 'A', name: 'Shared', tags: [] } }] });
    },
  });
  try {
    await worker.waitUntilReady();
    const { body } = kind === 'session'
      ? await api.post('/api/sessions').set('Authorization', account.auth)
        .send({ site: 'web', code: 'int main(){}', input: '' }).expect(201)
      : kind === 'stress' ? await api.post('/api/stress-tests').set('Authorization', account.auth)
        .send({ code: 'x', brute: 'x', generator: 'x', size: 1 }).expect(201)
        : await api.post('/api/import/codeforces').set('Authorization', account.auth).expect(202);
    await started.promise;
    await remove(account).expect(204);
    pause.resolve();
    await vi.waitFor(async () => expect(await producer.queue.getJob(body.id)).toBeUndefined(), { timeout: 5000 });
    await verify(account, [body.id], 0);
  } finally {
    pause.resolve();
    await worker.close();
    comparison.mockRestore();
  }
}, 16000);

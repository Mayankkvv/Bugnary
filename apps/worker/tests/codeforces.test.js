import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { CodeforcesImport, Problem, Submission } from '@bugnary/shared/models';
import { createApp } from '../../api/src/app.js';
import { User } from '../../api/src/models/User.js';
import { createSessionQueue } from '../../api/src/queues/sessions.js';
import { createWorker } from '../src/worker.js';
import { processImport, statusClient } from '../src/jobs/codeforces.js';

const fixture = JSON.parse(await readFile(new URL('./codeforces.json', import.meta.url), 'utf8'));
const database = 'bugnary_cf_test_' + randomUUID().replaceAll('-', '');
const secret = randomBytes(32);
const endpoint = '/api/import/codeforces';
const handlePath = '/api/auth/codeforces-handle';
const fetchPage = vi.fn();
const auth = user => 'Bearer ' + jwt.sign({}, secret, { subject: user.id, expiresIn: '10m' });
let producer, api, worker, owner, other;

beforeAll(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: database, serverSelectionTimeoutMS: 4000 });
  [owner, other] = await User.create(['owner', 'other'].map(name => ({
    name, email: name + '@example.org', passwordHash: randomUUID(),
  })));
  producer = createSessionQueue(undefined, database);
  await producer.queue.waitUntilReady();
  api = request(createApp(secret, producer));
  worker = await createWorker({ name: database, fetchPage });
  await worker.waitUntilReady();
}, 15000);

afterAll(async () => {
  await worker?.close();
  if (producer?.connection.status === 'ready' && producer.queue.name === database)
    await producer.queue.obliterate({ force: true });
  await producer?.queue.close();
  producer?.connection.disconnect();
  if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('only the logged-in user can set their handle and a saved handle is required', async () => {
  await api.post(handlePath).send({ codeforcesHandle: 'fake_1' }).expect(401);
  await api.post(endpoint).expect(401);
  await api.get(endpoint + '/' + owner.id).expect(401);
  await api.post(endpoint).set('Authorization', auth(other)).send({ handle: 'fake_1' }).expect(400);
  for (const body of [{ codeforcesHandle: 'bad&from=3' }, { codeforcesHandle: 'fake_1', userId: owner.id }]) {
    await api.post(handlePath).set('Authorization', auth(other)).send(body).expect(400);
  }
  await api.get(endpoint + '/bad').set('Authorization', auth(owner)).expect(400);
});

test('queued imports use only the saved handle and update pending verdicts in place', async () => {
  const token = auth(owner);
  await api.post(handlePath).set('Authorization', token).send({ codeforcesHandle: ' fake_1 ' }).expect(200);
  expect((await api.get('/api/auth/me').set('Authorization', token)).body.user.codeforcesHandle).toBe('fake_1');
  async function run(page) {
    fetchPage.mockResolvedValueOnce(Response.json(page));
    const { body } = await api.post(endpoint).set('Authorization', token).send({ handle: 'ignored' }).expect(202);
    const job = await producer.queue.getJob(body.id);
    expect(job.data).toEqual({ importId: body.id });
    const path = endpoint + '/' + body.id;
    await api.get(path).set('Authorization', auth(other)).expect(404);
    await vi.waitFor(async () => expect(await job.getState()).toBe('completed'), { timeout: 8000 });
    return (await api.get(path).set('Authorization', token).expect(200)).body;
  }
  expect(await run(fixture.first)).toMatchObject({ status: 'done', processed: 2, inserted: 2, updated: 0 });
  expect(fetchPage.mock.calls[0][0].href).toBe(
    'https://codeforces.com/api/user.status?handle=fake_1&from=1&count=500&lang=en');
  const problem = await Problem.findOne({ site: 'codeforces', externalId: '42/A' });
  expect(problem).toMatchObject({ title: 'Pairs', topics: ['math', 'implementation'], difficulty: 900 });
  const first = await Submission.findOne({ externalId: '93' });
  expect(first.verdict).toBe('PENDING');
  expect(first.problemId.equals(problem._id)).toBe(true);
  expect(first.submittedAt.toISOString()).toBe('2024-01-01T00:00:00.000Z');
  const revisions = async () => (await api.get('/api/profile/revisions').set('Authorization', token).expect(200)).body.revisions;
  expect(await revisions()).toEqual([]);
  const final = structuredClone(fixture.first);
  final.result[0].verdict = 'OK';
  final.result[1].verdict = 'WRONG_ANSWER';
  expect(await run(final)).toMatchObject({ status: 'done', inserted: 0, updated: 2 });
  expect((await Submission.findById(first._id)).verdict).toBe('OK');
  const before = await revisions();
  expect(before).toMatchObject([{ stage: 1, dueAt: '2024-01-03T23:58:20.000Z', problem: { externalId: '42/A' } }]);
  expect(await run(final)).toMatchObject({ status: 'done', inserted: 0, updated: 0 });
  expect(await revisions()).toEqual(before);
  expect(await Submission.countDocuments({ userId: owner._id })).toBe(2);
  expect(await Problem.countDocuments({ externalId: '42/A' })).toBe(1);
  await expect(Problem.create({ site: 'codeforces', externalId: '42/A', title: 'Duplicate' }))
    .rejects.toMatchObject({ code: 11000 });
  const duplicate = first.toObject();
  delete duplicate._id;
  await expect(Submission.create(duplicate)).rejects.toMatchObject({ code: 11000 });
}, 20000);

async function simulate(userId, ...pages) {
  const task = await CodeforcesImport.create({ userId, handle: 'fake_2' });
  const redis = { set: vi.fn(async () => 'OK') };
  const fetch = vi.fn(async () => Response.json(pages.shift()));
  await processImport({ data: { importId: task.id } }, statusClient(redis, fetch), 2);
  return { task: await CodeforcesImport.findById(task.id), fetch, redis };
}

test('a later outage preserves the first page and a new import finishes without duplicates', async () => {
  const partial = await simulate(other._id, fixture.first, fixture.outage, fixture.outage);
  expect(partial.task).toMatchObject({ status: 'partial', processed: 2, inserted: 2, error: 'api_unavailable' });
  expect(partial.fetch.mock.calls.map(([url]) => url.searchParams.get('from'))).toEqual(['1', '3', '3']);
  const complete = await simulate(other._id, fixture.first, fixture.last);
  expect(complete.task).toMatchObject({ status: 'done', pages: 2, processed: 3, inserted: 1, updated: 0 });
  expect(await Submission.countDocuments({ userId: other._id })).toBe(3);
  expect(await Problem.countDocuments()).toBe(2);
  expect((await Problem.findOne({ externalId: 'set/acmsguru/100' })).difficulty).toBeNull();
});

test('rejects invalid handles and malformed data, stops repeated pages and handles empty histories', async () => {
  for (const [input, error] of [[fixture.invalid, 'invalid_handle'], [{ status: 'OK', result: [{}] }, 'invalid_response']]) {
    expect((await simulate(other._id, input)).task).toMatchObject({ status: 'failed', error });
  }
  expect((await simulate(other._id, fixture.first, fixture.first)).task.error).toBe('pagination_stalled');
  expect((await simulate(other._id, fixture.empty)).task).toMatchObject({ status: 'done', processed: 0 });
});

test('rate limits reserve a shared slot and retries are bounded for 429, FAILED and transport errors', async () => {
  const redis = { set: vi.fn(async () => 'OK') };
  const send = vi.fn().mockResolvedValueOnce(Response.json(fixture.limit, { status: 429 }))
    .mockResolvedValueOnce(Response.json(fixture.limit));
  await expect(statusClient(redis, send)('fake_3', 1, 500)).rejects.toThrow('rate_limited');
  expect(send).toHaveBeenCalledTimes(2);
  expect(redis.set).toHaveBeenCalledWith(expect.any(String), '1', 'PX', 2100, 'NX');
  expect(redis.set).toHaveBeenCalledWith(expect.any(String), '1', 'PX', 5000);
  const offline = vi.fn().mockRejectedValue(new Error('offline'));
  await expect(statusClient(redis, offline)('fake_3', 1, 500)).rejects.toThrow('api_unavailable');
  expect(offline).toHaveBeenCalledTimes(2);
});

test('queue failure is recorded and simultaneous imports for one account are refused', async () => {
  const offline = request(createApp(secret, { enqueueImport: async () => { throw new Error(); } }));
  const user = await User.create({
    name: 'Offline', email: 'offline@example.org', passwordHash: randomUUID(), codeforcesHandle: 'fake_1',
  });
  const token = auth(user);
  const { body } = await offline.post(endpoint).set('Authorization', token).expect(503);
  expect((await CodeforcesImport.findById(body.id)).status).toBe('failed');
  const task = await CodeforcesImport.create({ userId: user._id, handle: 'fake_1' });
  await offline.post(endpoint).set('Authorization', token).expect(409);
  await CodeforcesImport.deleteOne({ _id: task._id });
});

test('500-row pages tolerate new submissions shifting the boundary', async () => {
  const { _id: userId } = await User.create({
    name: 'Large', email: 'large@example.org', passwordHash: randomUUID(),
  });
  const task = await CodeforcesImport.create({ userId, handle: 'fake_large' });
  const makeRows = (start, length) => Array.from({ length }, (_, i) => ({
    ...fixture.first.result[0], id: start - i,
  }));
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ status: 'OK', result: makeRows(1000, 500) }))
    .mockResolvedValueOnce(Response.json({ status: 'OK', result: makeRows(501, 5) }));
  await processImport({ data: { importId: task.id } }, statusClient({ set: async () => 'OK' }, fetch));
  expect(fetch.mock.calls.map(([url]) => url.searchParams.get('from'))).toEqual(['1', '501']);
  expect(await CodeforcesImport.findById(task.id)).toMatchObject({
    status: 'done', processed: 504, inserted: 504, pages: 2,
  });
  expect(await Submission.countDocuments({ userId })).toBe(504);
});

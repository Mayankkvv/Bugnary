import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { CHUNK_SIZE, LOCAL_REDIS_URL, MAX_ERROR_LENGTH } from '@bugnary/shared';
import { Session, TraceChunk } from '@bugnary/shared/models';
import { createApp } from '../../api/src/app.js';
import { User } from '../../api/src/models/User.js';
import { createSessionQueue } from '../../api/src/queues/sessions.js';
import { runJob } from '../../../sandbox/runner.js';
import { createWorker } from '../src/worker.js';

const secret = randomBytes(32);
const database = 'bugnary_worker_test_' + randomUUID().replaceAll('-', '');
const code = '#include <iostream>\nint main(){int n; std::cin>>n; int sum=0; for(int i=0;i<n;i++) sum+=i;}';
const sandbox = vi.fn(runJob);
let producer, worker, api, owner, other;

async function account(name) {
  const user = await User.create({
    name, email: name + '@example.org', passwordHash: randomBytes(32).toString('hex'),
  });
  return 'Bearer ' + jwt.sign({}, secret, { subject: user.id, expiresIn: '10m' });
}

beforeAll(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017', {
    dbName: database, serverSelectionTimeoutMS: 4000,
  });
  owner = await account('owner');
  other = await account('other');
  producer = createSessionQueue(LOCAL_REDIS_URL, database);
  await producer.queue.waitUntilReady();
  api = request(createApp(secret, producer.enqueue));
  worker = await createWorker({ name: database, sandbox });
  await worker.waitUntilReady();
}, 20000);

afterAll(async () => {
  await worker?.close();
  if (producer?.connection.status === 'ready' && producer.queue.name === database)
    await producer.queue.obliterate({ force: true });
  await producer?.queue.close();
  producer?.connection.disconnect();
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === database)
    await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}, 30000);

function get(id, suffix = '', token = owner) {
  return api.get('/api/sessions/' + id + suffix).set('Authorization', token);
}

async function submit(source, input = '') {
  const { body } = await api.post('/api/sessions').set('Authorization', owner)
    .send({ site: 'web', code: source, input }).expect(201);
  expect(body.status).toBe('queued');
  return body.id;
}

async function finish(id, status) {
  const job = await producer.queue.getJob(id);
  await vi.waitFor(async () => {
    expect(await job.getState()).toBe(status === 'failed' ? 'failed' : 'completed');
  }, { timeout: 65000, interval: 150 });
  const res = await get(id).expect(200);
  expect(res.body.status).toBe(status);
  if (status !== 'done') {
    expect(res.body.error.length).toBeGreaterThan(0);
    expect(res.body.error.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
  }
  return res.body;
}

test('queued → compiling → running → done, input forwarded and trace owner enforced', async () => {
  expect(worker.concurrency).toBe(1);
  const phases = [];
  sandbox.mockImplementationOnce(async (submission, limits, running) => {
    const session = await Session.findOne({ status: 'compiling' });
    phases.push((await get(session.id)).body.status);
    return runJob(submission, limits, async () => {
      await running();
      phases.push((await get(session.id)).body.status);
    });
  });
  const id = await submit(code, '100');
  await finish(id, 'done');
  expect(phases).toEqual(['compiling', 'running']);
  const first = (await get(id, '/trace').expect(200)).body;
  const second = (await get(id, '/trace?chunk=1').expect(200)).body;
  expect(first.index).toBe(0);
  expect(first.events).toHaveLength(CHUNK_SIZE);
  expect(first.events[0]).toMatchObject({ target: 'n', value: 100 });
  expect(second.index).toBe(1);
  expect(second.events[0].step).toBe(CHUNK_SIZE + 1);
  expect(second.events.at(-1)).toMatchObject({ step: 304, type: 'branch', value: false });
  await get(id, '/trace?chunk=2').expect(404);
  await get(id, '/trace?chunk=-1').expect(400);
  await get(id, '/trace?chunk=0', other).expect(404);
  await api.get('/api/sessions/' + id + '/trace').expect(401);
}, 70000);

test.each([
  ['compile_error', 'int main(){ return ' + 'a'.repeat(1200) + '; }'],
  ['unsupported', 'int main(){ int *p = nullptr; }'],
  ['timeout', 'int main(){ while(true) {} }'],
  ['runtime_error', 'int main(){ int a[1]={1}; int i=1; int x=a[i]; }'],
])('real sandbox returns %s', async (status, source) => {
  const id = await submit(source);
  const result = await finish(id, status);
  if (status === 'runtime_error') {
    expect(result.error).toContain('out_of_bounds');
    const trace = await get(id, '/trace?chunk=0').expect(200);
    expect(trace.body.events.at(-1).type).toBe('warning');
  } else {
    await get(id, '/trace').expect(404);
  }
}, 70000);

test('automatic retry after interrupted trace persistence leaves exactly one set of chunks', async () => {
  const save = TraceChunk.bulkWrite.bind(TraceChunk);
  let hiddenStatus;
  const spy = vi.spyOn(TraceChunk, 'bulkWrite').mockImplementationOnce(async writes => {
    await save(writes.slice(0, 1));
    hiddenStatus = (await get(writes[0].updateOne.filter.sessionId, '/trace')).status;
    throw new Error('simulated interruption');
  });
  try {
    const id = await submit(code, '100');
    await finish(id, 'done');
    expect(hiddenStatus).toBe(404);
    expect((await producer.queue.getJob(id)).attemptsMade).toBe(2);
    const chunks = await TraceChunk.find({ sessionId: id }).sort('index').lean();
    expect(chunks.map(c => c.index)).toEqual([0, 1]);
    expect(chunks.flatMap(c => c.events.map(e => e.step))).toEqual(
      Array.from({ length: 304 }, (_, i) => i + 1));
  } finally {
    spy.mockRestore();
  }
}, 70000);

test('worker exception after entering running exhausts retries and leaves a safe failed session', async () => {
  const fail = async (_, __, running) => {
    await running();
    throw new Error('internal worker diagnostic');
  };
  sandbox.mockImplementationOnce(fail).mockImplementationOnce(fail);
  const id = await submit(code, '1');
  const result = await finish(id, 'failed');
  expect(result.error).toBe('Session processing failed');
  expect((await producer.queue.getJob(id)).attemptsMade).toBe(2);
  expect(await TraceChunk.countDocuments({ sessionId: id })).toBe(0);
  await get(id, '/trace').expect(404);
}, 70000);

test('reclaims an interrupted running session and ignores completed redelivery', async () => {
  const calls = sandbox.mock.calls.length;
  await worker.pause();
  let id;
  try {
    id = await submit(code, '2');
    // Simulate a stopped process that left MongoDB midway through publishing.
    await Session.updateOne({ _id: id }, { status: 'running', __v: 1 });
    await TraceChunk.create({ sessionId: id, generation: 1, index: 5, events: [{ step: 99 }] });
    await get(id, '/trace?chunk=5').expect(404);
  } finally {
    worker.resume();
  }
  await finish(id, 'done');
  await get(id, '/trace?chunk=5').expect(404);
  const job = await producer.queue.getJob(id);
  await job.retry('completed');
  await finish(id, 'done');
  expect(sandbox.mock.calls.length - calls).toBe(1);
  expect(await TraceChunk.countDocuments({ sessionId: id })).toBe(1);
  const chunk = await get(id, '/trace').expect(200);
  expect(chunk.body.events.at(-1).step).toBe(10);
}, 70000);

import { execFileSync } from 'node:child_process';
import * as containers from '../../../sandbox/container.js';
import { runStress, stressLimits } from '../../../sandbox/stress.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { io } from 'socket.io-client';
import { once } from 'node:events';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { CHUNK_SIZE, LOCAL_REDIS_URL, MAX_ERROR_LENGTH } from '@bugnary/shared';
import { Mistake, Session, TraceChunk } from '@bugnary/shared/models';
import { createApiServer } from '../../api/src/socket.js';
import { User } from '../../api/src/models/User.js';
import { createSessionQueue } from '../../api/src/queues/sessions.js';
import { runJob } from '../../../sandbox/runner.js';
import { createWorker } from '../src/worker.js';

const secret = randomBytes(32);
const database = 'bugnary_worker_test_' + randomUUID().replaceAll('-', '');
const code = '#include <iostream>\nint main(){int n; std::cin>>n; int sum=0; for(int i=0;i<n;i++) sum+=i;}';
const sandbox = vi.fn(runJob);
let producer, worker, api, owner, other, live, url;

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
  live = createApiServer(secret, producer);
  await live.ready;
  live.server.listen(0, '127.0.0.1');
  await once(live.server, 'listening');
  url = 'http://127.0.0.1:' + live.server.address().port;
  api = request(live.server);
  worker = await createWorker({ name: database, sandbox });
  await worker.waitUntilReady();
}, 20000);

afterAll(async () => {
  await worker?.close();
  await live?.io.close();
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

async function submit(source, input = '', token = owner, site = 'web') {
  const { body } = await api.post('/api/sessions').set('Authorization', token)
    .send({ site, code: source, input }).expect(201);
  expect(body.status).toBe('queued');
  return body.id;
}

async function finish(id, status, token = owner) {
  const job = await producer.queue.getJob(id);
  await vi.waitFor(async () => {
    expect(await job.getState()).toBe(status === 'failed' ? 'failed' : 'completed');
  }, { timeout: 65000, interval: 150 });
  const res = await get(id, '', token).expect(200);
  expect(res.body.status).toBe(status);
  if (status !== 'done') {
    expect(res.body.error.length).toBeGreaterThan(0);
    expect(res.body.error.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
  }
  return res.body;
}

test.each([
  ['wrong_initial', [1, 2, 3, 5, 7], 8],
  ['off_by_one', [1, 3, 4, 5, 7], 2],
])('slice reaches the cause in the sandboxed %s program', async (sample, steps, sum) => {
  const code = await readFile(new URL('../../../tests/bugs/' + sample + '.cpp', import.meta.url), 'utf8');
  const id = await submit(code, '', other);
  await finish(id, 'done', other);
  const { body } = await get(id, '/slice?step=7', other).expect(200);
  expect(body).toMatchObject({ steps, missing: [], truncated: false });
  const { events } = (await get(id, '/trace', other).expect(200)).body;
  expect(events[6]).toMatchObject({ target: 'sum', value: sum });
  if (sample === 'off_by_one') {
    expect(events[4]).toMatchObject({ type: 'branch', target: 'i < 1', value: true });
    expect(body.edges).toContainEqual({ from: 5, to: 7, kind: 'condition' });
    expect(body.edges).toContainEqual({ from: 4, to: 5, kind: 'data' });
  } else {
    expect(events[2]).toMatchObject({ target: 'sum', value: 1 });
    expect(body.edges).toContainEqual({ from: 3, to: 5, kind: 'data' });
    expect(body.edges).toContainEqual({ from: 5, to: 7, kind: 'data' });
  }
}, 70000);

function client(token, userId) {
  return io(url, { auth: { token, userId }, reconnection: false, autoConnect: false });
}

test.each(['polling', 'websocket'])('rejects foreign %s origins even with a valid JWT', async transport => {
  const socket = io(url, {
    auth: { token: owner.slice(7) }, transports: [transport], reconnection: false,
    extraHeaders: { Origin: 'https://example.org' }, autoConnect: false,
  });
  try {
    const rejected = once(socket, 'connect_error');
    socket.connect();
    const [error] = await rejected;
    expect(error.message).not.toBe('Unauthorized');
  } finally { socket.disconnect(); }
});

test('Socket.IO rejects invalid credentials', async () => {
  const socket = client('invalid');
  try {
    const [err] = await once(socket.connect(), 'connect_error');
    expect(err.message).toBe('Unauthorized');
  } finally {
    socket.disconnect();
  }
});

test('owner alone gets ordered updates and can fetch the session and trace after reconnect', async () => {
  const ownerId = jwt.verify(owner.slice(7), secret).sub;
  const a = client(owner.slice(7));
  const b = client(other.slice(7), ownerId);
  const received = [], leaked = [];
  a.on('session:status', event => received.push(event));
  b.on('session:status', event => leaked.push(event));
  try {
    await Promise.all([a, b].map(socket => once(socket.connect(), 'connect')));
    b.emit('join', 'owner:' + ownerId);
    const id = await submit(code, '2');
    await finish(id, 'done');
    await vi.waitFor(() => expect(received).toEqual(
      ['queued', 'compiling', 'running', 'done'].map(status => ({ sessionId: id, status, error: null })),
    ));
    a.disconnect();
    await once(a.connect(), 'connect');
    expect((await get(id).expect(200)).body.status).toBe('done');
    expect((await get(id, '/trace').expect(200)).body.events).toHaveLength(12);
    await get(id, '', other).expect(404);
    await get(id, '/trace', other).expect(404);
    expect(leaked).toEqual([]);
  } finally {
    a.disconnect();
    b.disconnect();
  }
}, 70000);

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
  expect(first.events[0]).toMatchObject({ type: 'declare', target: 'n', declaration: 1, value: null });
  expect(first.events[1]).toMatchObject({ type: 'write', target: 'n', declaration: 1, value: 100 });
  expect(second.index).toBe(1);
  expect(second.events[0].step).toBe(CHUNK_SIZE + 1);
  expect(second.events.at(-1)).toMatchObject({ step: 306, type: 'scope_exit', target: 'i' });
  expect(second.events.at(-2)).toMatchObject({ step: 305, type: 'branch', value: false });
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
    expect(await Mistake.findOne({ sessionId: id })).toMatchObject({ category: 'out_of_bounds', detectedBy: 'auto' });
    const trace = await get(id, '/trace?chunk=0').expect(200);
    expect(trace.body.events.at(-1).type).toBe('warning');
  } else {
    await get(id, '/trace').expect(404);
    expect(await Mistake.exists({ sessionId: id })).toBeNull();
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
      Array.from({ length: 306 }, (_, i) => i + 1));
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
  expect(chunk.body.events.at(-1).step).toBe(12);
}, 70000);

test('Solution result and slice survive the real queue and retain source lines', async () => {
  const token = await account('solution');
  const source = await readFile(new URL('../../../tests/samples/solution.cpp', import.meta.url), 'utf8');
  const id = await submit(source, '[2,7,11,15]\n9', token, 'leetcode');
  expect((await finish(id, 'done', token)).output).toBe('[0,1]');
  await get(id, '', other).expect(404);
  const { events } = (await get(id, '/trace', token).expect(200)).body;
  expect(events[0]).toMatchObject({ type: 'call', target: 'twoSum', line: 4 });
  expect(events.at(-1)).toMatchObject({ type: 'write', target: 'result', line: 7, value: [0, 1] });
  const path = '/slice?step=' + events.at(-1).step;
  await get(id, path, other).expect(404);
  const { body } = await get(id, path, token).expect(200);
  expect(body).toMatchObject({ missing: [], truncated: false });
  expect(body.steps).toEqual([2, 3, 6, 7, 9, 10, 12, 16, 17, 18, 20, 21, 25]);
  expect(body.edges).toContainEqual({ from: 20, to: 21, kind: 'condition' });
  expect(events[17]).toMatchObject({ type: 'return', target: 'add', line: 2, value: 9 });
}, 70000);

test.each([
  ['input', 'public: int f(int x) { return x; }', 'runtime_error', /input error: argument 1 expected int/],
  ['field', 'int count; public: int f() { return count; }', 'unsupported', /member variable count at line 2/],
  ['signature', 'public: double f() { return 1; }', 'unsupported', /return type double at line 2/],
  ['syntax', 'public: int f() { return missing; }', 'compile_error', /source.cpp:2:/],
])('Solution reports %s errors through the API', async (name, method, status, message) => {
  const token = await account('solution-' + name);
  const id = await submit('class Solution {\n' + method + '\n};', 'oops', token, 'leetcode');
  const response = await finish(id, status, token);
  expect(response.error).toMatch(message);
  expect(response.output).toBeUndefined();
}, 70000);

const stressPath = '/api/stress-tests';
const plain = body => '#include <iostream>\nint main(){' + body + '}';
const reference = plain('int x; std::cin >> x; std::cout << x*x;');
const matching = {
  generator: 'class Solution { public: string make(int seed, int size) { return to_string(seed+size); } };',
  code: reference,
  brute: 'class Solution { public: int square(int x) { return x*x; } };',
  size: 5,
};

async function stressResult(submission, name) {
  const auth = await account('stress-' + name);
  const { body } = await api.post(stressPath).set('Authorization', auth).send(submission).expect(201);
  const job = await producer.queue.getJob(body.id);
  const path = stressPath + '/' + body.id;
  await vi.waitFor(async () => {
    expect(await job.getState()).toBe('completed');
  }, { timeout: 60000, interval: 250 });
  await api.get(path).set('Authorization', other).expect(404);
  expect(await TraceChunk.countDocuments({ sessionId: body.id })).toBe(0);
  return (await api.get(path).set('Authorization', auth).expect(200)).body;
}

async function checkReuseAndCleanup(run, recordRun) {
  const original = containers.withSandbox;
  const compiled = [];
  const deadlines = new Set();
  const spy = vi.spyOn(containers, 'withSandbox').mockImplementation((limits, task, deadline) =>
    original(limits, box => task({ ...box, async run(args, input) {
      const result = await box.run(args, input);
      recordRun?.(compiled.indexOf(box.name), input, result.code);
      return result;
    }, compile(args, source, bytes) {
      if (args[0] === 'clang++') {
        compiled.push(box.name);
        deadlines.add(deadline);
        expect(source.toString()).not.toContain('trace.jsonl');
      }
      return box.compile(args, source, bytes);
    } }), deadline));
  try {
    await run();
    expect(deadlines.size).toBe(1);
    expect(compiled).toHaveLength(3);
    expect(new Set(compiled).size).toBe(3);
    expect(execFileSync('docker', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/).filter(name => compiled.includes(name))).toEqual([]);
  } finally { spy.mockRestore(); }
}

test('shrink reuses three compilations, checks multiple seeds and retains the original', async () => {
  const sample = name => readFile(new URL('../../../tests/samples/stress/' + name + '.cpp', import.meta.url), 'utf8');
  await checkReuseAndCleanup(async () => {
    const result = await stressResult({
      generator: await sample('generator'), brute: await sample('brute'), code: await sample('bug'), size: 5,
    }, 'first');
    expect(result.shrinkStop, JSON.stringify({
      status: result.status, attempts: result.shrinkAttempts, errors: result.shrinkErrors,
      stop: result.shrinkStop, reason: result.reason, tested: result.tested,
    })).toBeUndefined();
    const original = { size: 5, seed: 3, input: '8\n', bruteOutput: '64\n', solutionOutput: '65\n' };
    expect(result).toEqual({ id: expect.any(String), status: 'mismatch', tested: 3, ...original,
      original, smallestFound: { ...original, size: 3, seed: 5 }, message: 'Smallest found at size 3.',
      shrinkAttempts: 9, shrinkErrors: 0 });
  });
}, 70000);

const sizeGenerator = plain('int seed,n; std::cin >> seed >> n; std::cout << n;');
const squareCase = size => ({
  seed: 1, size, input: String(size), bruteOutput: String(size * size), solutionOutput: String(size * size + 1),
});

test('no smaller mismatch keeps the original and explains the result', async () => {
  const result = await stressResult({
    generator: sizeGenerator, brute: reference, size: 2,
    code: plain('int n; std::cin >> n; std::cout << n*n + (n==2);'),
  }, 'unchanged');
  expect(result).toMatchObject({ status: 'mismatch', original: squareCase(2), smallestFound: squareCase(2),
    shrinkAttempts: 3, shrinkErrors: 0, message: 'No smaller case found. Kept the original.' });
}, 70000);

test('generator, brute and solution errors are skipped even when they print different output', async () => {
  const failures = [];
  let seed, size;
  await checkReuseAndCleanup(async () => {
    const result = await stressResult({
      size: 4,
      generator: plain('int seed,n; std::cin >> seed >> n; std::cout << n; return n==1 && seed==1;'),
      brute: plain('int n; std::cin >> n; std::cout << n*n; return n==1;'),
      code: plain('int n; std::cin >> n; std::cout << n*n+1; return n==2;'),
    }, 'skip-errors');
    expect(result).toMatchObject({ status: 'mismatch', original: squareCase(4), smallestFound: squareCase(3),
      shrinkAttempts: 7, shrinkErrors: 6, message: 'Smallest found at size 3.' });
  }, (role, input, exit) => {
    if (role === 0) [seed, size] = input.trim().split(' ').map(Number);
    if (exit !== 0) failures.push([size, seed, ['generator', 'brute', 'solution'][role], exit]);
  });
  expect(failures).toEqual([
    [1, 1, 'generator', 1], [1, 2, 'brute', 1], [1, 3, 'brute', 1],
    [2, 1, 'solution', 1], [2, 2, 'solution', 1], [2, 3, 'solution', 1],
  ]);
}, 70000);

test('a timeout after a smaller mismatch preserves that case and cleans up all containers', async () => {
  await checkReuseAndCleanup(async () => {
    const result = await stressResult({
      generator: sizeGenerator, brute: reference, size: 12,
      code: plain('int n; std::cin >> n; if(n==2) while(true){} std::cout << n*n+(n>=3);'),
    }, 'shrink-timeout');
    expect(result).toMatchObject({ status: 'mismatch', original: squareCase(12),
      smallestFound: squareCase(7), shrinkStop: 'timeout', shrinkAttempts: 5 });
  });
}, 70000);

test('matching main and Solution stop at the seed limit without claiming correctness', async () => {
  const result = await stressResult(matching, 'match');
  expect(result).toEqual({ id: expect.any(String), size: 5, status: 'no_mismatch',
    tested: stressLimits.seeds, message: 'No mismatch found in 20 tested seeds.' });
}, 70000);

test.each([
  ['generator', 'generator', 'int main( {', 'compile_error'],
  ['brute', 'brute', 'int main(){ return 7; }', 'runtime_error'],
  ['solution', 'code', 'int main(){ while (true) {} }', 'timeout'],
  ['generator', 'generator', plain('std::cout << std::string(70000, 120);'), 'output_limit'],
])('stress %s returns %s diagnostic %#', async (program, key, source, reason) => {
  const result = await stressResult({ ...matching, [key]: source }, reason);
  expect(result).toMatchObject({ status: 'error', program, reason, tested: 0 });
  expect(result.message.length).toBeGreaterThan(0);
  expect(result.message.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
  if (reason !== 'compile_error') expect(result.seed).toBe(1);
}, 70000);

test('a shared deadline ends the job and cannot be raised', async () => {
  await expect(runStress(matching, { totalMs: 1 })).resolves.toMatchObject({
    status: 'error', reason: 'total_timeout', tested: 0,
  });
  for (const [key, cap] of Object.entries(stressLimits))
    await expect(runStress(matching, { [key]: cap + 1 })).rejects.toThrow('Invalid stress limit');
}, 20000);

test('a shared deadline during the last program of a probe discards the partial comparison', async () => {
  // Inject the same deadline signal as Docker without depending on host compilation speed.
  const ok = text => ({ code: 0, out: Buffer.from(text), err: Buffer.alloc(0) });
  let executions = 0;
  const spy = vi.spyOn(containers, 'withSandbox').mockImplementation((limits, task) =>
    task({
      compile: async () => ok(''),
      run: async () => {
        executions++;
        if (executions === 6) throw new containers.LimitReached('total_timeout');
        return ok(['5', '25', '26', '1', '1'][executions - 1]);
      },
    }));
  try {
    const result = await runStress(matching);
    expect(result).toMatchObject({ status: 'mismatch', tested: 1,
      original: squareCase(5), smallestFound: squareCase(5),
      shrinkStop: 'total_timeout', shrinkAttempts: 1, shrinkErrors: 0 });
    expect(executions).toBe(6);
  } finally { spy.mockRestore(); }
});

test.each([
  ['signed_overflow', 'overflow'],
  ['uninitialized_read', 'uninitialised'],
  ['division_by_zero', null],
])('only proven warning categories are labelled for %s', async (sample, category) => {
  const source = await readFile(new URL('../../../tests/bugs/' + sample + '.cpp', import.meta.url), 'utf8');
  const id = await submit(source, '');
  const result = await finish(id, 'runtime_error');
  expect(result.error).toContain(sample);
  const labels = await Mistake.find({ sessionId: id }).lean();
  if (category) expect(labels).toMatchObject([{ category, detectedBy: 'auto' }]);
  else expect(labels).toHaveLength(0);
}, 70000);

test('a warning name in a write or error message proves nothing', async () => {
  sandbox.mockResolvedValueOnce({ status: 'runtime_error', error: 'signed_overflow', trace: [
    { type: 'write', value: 'out_of_bounds', line: 1 },
    { type: 'warning', value: 'recursion_depth', line: 2 },
  ] });
  const id = await submit(code, '');
  await finish(id, 'runtime_error');
  expect(await Mistake.exists({ sessionId: id })).toBeNull();
});

test('a user label saved while running wins over the tracer', async () => {
  sandbox.mockImplementationOnce(async () => {
    const session = await Session.findOne({ status: 'compiling', code });
    await api.post('/api/mistakes').set('Authorization', owner)
      .send({ sessionId: session.id, category: 'off_by_one' }).expect(200);
    return { status: 'runtime_error', trace: [{ type: 'warning', value: 'out_of_bounds', line: 1 }] };
  });
  const id = await submit(code, '');
  await finish(id, 'runtime_error');
  expect(await Mistake.find({ sessionId: id })).toMatchObject([{ category: 'off_by_one', detectedBy: 'user' }]);
});

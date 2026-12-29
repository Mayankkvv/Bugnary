import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { CodeforcesImport, Problem, Submission } from '@bugnary/shared/models';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';

const database = 'bugnary_test_profile_' + randomUUID().replaceAll('-', '');
const secret = randomBytes(32);
const enqueueImport = vi.fn();
const api = request(createApp(secret, { enqueueImport }));
const handle = '/api/auth/codeforces-handle';
const imports = '/api/import/codeforces';
const stats = '/api/profile/stats';
const token = user => 'Bearer ' + jwt.sign({}, secret, { subject: user.id, expiresIn: '10m' });
let owner, other, problems;

beforeAll(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: database, serverSelectionTimeoutMS: 4000 });
  [owner, other] = await User.create(['first', 'second'].map(name => ({
    name, email: name + '@example.org', passwordHash: randomUUID(), codeforcesHandle: name,
  })));
  problems = await Problem.insertMany(Array.from({ length: 15 }, (_, i) => ({
    site: 'codeforces', externalId: String(i), title: 'Problem ' + i,
    difficulty: i < 5 ? 800 : i < 10 ? 1200 : null,
    topics: i < 5 ? ['dp', 'dp', ...(i < 4 ? ['rare'] : [])] : [i < 10 ? 'greedy' : 'math'],
  })));
}, 10000);

beforeEach(async () => {
  await Submission.deleteMany({ userId: { $in: [owner._id, other._id] } });
});

afterAll(async () => {
  if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

function row(index, verdict, date, user = owner) {
  return { userId: user._id, problemId: problems[index]._id, verdict,
    source: 'cf_api', externalId: randomUUID(), submittedAt: new Date(date) };
}

function get(query, user = owner) {
  return api.get(stats).set('Authorization', token(user)).query(query);
}

test('handle, import creation, progress and stats all require a valid account', async () => {
  for (const [method, path] of [['post', handle], ['post', imports], ['get', imports + '/' + owner.id], ['get', stats]]) {
    await api[method](path).expect(401);
    await api[method](path).set('Authorization', 'Bearer invalid').expect(401);
  }
});

test('only the authenticated account can change its handle or access its import', async () => {
  const auth = token(owner);
  await api.post(handle).set('Authorization', auth)
    .send({ userId: other.id, codeforcesHandle: 'changed' }).expect(400);
  await api.post(handle).set('Authorization', auth).send({ codeforcesHandle: 'changed' }).expect(200);
  expect((await User.findById(other.id)).codeforcesHandle).toBe('second');
  const { body } = await api.post(imports).set('Authorization', auth)
    .send({ userId: other.id, handle: 'second' }).expect(202);
  expect(enqueueImport).toHaveBeenCalledWith(body.id);
  const task = await CodeforcesImport.findById(body.id);
  expect(task.handle).toBe('changed');
  expect(task.userId.equals(owner._id)).toBe(true);
  await api.get(imports + '/' + body.id).set('Authorization', auth).expect(200);
  await api.get(imports + '/' + body.id).set('Authorization', token(other)).expect(404);
});

test('rates, ranked distinct topics, median elapsed seconds and unique solves match fixed data', async () => {
  const start = Date.parse('2025-01-01T12:00:00Z');
  const rows = [];
  for (let i = 0; i < 15; i++) {
    rows.push(row(i, [9, 14].includes(i) ? 'OK' : 'WRONG_ANSWER', start));
    if (i < 6) rows.push(row(i, 'OK', start + (i + 1) * 60000));
  }
  rows.push(row(0, 'OK', '2025-01-02'), row(1, 'WRONG_ANSWER', start + 1000, other));
  await Submission.insertMany(rows.reverse());
  const query = { range: 'week', from: '2025-01-01', to: '2025-01-05', timeZone: 'UTC' };
  const result = await get(query).expect(200);
  expect(result.headers['cache-control']).toContain('no-store');
  expect(result.body).toEqual({
    ...query, submissions: 22, accepted: 9, acceptanceRate: 9 / 22,
    submissionsByPeriod: [{ start: '2024-12-30', count: 22 }],
    weakTopics: [
      { topic: 'dp', attempted: 5, wrongFirst: 5, unsolved: 0, wrongFirstShare: 1, unsolvedShare: 0 },
      { topic: 'math', attempted: 5, wrongFirst: 4, unsolved: 4, wrongFirstShare: 0.8, unsolvedShare: 0.8 },
      { topic: 'greedy', attempted: 5, wrongFirst: 4, unsolved: 3, wrongFirstShare: 0.8, unsolvedShare: 0.6 },
    ],
    elapsedTimeToFix: { problems: 6, medianSeconds: 210 },
    activityByDay: { '2025-01-01': 21, '2025-01-02': 1 },
    solvedByRating: { 800: 5, 1200: 2, unrated: 1 },
  });
  expect((await get(query, other)).body.submissions).toBe(1);
  await get({ ...query, userId: other.id }).expect(400);
});

test('a new account has empty activity and no inferred rates', async () => {
  const { body } = await get({ range: 'month', to: '2024-02-29' }, other).expect(200);
  expect(body).toEqual({
    range: 'month', timeZone: 'UTC', from: '2024-02-01', to: '2024-02-29',
    submissions: 0, accepted: 0, acceptanceRate: 'not enough data',
    submissionsByPeriod: [], weakTopics: 'not enough data',
    elapsedTimeToFix: { problems: 0, medianSeconds: 'not enough data' },
    activityByDay: {}, solvedByRating: {},
  });
});

test('five judged submissions qualify for a rate and simultaneous attempts use numeric ID order', async () => {
  const day = '2025-01-01';
  const attempt = (id, verdict) => ({ ...row(0, verdict, day), externalId: String(id) });
  await Submission.insertMany([attempt(10, 'OK'), attempt(9, 'WRONG_ANSWER'), attempt(11, 'ACCEPTED'),
    attempt(12, 'AC'), attempt(13, 'TIME_LIMIT_EXCEEDED'), attempt(8, 'SUBMITTED'), attempt(14, 'SKIPPED')]);
  const { body } = await get({ range: 'week', from: day, to: day }).expect(200);
  expect(body).toEqual({
    range: 'week', timeZone: 'UTC', from: day, to: day,
    submissions: 5, accepted: 3, acceptanceRate: 0.6,
    submissionsByPeriod: [{ start: '2024-12-30', count: 5 }], weakTopics: 'not enough data',
    elapsedTimeToFix: { problems: 1, medianSeconds: 'not enough data' },
    activityByDay: { '2025-01-01': 5 }, solvedByRating: { 800: 1 },
  });
});

test('empty histories and small samples keep counts and suppress conclusions', async () => {
  const query = { from: '2024-02-01', to: '2024-02-29' };
  await Submission.insertMany(['PENDING', 'SKIPPED', 'TESTING', 'SUBMITTED'].map(v => row(0, v, '2024-02-01')));
  expect((await get(query)).body).toMatchObject({
    submissions: 0, accepted: 0, acceptanceRate: 'not enough data', weakTopics: 'not enough data',
    elapsedTimeToFix: { problems: 0, medianSeconds: 'not enough data' },
    submissionsByPeriod: [], activityByDay: {}, solvedByRating: {},
  });
  await Submission.insertMany([0, 1, 2, 3].map(i => row(i, 'OK', '2024-02-29T23:59:59.999Z')));
  expect((await get(query)).body).toMatchObject({
    submissions: 4, accepted: 4, acceptanceRate: 'not enough data', weakTopics: 'not enough data',
    elapsedTimeToFix: { problems: 0 }, solvedByRating: { 800: 4 },
  });
});

test.each([
  ['week', ['2024-12-23', '2024-12-30', '2025-01-06'], [1, 2, 1]],
  ['month', ['2024-12-01', '2025-01-01'], [2, 2]],
  ['year', ['2024-01-01', '2025-01-01'], [2, 2]],
])('%s periods use local midnight in a half-hour zone', async (range, starts, counts) => {
  const times = ['2024-12-29T18:29:59Z', '2024-12-29T18:30:00Z', '2024-12-31T18:30:00Z', '2025-01-05T18:30:00Z'];
  await Submission.insertMany(times.map(time => row(0, 'OK', time)));
  const { body } = await get({ range, timeZone: 'Asia/Kolkata', from: '2024-12-29', to: '2025-01-06' }).expect(200);
  expect(body.submissionsByPeriod).toEqual(starts.map((start, i) => ({ start, count: counts[i] })));
  expect(body.activityByDay).toEqual({ '2024-12-29': 1, '2024-12-30': 1, '2025-01-01': 1, '2025-01-06': 1 });
  expect((await get({ range: 'week', timeZone: 'Asia/Kolkata', to: '2025-01-05' })).body)
    .toMatchObject({ from: '2024-12-30', submissions: 2, solvedByRating: {} });
});

test('local day boundaries and elapsed median across the spring clock change', async () => {
  const rows = [row(5, 'OK', '2025-03-09T04:59:59Z'), row(6, 'OK', '2025-03-10T04:00:00Z')];
  for (let i = 0; i < 5; i++) {
    rows.push(row(i, 'WRONG_ANSWER', '2025-03-09T06:30:00Z'), row(i, 'OK', '2025-03-09T07:30:00Z'));
  }
  await Submission.insertMany(rows);
  const { body } = await get({ from: '2025-03-09', to: '2025-03-09', timeZone: 'America/New_York' });
  expect(body.activityByDay).toEqual({ '2025-03-09': 10 });
  expect(body.elapsedTimeToFix).toEqual({ problems: 5, medianSeconds: 3600 });
});

test('first attempts before the window count, future solves and already solved repeats do not', async () => {
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(row(i, 'WRONG_ANSWER', '2024-12-31'), row(i, 'OK', '2025-01-02'));
    rows.push(row(i + 5, 'WRONG_ANSWER', '2025-01-02'), row(i + 5, 'OK', '2025-01-03'));
  }
  rows.push(row(10, 'OK', '2024-12-31'), row(10, 'WRONG_ANSWER', '2025-01-02'), row(10, 'OK', '2025-01-02T12:00Z'));
  await Submission.insertMany(rows);
  const { body } = await get({ from: '2025-01-02', to: '2025-01-02' });
  expect(body.elapsedTimeToFix).toEqual({ problems: 5, medianSeconds: 172800 });
  expect(body.solvedByRating).toEqual({ 800: 5 });
  expect(body.weakTopics.map(t => [t.topic, t.wrongFirstShare, t.unsolvedShare]))
    .toEqual([['greedy', 1, 1], ['dp', 1, 0]]);
});

test('rejects malformed or reversed windows, invalid zones and unsupported grouping', async () => {
  for (const query of [{ from: '2025-02-29' }, { to: '2024-01-01T00:00Z' }, { range: 'day' },
    { from: '2025-01-03', to: '2025-01-02' }, { timeZone: 'Not/AZone' }, { timeZone: '+02:00' }]) {
    await get(query).expect(400);
  }
});

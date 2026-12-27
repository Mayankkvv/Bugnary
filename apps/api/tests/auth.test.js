import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';

const secret = randomBytes(32);
const api = request(createApp(secret));
const database = 'bugnary_test_' + randomUUID().replaceAll('-', '');
const password = randomBytes(18).toString('hex');
const profile = {
  name: 'Test User',
  email: 'test@example.com',
  codeforcesHandle: 'example',
};
const credentials = { email: profile.email, password };
let userId;

beforeAll(async () => {
  // Never use the application's connection string or database for tests.
  await mongoose.connect('mongodb://127.0.0.1:27017', {
    dbName: database,
    serverSelectionTimeoutMS: 4000,
  });
  await User.init();
  const user = await User.create({ ...profile, passwordHash: await bcrypt.hash(password, 12) });
  userId = user.id;
}, 15000);

afterAll(async () => {
  try {
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === database) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    await mongoose.disconnect();
  }
});

function verifyAccount(body) {
  expect(Object.keys(body).sort()).toEqual(['token', 'user']);
  expect(Object.keys(body.user).sort()).toEqual(['codeforcesHandle', 'createdAt', 'email', 'id', 'name']);
  const claims = jwt.verify(body.token, secret, { algorithms: ['HS256'] });
  expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'sub']);
  expect(claims.sub).toBe(body.user.id);
  expect(claims.exp - claims.iat).toBe(3600);
}

test('register normalizes email, hashes the password and returns only public fields', async () => {
  const res = await api.post('/api/auth/register')
    .send({ ...profile, email: '  New@Example.com ', password });
  expect(res.status).toBe(201);
  verifyAccount(res.body);
  expect(res.body.user.email).toBe('new@example.com');
  const saved = await User.findById(res.body.user.id).select('+passwordHash');
  expect(await bcrypt.compare(password, saved.passwordHash)).toBe(true);
  expect(bcrypt.getRounds(saved.passwordHash)).toBe(12);
  expect((await User.findById(saved.id)).passwordHash === undefined).toBe(true);
});

test('register rejects a duplicate email regardless of case', async () => {
  await api.post('/api/auth/register')
    .send({ ...profile, email: profile.email.toUpperCase(), password })
    .expect(409);
});

test('login issues an expiring token and me returns its owner', async () => {
  const login = await api.post('/api/auth/login').send(credentials);
  expect(login.status).toBe(200);
  verifyAccount(login.body);
  const me = await api.get('/api/auth/me').set('Authorization', 'Bearer ' + login.body.token);
  expect(me.status).toBe(200);
  expect(Object.keys(me.body.user).sort()).toEqual(Object.keys(login.body.user).sort());
  expect(me.body.user.id).toBe(userId);
  expect(me.body.user.email).toBe(profile.email);
});

test('wrong password and unknown email give the same generic error', async () => {
  for (const body of [{ ...credentials, password: password + 'x' }, { ...credentials, email: 'none@example.com' }]) {
    const res = await api.post('/api/auth/login').send(body);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password');
  }
});

test('register and login reject malformed input and oversized UTF-8 passwords', async () => {
  for (const body of [
    { ...profile, password, name: ' ' },
    { ...profile, password, email: 'invalid' },
    { ...profile, password: 'x' },
    { ...profile, password: '€'.repeat(25) },
    { ...profile, password, role: 'admin' },
  ]) {
    await api.post('/api/auth/register').send(body).expect(400);
  }
  await api.post('/api/auth/login').send({ email: profile.email }).expect(400);
});

test('me rejects missing token', async () => {
  await api.get('/api/auth/me').expect(401);
});

test('me rejects malformed and incorrectly signed tokens', async () => {
  const invalid = jwt.sign({ sub: userId }, randomBytes(32), { expiresIn: '1h' });
  for (const token of ['malformed', invalid]) {
    await api.get('/api/auth/me').set('Authorization', 'Bearer ' + token).expect(401);
  }
});

test('me rejects an expired token even with the correct signature', async () => {
  const expired = jwt.sign({ sub: userId }, secret, { expiresIn: -60 });
  await api.get('/api/auth/me').set('Authorization', 'Bearer ' + expired).expect(401);
});

import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { readConfig } from '../src/config.js';

test('production requires a strong signing secret, invite, Redis, HTTPS and a valid queue limit', () => {
  const env = { NODE_ENV: 'production', MONGO_URI: 'mongodb://mongo/app', JWT_SECRET: randomBytes(32).toString('hex'),
    REDIS_URL: 'redis://redis', INVITE_CODE: randomBytes(16).toString('hex'), WEB_ORIGIN: 'https://app.example.org:443' };
  for (const key of ['JWT_SECRET', 'INVITE_CODE', 'REDIS_URL', 'WEB_ORIGIN'])
    expect(() => readConfig({ ...env, [key]: '' })).toThrow();
  expect(() => readConfig({ ...env, QUEUE_LIMIT: '-1' })).toThrow();
  expect(readConfig(env).web).toBe('https://app.example.org');
});

test('startup requires JWT_SECRET', () => {
  expect(() => readConfig({ MONGO_URI: 'mongodb://localhost' })).toThrow('JWT_SECRET is required');
});

test('startup requires MONGO_URI', () => {
  expect(() => readConfig({ JWT_SECRET: randomBytes(32).toString('hex') })).toThrow('MONGO_URI is required');
});

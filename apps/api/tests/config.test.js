import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { readConfig } from '../src/config.js';

test('startup requires JWT_SECRET', () => {
  expect(() => readConfig({ MONGO_URI: 'mongodb://localhost' })).toThrow('JWT_SECRET is required');
});

test('startup requires MONGO_URI', () => {
  expect(() => readConfig({ JWT_SECRET: randomBytes(32).toString('hex') })).toThrow('MONGO_URI is required');
});

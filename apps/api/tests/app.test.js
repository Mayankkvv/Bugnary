import request from 'supertest';
import { test, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';

const app = createApp(randomBytes(32));

test('GET /api/health reports that the API is running', async () => {
  await request(app)
    .get('/api/health')
    .expect('Content-Type', /json/)
    .expect(200, { status: 'ok' });
});

test('unknown routes return a JSON 404', async () => {
  await request(app)
    .get('/api/missing')
    .expect(404, { error: 'Not found' });
});

test('malformed JSON returns 400 without the request body or stack trace', async () => {
  await request(app)
    .post('/api/health')
    .set('Content-Type', 'application/json')
    .send('{"private":"do not reflect",')
    .expect(400, { error: 'Invalid JSON' });
});

test('unexpected failures return a generic 500 without internal details', async () => {
  const json = vi.spyOn(app.response, 'json').mockImplementationOnce(() => {
    throw new Error('private diagnostic');
  });
  try {
    await request(app)
      .get('/api/health')
      .expect(500, { error: 'Internal server error' });
  } finally {
    json.mockRestore();
  }
});

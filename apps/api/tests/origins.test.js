import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.js';
import { extensionOrigin, localWeb } from '../src/origins.js';

const api = request(createApp(randomBytes(32)));
test.each([extensionOrigin, localWeb()])('permits only the exact requesting origin %s', async origin => {
  await api.options('/api/sessions').set('Origin', origin)
    .expect('Access-Control-Allow-Origin', origin)
    .expect('Access-Control-Allow-Headers', 'Authorization, Content-Type').expect(204);
  await api.get('/api/health').set('Origin', origin).expect('Access-Control-Allow-Origin', origin).expect(200);
});

test.each(['null', 'https://leetcode.com', 'chrome-extension://' + 'a'.repeat(32),
  localWeb() + '0', 'http://localhost:5173'])('blocks origin %s before routing', async origin => {
  const res = await api.post('/api/sessions').set('Origin', origin).expect(403);
  expect(res.headers['access-control-allow-origin']).toBeUndefined();
});

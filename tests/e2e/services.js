import { fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { createServer } from 'vite';
import { test as base } from '@playwright/test';
import { createApiServer } from '../../apps/api/src/socket.js';
import { createSessionQueue } from '../../apps/api/src/queues/sessions.js';
import { User } from '../../apps/api/src/models/User.js';

export const test = base.extend({
  sliceDepth: [4, { option: true }],
  site: async ({ sliceDepth }, use) => {
    const name = 'bugnary_e2e_' + randomUUID().replaceAll('-', '');
    const env = { ...process.env };
    let producer, api, worker, vite;
    try {
      await mongoose.connect('mongodb://127.0.0.1:27017/' + name, { serverSelectionTimeoutMS: 5000 });
      await User.init();
      producer = createSessionQueue(undefined, name);
      await producer.queue.waitUntilReady();
      worker = fork(new URL('./worker.js', import.meta.url), [name], { windowsHide: true });
      await Promise.race([
        once(worker, 'message'),
        once(worker, 'exit').then(() => { throw new Error('Test worker exited before startup'); }),
      ]);

      // Keep the off-by-one slice complete and force a short cutoff on the long chain.
      process.env.SLICE_MAX_DEPTH = String(sliceDepth);
      process.env.SLICE_MAX_SIZE = '256';
      api = createApiServer(randomBytes(32), producer, () =>
        'http://127.0.0.1:' + vite.httpServer.address().port);
      await api.ready;
      api.server.listen(0, process.platform === 'win32' ? '::1' : '127.0.0.1');
      await once(api.server, 'listening');
      process.env.PORT = String(api.server.address().port);
      vite = await createServer({ root: 'apps/web', server: { port: 0 }, logLevel: 'error' });
      await vite.listen();
      await use('http://127.0.0.1:' + vite.httpServer.address().port);
    } finally {
      for (const key of ['PORT', 'SLICE_MAX_DEPTH', 'SLICE_MAX_SIZE']) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
      }
      // A failed close must not skip unrelated cleanup for this test's private resources.
      const errors = [];
      async function clean(action) {
        try { await action(); } catch (error) { errors.push(error); }
      }
      await clean(() => vite?.close());
      await clean(() => api?.io.close());
      if (worker?.connected) await clean(async () => {
        const exit = once(worker, 'exit');
        worker.disconnect();
        await exit;
      });
      if (producer?.connection.status === 'ready' && producer.queue.name === name)
        await clean(() => producer.queue.obliterate({ force: true }));
      await clean(() => producer?.queue.close());
      await clean(() => producer?.connection.disconnect());
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === name)
        await clean(() => mongoose.connection.dropDatabase());
      await clean(() => mongoose.disconnect());
      if (errors.length) throw new AggregateError(errors, 'Browser fixture cleanup failed');
    }
  },
});

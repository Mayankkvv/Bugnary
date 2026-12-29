import { browserOrigins, localWeb } from './origins.js';
import express from 'express';
import { HEALTH_PATH } from '@bugnary/shared';
import { codeforcesRouter } from './routes/codeforces.js';
import { accountRouter } from './routes/account.js';
import { authRouter } from './routes/auth.js';
import { stressTestsRouter } from './routes/stressTests.js';
import { mistakesRouter } from './routes/mistakes.js';
import { profileRouter } from './routes/profile.js';
import { sessionsRouter } from './routes/sessions.js';

export function createApp(jwtSecret, { enqueue, enqueueStress, enqueueImport, queue } = {}, notify, web = localWeb, disconnect) {
  const app = express();
  app.use(browserOrigins(web));
  app.disable('x-powered-by');
  app.use('/api/sessions', sessionsRouter(jwtSecret, enqueue, notify));
  app.use('/api/stress-tests', stressTestsRouter(jwtSecret, enqueueStress));
  app.use(express.json());

  app.get(HEALTH_PATH, (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/account', accountRouter(jwtSecret, queue, disconnect));
  app.use('/api/auth', authRouter(jwtSecret));
  app.use('/api/mistakes', mistakesRouter(jwtSecret));
  app.use('/api/profile', profileRouter(jwtSecret));
  app.use('/api/import/codeforces', codeforcesRouter(jwtSecret, enqueueImport));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);

    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON' });
    }
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'Invalid request' });
    }
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

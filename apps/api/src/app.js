import mongoose from 'mongoose';
import { rateLimit } from 'express-rate-limit';
import { positive } from './config.js';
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

export function createApp(jwtSecret, { enqueue, enqueueStress, enqueueImport, queue, connection } = {}, notify, web = localWeb, disconnect) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
    app.use((req, res, next) => {
      const start = Date.now();
      res.once('finish', () => console.log(JSON.stringify({
        event: 'request', status: res.statusCode, elapsedMs: Date.now() - start,
      })));
      next();
    });
    const limiter = limit => rateLimit({ windowMs: 60000, limit, standardHeaders: 'draft-8',
      legacyHeaders: false, message: { error: 'Too many requests. Try again in a minute.' } });
    const requests = limiter(positive(process.env.REQUESTS_PER_MINUTE, 300));
    app.use((req, res, next) => {
      if (req.path === HEALTH_PATH && !req.headers['x-forwarded-for'] &&
          ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress)) return next();
      requests(req, res, next);
    });
    app.use(['/api/auth/register', '/api/auth/login'], limiter(positive(process.env.AUTH_PER_MINUTE, 10)));
  }
  app.use(browserOrigins(web));
  app.use('/api/sessions', sessionsRouter(jwtSecret, enqueue, notify));
  app.use('/api/stress-tests', stressTestsRouter(jwtSecret, enqueueStress));
  app.use(express.json());

  app.get(HEALTH_PATH, async (_req, res) => {
    if (connection && (mongoose.connection.readyState !== 1 ||
        await connection.ping().catch(() => null) !== 'PONG'))
      return res.status(503).json({ status: 'unavailable' });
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

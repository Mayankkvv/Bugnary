import { json, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createSessionSchema, sessionIdSchema, traceQuerySchema } from '@bugnary/shared';
import { requireAuth } from '../middleware/auth.js';
import { Session, TraceChunk } from '@bugnary/shared/models';

export const CREATE_LIMIT = 10;

export function sessionsRouter(secret, enqueue, notify) {
  const router = Router();
  router.use(requireAuth(secret));
  const limit = rateLimit({
    windowMs: 60_000,
    limit: CREATE_LIMIT,
    keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many session requests' },
  });

  router.post('/', limit, json({ limit: '1mb' }), async (req, res) => {
    const parsed = createSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      const large = parsed.error.issues.some(issue => issue.params?.tooLarge);
      return res.status(large ? 413 : 400).json({
        error: large ? 'Submission too large' : 'Invalid session',
      });
    }

    const session = await Session.create({ ...parsed.data, userId: req.user._id });
    notify?.(session);
    try {
      await enqueue(session.id);
    } catch {
      session.status = 'failed';
      session.error = 'Session queue unavailable';
      await session.save();
      notify?.(session);
      return res.status(503).json({ id: session.id, status: session.status, error: session.error });
    }
    res.status(201).json({ id: session.id, status: session.status });
  });

  router.get('/:id', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Invalid session ID' });
    const session = await Session.findOne({ _id: id.data, userId: req.user._id })
      .select('status error');
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json({ id: session.id, status: session.status, error: session.error });
  });

  router.get('/:id/trace', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    const query = traceQuerySchema.safeParse(req.query);
    if (!id.success || !query.success) return res.status(400).json({ error: 'Invalid trace request' });
    const owner = await Session.findOne({
      _id: id.data, userId: req.user._id, status: { $in: ['done', 'runtime_error'] },
    }).select('_id __v').lean();
    if (owner) {
      const chunk = await TraceChunk.findOne({
        sessionId: owner._id, generation: owner.__v, index: query.data.chunk,
      })
        .select('-_id index events').lean();
      if (chunk) return res.json(chunk);
    }
    res.status(404).json({ error: 'Trace not found' });
  });

  return router;
}

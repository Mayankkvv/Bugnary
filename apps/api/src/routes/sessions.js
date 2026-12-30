import { json, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { CHUNK_SIZE, createSessionSchema, sessionIdSchema, sliceQuerySchema, traceQuerySchema } from '@bugnary/shared';
import { backwardSlice, sliceLimits } from '../services/backwardSlice.js';
import { accountWrite, requireAuth } from '../middleware/auth.js';
import { Mistake, Session, TraceChunk } from '@bugnary/shared/models';

export const CREATE_LIMIT = 10;

function ownedTrace(id, userId) {
  return Session.findOne({
    _id: id, userId, status: { $in: ['done', 'runtime_error'] },
  }).select('_id __v traceChunkCount traceExpiredAt').lean();
}

export function sessionsRouter(secret, enqueue, notify) {
  const limits = sliceLimits(process.env);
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

  router.post('/', limit, json({ limit: '1mb' }), accountWrite(async (req, res) => {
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
    } catch (err) {
      session.status = 'failed';
      session.error = err.code === 'QUEUE_FULL' ? 'Queue full. Try again later.' : 'Session queue unavailable';
      await session.save();
      notify?.(session);
      return res.status(503).json({ id: session.id, status: session.status, error: session.error });
    }
    res.status(201).json({ id: session.id, status: session.status });
  }));

  router.get('/:id', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Invalid session ID' });
    const session = await Session.findOne({ _id: id.data, userId: req.user._id })
      .select('status error output');
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json({ id: session.id, status: session.status, error: session.error, output: session.output });
  });

  router.get('/:id/submission', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Invalid session ID' });
    const submission = await Session.findOne({ _id: id.data, userId: req.user._id })
      .select('-_id site code input expected status error').lean();
    if (!submission) return res.status(404).json({ error: 'Session not found' });
    const mistake = await Mistake.findOne({ sessionId: id.data, userId: req.user._id })
      .select('-_id sessionId category detectedBy createdAt').lean();
    res.set('Cache-Control', 'no-store').json({ id: id.data, ...submission, ...(mistake && { mistake }) });
  });

  router.get('/:id/trace', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    const query = traceQuerySchema.safeParse(req.query);
    if (!id.success || !query.success) return res.status(400).json({ error: 'Invalid trace request' });
    const owner = await ownedTrace(id.data, req.user._id);
    if (owner?.traceExpiredAt) return res.status(410).json({ error: 'Trace expired' });
    if (owner) {
      const chunk = await TraceChunk.findOne({
        sessionId: owner._id, generation: owner.__v, index: query.data.chunk,
      })
        .select('-_id index events').lean();
      if (chunk) return res.json(chunk);
      // Only a request past the published end should terminate pagination.
      // Older sessions have no count, but a later chunk still proves a gap.
      const missing = owner.traceChunkCount != null
        ? query.data.chunk < owner.traceChunkCount
        : await TraceChunk.exists({
          sessionId: owner._id, generation: owner.__v, index: { $gt: query.data.chunk },
        });
      if (missing) return res.status(503).json({ error: 'Trace chunk unavailable' });
    }
    res.status(404).json({ error: 'Trace not found' });
  });

  router.get('/:id/slice', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    const query = sliceQuerySchema.safeParse(req.query);
    if (!id.success || !query.success) return res.status(400).json({ error: 'Invalid slice request' });
    const owner = await ownedTrace(id.data, req.user._id);
    if (owner?.traceExpiredAt) return res.status(410).json({ error: 'Trace expired' });
    if (!owner) return res.status(404).json({ error: 'Slice not found' });

    // Load only referenced chunks from the published attempt, once per request.
    const chunks = new Map();
    async function getEvent(step) {
      const index = Math.floor((step - 1) / CHUNK_SIZE);
      if (!chunks.has(index)) {
        const chunk = await TraceChunk.findOne({
          sessionId: owner._id, generation: owner.__v, index,
        }).select('events.step events.type events.kind events.reads.fromStep events.reads.index ' +
          'events.controlledBy events.oldValues events.value events.fromSteps').lean();
        chunks.set(index, new Map((chunk?.events ?? []).map(event => [event.step, event])));
      }
      return chunks.get(index).get(step);
    }
    const result = await backwardSlice(getEvent, query.data.step, { ...limits, index: query.data.index });
    if (!result) return res.status(404).json({ error: 'Slice not found' });
    res.json(result);
  });

  return router;
}

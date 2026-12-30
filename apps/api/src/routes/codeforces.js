import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { handleSchema, sessionIdSchema } from '@bugnary/shared';
import { CodeforcesImport } from '@bugnary/shared/models';
import { accountWrite, requireAuth } from '../middleware/auth.js';

export function codeforcesRouter(secret, enqueue) {
  const router = Router();
  router.use(requireAuth(secret));
  const limit = rateLimit({
    windowMs: 60000, limit: 5, keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many imports. Try again in a minute.' },
  });

  router.post('/', limit, accountWrite(async (req, res) => {
    const handle = handleSchema.safeParse(req.user.codeforcesHandle);
    if (!handle.success) return res.status(400).json({ error: 'Save a valid Codeforces handle first' });
    let task;
    try {
      task = await CodeforcesImport.create({ userId: req.user._id, handle: handle.data });
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: 'Import already in progress' });
      throw err;
    }
    try {
      await enqueue(task.id);
    } catch (err) {
      await CodeforcesImport.updateOne({ _id: task.id, status: 'queued' },
        { status: 'failed', error: 'queue_unavailable' });
      return res.status(503).json({ id: task.id,
        error: err.code === 'QUEUE_FULL' ? 'Queue full. Try again later.' : 'Import queue unavailable' });
    }
    res.status(202).json({ id: task.id, status: 'queued' });
  }));

  router.get('/:id', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Invalid import ID' });
    const task = await CodeforcesImport.findOne({ _id: id.data, userId: req.user._id })
      .select('-_id status pages processed inserted updated error createdAt').lean();
    if (!task) return res.status(404).json({ error: 'Import not found' });
    res.set('Cache-Control', 'no-store').json({ id: id.data, ...task });
  });
  return router;
}

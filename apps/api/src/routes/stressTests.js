import { json, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { sessionIdSchema, stressTestSchema } from '@bugnary/shared';
import { StressTest } from '@bugnary/shared/models';
import { accountWrite, requireAuth } from '../middleware/auth.js';

export const STRESS_CREATE_LIMIT = 5;

export function stressTestsRouter(secret, enqueue) {
  const router = Router();
  router.use(requireAuth(secret));
  const limit = rateLimit({
    windowMs: 60000, limit: STRESS_CREATE_LIMIT, keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many stress tests. Try again in a minute.' },
  });

  router.post('/', limit, json({ limit: '1mb' }), accountWrite(async (req, res) => {
    const parsed = stressTestSchema.safeParse(req.body);
    if (!parsed.success) {
      const large = parsed.error.issues.some(issue => issue.params?.tooLarge);
      return res.status(large ? 413 : 400).json({
        error: large ? 'Program too large' : 'Expected code, brute, generator and an integer size from 1 to 100000',
      });
    }
    const test = await StressTest.create({ ...parsed.data, userId: req.user._id });
    try {
      await enqueue(test.id);
    } catch (err) {
      const message = err.code === 'QUEUE_FULL' ? 'Queue full. Try again later.' : 'Stress-test queue unavailable';
      await StressTest.updateOne({ _id: test.id, status: 'queued' }, { status: 'failed', message });
      return res.status(503).json({ id: test.id, error: message });
    }
    res.status(201).json({ id: test.id, status: test.status });
  }));

  router.get('/:id', async (req, res) => {
    const id = sessionIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'Invalid stress-test ID' });
    const result = await StressTest.findOne({ _id: id.data, userId: req.user._id })
      .select('-_id size status tested seed input solutionOutput bruteOutput program reason message ' +
        'original smallestFound shrinkAttempts shrinkErrors shrinkStop').lean();
    if (!result) return res.status(404).json({ error: 'Stress test not found' });
    if (result.status === 'mismatch') {
      // Keep the original top-level fields for existing clients and support older jobs.
      const { size, seed, input, solutionOutput, bruteOutput } = result;
      result.original ??= { size, seed, input, solutionOutput, bruteOutput };
      result.smallestFound ??= result.original;
      Object.assign(result, result.original);
    }
    res.set('Cache-Control', 'no-store').json({ id: id.data, ...result });
  });
  return router;
}

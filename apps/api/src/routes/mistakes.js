import { Router } from 'express';
import { mistakeSchema } from '@bugnary/shared';
import { Mistake, Session } from '@bugnary/shared/models';
import { accountWrite, requireAuth } from '../middleware/auth.js';

export function mistakesRouter(secret) {
  const router = Router();
  router.post('/', requireAuth(secret), accountWrite(async (req, res) => {
    const parsed = mistakeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid session ID or mistake category' });
    const { sessionId, category } = parsed.data;
    const userId = req.user._id;
    const session = await Session.findOne({ _id: sessionId, userId }).select('problemId').lean();
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const mistake = await Mistake.findOneAndUpdate({ userId, sessionId }, {
      $set: { category, detectedBy: 'user' },
      $setOnInsert: { problemId: session.problemId },
    }, { upsert: true, returnDocument: 'after' }).select('-_id sessionId problemId category detectedBy createdAt').lean();
    res.json(mistake);
  }));
  return router;
}

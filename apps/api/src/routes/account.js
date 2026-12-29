import { setTimeout as sleep } from 'node:timers/promises';
import bcrypt from 'bcrypt';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { loginSchema } from '@bugnary/shared';
import {
  CodeforcesImport, Mistake, Revision, Session, StressTest, Submission, TraceChunk, User,
} from '@bugnary/shared/models';
import { requireAuth } from '../middleware/auth.js';

const confirmation = loginSchema.pick({ password: true });

async function erase(userId, queue) {
  const owner = { userId };
  const sessions = await Session.distinct('_id', owner);
  const ids = [...sessions, ...await StressTest.distinct('_id', owner),
    ...await CodeforcesImport.distinct('_id', owner)];
  // All three producer paths use the parent document ID as BullMQ job ID.
  // A locked job can finish, but its account can no longer admit writes.
  for (let i = 0; i < ids.length; i += 50) {
    await Promise.all(ids.slice(i, i + 50).map(id => queue.remove(String(id))));
  }
  for (let i = 0; i < sessions.length; i += 500) {
    await TraceChunk.deleteMany({ sessionId: { $in: sessions.slice(i, i + 500) } });
  }
  for (const model of [Mistake, Revision, Submission, CodeforcesImport, StressTest, Session]) {
    await model.deleteMany(owner);
  }
  await User.deleteOne({ _id: userId, deleting: true });
}

export function accountRouter(secret, queue, disconnect) {
  const router = Router();
  const limit = rateLimit({
    windowMs: 60000, limit: 5, keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many confirmation attempts. Try again in a minute.' },
  });
  router.delete('/', requireAuth(secret), limit, async (req, res) => {
    const input = confirmation.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Enter your current password.' });
    const id = req.user.id;
    const account = await User.findById(id).select('+passwordHash');
    if (!account || !await bcrypt.compare(input.data.password, account.passwordHash)) {
      return res.status(403).json({ error: 'Incorrect password.' });
    }

    // Close admission first, then drain already admitted writes. A running
    // sandbox or HTTP fetch does not hold a claim while it waits.
    const claimed = await User.updateOne({ _id: id, deleting: { $ne: true } }, { deleting: true });
    if (!claimed.matchedCount) return res.status(409).json({ error: 'Deletion already in progress.' });
    let deleted = false;
    try {
      const deadline = Date.now() + 10000;
      while (await User.exists({ _id: id, activeWrites: { $gt: 0 } })) {
        if (Date.now() >= deadline) return res.status(409).json({ error: 'Account busy. Try again.' });
        await sleep(50);
      }
      await erase(id, queue);
      deleted = true;
      disconnect?.(id);
      res.sendStatus(204);
    } catch {
      res.status(503).json({ error: 'Could not finish deleting your account. Please try again.' });
    } finally {
      if (!deleted) await User.updateOne({ _id: id }, { deleting: false });
    }
  });
  return router;
}

import { Router } from 'express';
import { z } from 'zod';
import { accountWrite, requireAuth } from '../middleware/auth.js';
import { dueRevisions } from '../services/revisions.js';
import { profileStats, periodStart } from '../services/analyticsService.js';

const date = z.iso.date().refine(value => !value.startsWith('0000'));
const statsQuery = z.strictObject({
  range: z.enum(['week', 'month', 'year']).default('week'),
  from: date.optional(),
  to: date.optional(),
  timeZone: z.string().min(1).max(100).regex(/^[a-zA-Z][a-zA-Z0-9_+./-]*$/).default('UTC'),
});

export function profileRouter(secret) {
  const router = Router();
  router.get('/revisions', requireAuth(secret), accountWrite(async (req, res) => {
    if (Object.keys(req.query).length) return res.status(400).json({ error: 'Unexpected query parameters' });
    const revisions = await dueRevisions(req.user._id);
    res.set('Cache-Control', 'private, no-store').json({ revisions });
  }));

  router.get('/stats', requireAuth(secret), async (req, res) => {
    const parsed = statsQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid stats query' });
    const { range, timeZone } = parsed.data;
    let calendar;
    try {
      // Swedish short dates are ISO calendar dates, independent of the server's zone.
      calendar = new Intl.DateTimeFormat('sv-SE', { timeZone });
    } catch {
      return res.status(400).json({ error: 'Invalid time zone' });
    }
    const to = parsed.data.to ?? calendar.format(new Date());
    const from = parsed.data.from ?? periodStart(to, range);
    if (from > to) return res.status(400).json({ error: 'from must not be after to' });
    const stats = await profileStats(req.user._id, { range, from, to }, calendar);
    res.set('Cache-Control', 'private, no-store').json({ range, from, to, timeZone, ...stats });
  });
  return router;
}

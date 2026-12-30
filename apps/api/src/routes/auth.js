import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { loginSchema, registerSchema, saveHandleSchema } from '@bugnary/shared';
import { User } from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';

export function authRouter(secret, invite = process.env.INVITE_CODE) {
  const router = Router();
  const account = user => ({
    user: user.toJSON(),
    token: jwt.sign({}, secret, { subject: user.id, algorithm: 'HS256', expiresIn: '1h' }),
  });

  router.post('/register', async (req, res) => {
    const input = registerSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid registration' });
    const { password, inviteCode, ...profile } = input.data;
    if (invite) {
      const supplied = Buffer.from(inviteCode ?? '');
      const expected = Buffer.from(invite);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
        return res.status(403).json({ error: 'A valid invitation code is required' });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    try {
      const user = await User.create({ ...profile, passwordHash });
      res.status(201).json(account(user));
    } catch (err) {
      // The unique index also covers simultaneous registrations.
      if (err.code === 11000) return res.status(409).json({ error: 'Email already registered' });
      throw err;
    }
  });

  router.post('/login', async (req, res) => {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid login' });
    const { email, password } = input.data;
    const user = await User.findOne({ email, deleting: { $ne: true } }).select('+passwordHash');
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    res.json(account(user));
  });

  router.post('/codeforces-handle', requireAuth(secret), async (req, res) => {
    const input = saveHandleSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid Codeforces handle' });
    req.user.codeforcesHandle = input.data.codeforcesHandle;
    await req.user.save();
    res.json({ user: req.user.toJSON() });
  });

  router.get('/me', requireAuth(secret), (req, res) => {
    res.json({ user: req.user.toJSON() });
  });

  return router;
}

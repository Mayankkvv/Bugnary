import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User } from '../models/User.js';

export function requireAuth(secret) {
  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    const unauthorized = () => res.status(401).json({ error: 'Unauthorized' });
    if (!token) return unauthorized();

    let claims;
    try {
      claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch {
      return unauthorized();
    }
    if (!Number.isInteger(claims.exp) || !mongoose.isObjectIdOrHexString(claims.sub)) {
      return unauthorized();
    }
    req.user = await User.findById(claims.sub);
    if (!req.user) return unauthorized();
    next();
  };
}

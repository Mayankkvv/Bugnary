import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User, withAccountWrite } from '@bugnary/shared/models';

export async function authenticate(token, secret) {
  if (typeof token !== 'string') return null;
  let claims;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (!Number.isInteger(claims.exp) || !mongoose.isObjectIdOrHexString(claims.sub)) return null;
  const user = await User.findOne({ _id: claims.sub, deleting: { $ne: true } });
  return user && { user, expires: claims.exp * 1000 };
}

export function requireAuth(secret) {
  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    const account = await authenticate(token, secret);
    if (!account) return res.status(401).json({ error: 'Unauthorized' });
    req.user = account.user;
    next();
  };
}

export function accountWrite(handler) {
  return async (req, res) => {
    const allowed = await withAccountWrite(req.user._id, () => handler(req, res));
    if (!allowed) res.status(401).json({ error: 'Unauthorized' });
  };
}

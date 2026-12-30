export function positive(value, fallback) {
  const n = Number(value || fallback);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Invalid positive limit');
  return n;
}

export function readConfig(env) {
  if (!env.JWT_SECRET?.trim()) throw new Error('JWT_SECRET is required');
  if (!env.MONGO_URI?.trim()) throw new Error('MONGO_URI is required');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  if (env.NODE_ENV === 'production') {
    if (env.JWT_SECRET.trim().length < 32 || !(env.INVITE_CODE?.trim().length >= 16) ||
        env.INVITE_CODE.length > 256 || env.INVITE_CODE === env.JWT_SECRET ||
        !env.REDIS_URL || !env.WEB_ORIGIN?.startsWith('https://')) throw new Error('Incomplete production configuration');
  }
  return { port, mongoUri: env.MONGO_URI, jwtSecret: env.JWT_SECRET,
    web: new URL(env.WEB_ORIGIN || 'http://127.0.0.1:5173').origin,
    queueLimit: positive(env.QUEUE_LIMIT, 50) };
}

export function readConfig(env) {
  if (!env.JWT_SECRET?.trim()) throw new Error('JWT_SECRET is required');
  if (!env.MONGO_URI?.trim()) throw new Error('MONGO_URI is required');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return { port, mongoUri: env.MONGO_URI, jwtSecret: env.JWT_SECRET };
}

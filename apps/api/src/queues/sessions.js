import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { LOCAL_REDIS_URL, SESSION_QUEUE } from '@bugnary/shared';
export { LOCAL_REDIS_URL };

// Count the shared BullMQ backlog and reserve capacity in one Redis operation.
// A crashed producer's reservation expires. No admission on a Redis failure.
const reserve = `
  local now = tonumber(redis.call('TIME')[1])
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
  local count = redis.call('ZCARD', KEYS[1])
  for i = 2, 4 do count = count + redis.call('LLEN', KEYS[i]) end
  for i = 5, 7 do count = count + redis.call('ZCARD', KEYS[i]) end
  if count >= tonumber(ARGV[1]) then return 0 end
  redis.call('ZADD', KEYS[1], now + 30, ARGV[2])
  redis.call('EXPIRE', KEYS[1], 31)
  return 1
`;

export function createSessionQueue(url = LOCAL_REDIS_URL, name = SESSION_QUEUE, limit = 50) {
  const connection = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 3000,
  });
  const queue = new Queue(name, { connection, defaultJobOptions: {
    removeOnComplete: 500, removeOnFail: 500,
  } });
  const keys = ['reservations', 'wait', 'active', 'paused', 'delayed', 'prioritized', 'waiting-children']
    .map(key => queue.toKey(key));
  async function add(type, data, options) {
    if (connection.status !== 'ready') throw new Error('Redis is unavailable');
    const ticket = randomUUID();
    if (!await connection.eval(reserve, keys.length, ...keys, limit, ticket))
      throw Object.assign(new Error('Queue full'), { code: 'QUEUE_FULL' });
    try {
      await queue.add(type, data, options);
    } finally {
      await connection.zrem(keys[0], ticket).catch(() => {});
    }
  }
  // Avoid printing connection details. Request failures are persisted by the API.
  queue.on('error', () => console.error('Session queue unavailable'));

  return {
    queue,
    connection,
    async enqueueImport(importId) {
      await add('codeforces', { importId }, { jobId: importId, attempts: 1 });
    },
    async enqueueStress(stressTestId) {
      await add('stress', { stressTestId }, { jobId: stressTestId, attempts: 1 });
    },
    async enqueue(sessionId) {
      await add('session', { sessionId }, {
        jobId: sessionId, attempts: 2, backoff: { type: 'fixed', delay: 1000 },
      });
    },
  };
}

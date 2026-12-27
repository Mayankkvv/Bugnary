import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const LOCAL_REDIS_URL = 'redis://127.0.0.1:16379';

export function createSessionQueue(url = LOCAL_REDIS_URL, name = 'bugnary-sessions') {
  const connection = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 3000,
  });
  const queue = new Queue(name, { connection });
  // Avoid printing connection details. Request failures are persisted by the API.
  queue.on('error', () => console.error('Session queue unavailable'));

  return {
    queue,
    connection,
    async enqueue(sessionId) {
      // BullMQ can otherwise wait indefinitely for its first connection.
      if (connection.status !== 'ready') throw new Error('Redis is unavailable');
      await queue.add('session', { sessionId }, { jobId: sessionId });
    },
  };
}

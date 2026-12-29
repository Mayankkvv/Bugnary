import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { LOCAL_REDIS_URL, SESSION_QUEUE } from '@bugnary/shared';
export { LOCAL_REDIS_URL };

export function createSessionQueue(url = LOCAL_REDIS_URL, name = SESSION_QUEUE) {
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
    async enqueueImport(importId) {
      if (connection.status !== 'ready') throw new Error('Redis is unavailable');
      await queue.add('codeforces', { importId }, { jobId: importId, attempts: 1 });
    },
    async enqueueStress(stressTestId) {
      if (connection.status !== 'ready') throw new Error('Redis is unavailable');
      await queue.add('stress', { stressTestId }, { jobId: stressTestId, attempts: 1 });
    },
    async enqueue(sessionId) {
      // BullMQ can otherwise wait indefinitely for its first connection.
      if (connection.status !== 'ready') throw new Error('Redis is unavailable');
      await queue.add('session', { sessionId }, {
        jobId: sessionId, attempts: 2, backoff: { type: 'fixed', delay: 1000 },
      });
    },
  };
}

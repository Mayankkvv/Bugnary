import { pathToFileURL } from 'node:url';
import { Worker } from 'bullmq';
import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import { LOCAL_REDIS_URL, SESSION_QUEUE, statusChannel } from '@bugnary/shared';
import { Session, TraceChunk, StressTest } from '@bugnary/shared/models';
import { failStress, processStress } from './jobs/stressTestWorker.js';
import { markExhausted, processSession } from './process-session.js';

export async function createWorker({ url = LOCAL_REDIS_URL, name = SESSION_QUEUE, sandbox } = {}) {
  await Promise.all([Session.init(), TraceChunk.init(), StressTest.init()]);
  const publisher = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 2000 });
  const unavailable = () => console.error('Session updates unavailable');
  publisher.on('error', unavailable);
  // Live delivery is best effort. A publish failure must never rerun user code.
  async function publish(sessionId, { status, error = null }) {
    await publisher.publish(statusChannel(name), JSON.stringify({ sessionId, status, error }))
      .catch(unavailable);
  }
  const worker = new Worker(name, job =>
    job.name === 'stress' ? processStress(job) : processSession(job, sandbox, publish), {
    concurrency: 1,
    connection: { url, maxRetriesPerRequest: null },
  });
  worker.on('error', () => console.error('Session worker unavailable'));
  worker.once('closed', () => publisher.disconnect());
  worker.on('failed', job => {
    const finalize = job?.name === 'stress' ? failStress(job) : markExhausted(job, publish);
    finalize.catch(() => console.error('Could not finalize failed job'));
  });
  return worker;
}

async function start() {
  if (!process.env.MONGO_URI?.trim()) throw new Error('MONGO_URI is required');
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  const worker = await createWorker({ url: process.env.REDIS_URL || LOCAL_REDIS_URL });
  const shutdown = async () => {
    await worker.close();
    await mongoose.disconnect();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  await worker.waitUntilReady();
  console.log('Bugnary session worker ready');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch(() => {
    console.error('Cannot start Bugnary worker. Check MongoDB and Redis configuration.');
    process.exit(1);
  });
}

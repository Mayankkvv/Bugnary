import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { cleanTraces, retentionDays } from './retention.js';
import { pathToFileURL } from 'node:url';
import { Worker } from 'bullmq';
import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import { LOCAL_REDIS_URL, SESSION_QUEUE, statusChannel } from '@bugnary/shared';
import { Session, TraceChunk, StressTest, Problem, Submission, CodeforcesImport, Mistake, User } from '@bugnary/shared/models';
import { failImport, processImport, statusClient } from './jobs/codeforces.js';
import { failStress, processStress } from './jobs/stressTestWorker.js';
import { markExhausted, processSession } from './process-session.js';

export async function createWorker({ url = LOCAL_REDIS_URL, name = SESSION_QUEUE, sandbox, fetchPage } = {}) {
  await Promise.all([Session.init(), TraceChunk.init(), StressTest.init(),
    Problem.init(), Submission.init(), CodeforcesImport.init(), Mistake.init()]);
  const publisher = new Redis(url, { maxRetriesPerRequest: 1, commandTimeout: 2000 });
  const unavailable = () => console.error('Session updates unavailable');
  publisher.on('error', unavailable);
  // Live delivery is best effort. A publish failure must never rerun user code.
  async function publish(sessionId, { status, error = null }) {
    await publisher.publish(statusChannel(name), JSON.stringify({ sessionId, status, error }))
      .catch(unavailable);
  }
  const readPage = statusClient(publisher, fetchPage);
  const worker = new Worker(name, job => {
    if (job.name === 'codeforces') return processImport(job, readPage);
    if (job.name === 'stress') return processStress(job);
    return processSession(job, sandbox, publish);
  }, {
    concurrency: 1,
    connection: { url, maxRetriesPerRequest: null },
  });
  worker.on('error', () => console.error('Session worker unavailable'));
  worker.redisReady = async () => publisher.status === 'ready' && await publisher.ping() === 'PONG';
  worker.once('closed', () => publisher.disconnect());
  // BullMQ cannot remove a locked job. Discard its ID once the lock is released.
  async function removeDeletedJob(job) {
    if (!job) return;
    const model = job.name === 'stress' ? StressTest : job.name === 'codeforces' ? CodeforcesImport : Session;
    const parent = await model.findById(job.id).select('userId').lean();
    if (!parent || !await User.exists({ _id: parent.userId, deleting: { $ne: true } })) await job.remove();
  }
  for (const event of ['completed', 'failed']) {
    worker.on(event, job => removeDeletedJob(job).catch(() => console.error('Could not clean up job ID')));
  }
  worker.on('failed', job => {
    const finalize = job?.name === 'codeforces' ? failImport(job)
      : job?.name === 'stress' ? failStress(job) : markExhausted(job, publish);
    finalize.catch(() => console.error('Could not finalize failed job'));
  });
  return worker;
}

async function start() {
  if (!process.env.MONGO_URI?.trim()) throw new Error('MONGO_URI is required');
  const production = process.env.NODE_ENV === 'production';
  const days = production || process.env.TRACE_RETENTION_DAYS ? retentionDays(process.env) : null;
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  const worker = await createWorker({ url: process.env.REDIS_URL || LOCAL_REDIS_URL });
  let stopping = false;
  let cleaning;
  function cleanup() {
    if (!days || cleaning || stopping) return;
    cleaning = cleanTraces(days).then(count => {
      if (count) console.log(JSON.stringify({ event: 'traces-expired', count }));
    }).catch(() => console.error('Trace cleanup unavailable')).finally(() => { cleaning = null; });
  }
  async function heartbeat() {
    if (!production || stopping || !worker.isRunning() || mongoose.connection.readyState !== 1) return;
    try {
      if (!await worker.redisReady()) return;
      await promisify(execFile)('docker', ['image', 'inspect', '--format={{.Id}}', 'bugnary-sandbox:step12'],
        { timeout: 4000, env: { PATH: process.env.PATH } });
      await writeFile('/tmp/ready', 'ready');
    } catch {
      console.error('Worker readiness check failed');
    }
  }
  const retentionTimer = setInterval(cleanup, 60000);
  const pulse = setInterval(heartbeat, 10000);
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(retentionTimer);
    clearInterval(pulse);
    await worker.close();
    await cleaning;
    await mongoose.disconnect();
    console.log('Bugnary worker stopped');
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  await worker.waitUntilReady();
  cleanup();
  await heartbeat();
  console.log('Bugnary session worker ready');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fatal = () => {
    console.error('Bugnary worker stopped unexpectedly');
    process.exit(1);
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
  start().catch(() => {
    console.error('Cannot start Bugnary worker. Check MongoDB and Redis configuration.');
    process.exit(1);
  });
}

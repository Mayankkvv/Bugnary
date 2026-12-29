import { CHUNK_SIZE, MAX_ERROR_LENGTH, sessionIdSchema } from '@bugnary/shared';
import { Mistake, Session, TraceChunk, withAccountWrite } from '@bugnary/shared/models';
import { runJob } from '../../../sandbox/runner.js';

const failure = 'Session processing failed';
const warningLabels = new Map([
  ['signed_overflow', 'overflow'],
  ['out_of_bounds', 'out_of_bounds'],
  ['uninitialized_read', 'uninitialised'],
]);

async function labelWarning(session, trace) {
  const warning = trace?.find(event => event.type === 'warning' && warningLabels.has(event.value));
  if (!warning) return;
  // Only insert. A manual label may already exist when the worker finishes.
  await Mistake.updateOne({ userId: session.userId, sessionId: session._id }, {
    $setOnInsert: { problemId: session.problemId, category: warningLabels.get(warning.value), detectedBy: 'auto' },
  }, { upsert: true });
}

function outcome(result) {
  switch (result.status) {
    case 'done': return { status: 'done', error: null };
    case 'compile_error':
    case 'unsupported': {
      // Drop source excerpts and bound the diagnostic.
      const lines = result.error?.split(/\r?\n/) ?? [];
      const diagnostic = lines.find(line => /^unsupported:|\berror:/.test(line));
      return { status: result.status, error: (diagnostic || result.status).slice(0, MAX_ERROR_LENGTH) };
    }
    case 'timeout': return { status: 'timeout', error: 'Time limit exceeded' };
    case 'output_limit': return { status: 'runtime_error', error: 'Output limit exceeded' };
    case 'runtime_error': {
      if (result.exitCode === 4 && result.error?.startsWith('input error:'))
        return { status: 'runtime_error', error: result.error.trim().slice(0, MAX_ERROR_LENGTH) };
      const last = result.trace?.at(-1);
      const error = last?.type === 'warning' ? last.value + ' at line ' + last.line
        : result.oomKilled ? 'Memory limit exceeded' : 'Program exited with an error';
      return { status: 'runtime_error', error: error.slice(0, MAX_ERROR_LENGTH) };
    }
    default: throw new Error(failure);
  }
}

async function storeTrace(sessionId, generation, events) {
  const writes = [];
  for (let start = 0; start < events.length; start += CHUNK_SIZE) {
    const index = writes.length;
    writes.push({
      updateOne: {
        filter: { sessionId, index, generation: { $lte: generation } },
        update: { $set: { generation, events: events.slice(start, start + CHUNK_SIZE) } },
        upsert: true,
      },
    });
  }
  if (writes.length) await TraceChunk.bulkWrite(writes);
  return writes.length;
}

export async function processSession(job, sandbox = runJob, publish) {
  const sessionId = sessionIdSchema.parse(job.data.sessionId);
  // Resume interrupted jobs but never replay completed submissions. The version
  // prevents a late attempt from publishing over a newer attempt.
  const session = await Session.findOneAndUpdate(
    { _id: sessionId, status: { $in: ['queued', 'compiling', 'running', 'failed'] } },
    { $set: { status: 'compiling', error: null }, $inc: { __v: 1 } },
    { returnDocument: 'after' },
  ).select('code input site userId problemId __v').lean();
  if (!session) return;

  const generation = session.__v;
  const claim = { _id: sessionId, __v: generation };
  async function transition(state) {
    const update = await Session.updateOne(claim, state);
    if (!update.matchedCount) throw new Error(failure);
    await publish(sessionId, { status: state.status, error: state.error });
  }
  try {
    await publish(sessionId, { status: 'compiling' });
    await TraceChunk.deleteMany({ sessionId, generation: { $lt: generation } });
    const result = await sandbox({ code: session.code, input: session.input, site: session.site }, {}, async () => {
      await transition({ status: 'running' });
    });
    const final = outcome(result);
    if (session.site === 'leetcode' && final.status === 'done') final.output = result.output.trimEnd();
    await withAccountWrite(session.userId, async () => {
      const traceChunkCount = await storeTrace(sessionId, generation, result.trace ?? []);
      await labelWarning(session, result.trace);
      await transition({ ...final, traceChunkCount });
    });
  } catch {
    if (!await Session.exists(claim)) return;
    const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    await transition(retry
      ? { status: 'queued', error: null }
      : { status: 'failed', error: failure });
    await TraceChunk.deleteMany({ sessionId, generation });
    throw new Error(failure);
  }
}

// BullMQ can fail an exhausted stalled job before calling the processor.
export async function markExhausted(job, publish) {
  if (!job || await job.getState() !== 'failed') return;
  const state = { status: 'failed', error: failure };
  const update = await Session.updateOne({
    _id: job.data.sessionId, status: { $in: ['queued', 'compiling', 'running'] },
  }, state);
  if (update.matchedCount) await publish(job.data.sessionId, state);
}

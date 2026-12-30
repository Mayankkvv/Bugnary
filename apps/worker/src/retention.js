import { Session, TraceChunk } from '@bugnary/shared/models';

export function retentionDays(env) {
  const days = Number(env.TRACE_RETENTION_DAYS || 7);
  if (!Number.isInteger(days) || days < 1 || days > 36500) throw new Error('Invalid trace retention');
  return days;
}

// Only terminal traces, including legacy chunks that have no creation timestamp.
// Mark after removal so an interrupted batch can be safely repeated.
export async function cleanTraces(days, now = new Date()) {
  const before = new Date(now.getTime() - days * 86400000);
  const expired = await Session.find({
    createdAt: { $lt: before }, traceExpiredAt: null, status: { $in: ['done', 'runtime_error'] },
  }).select('_id').limit(100).lean();
  if (!expired.length) return 0;
  const ids = expired.map(session => session._id);
  await TraceChunk.deleteMany({ sessionId: { $in: ids } });
  await Session.updateMany({ _id: { $in: ids } }, { traceExpiredAt: now, traceChunkCount: 0 });
  return ids.length;
}

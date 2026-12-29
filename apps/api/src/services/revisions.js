import { Revision } from '@bugnary/shared/models';
import { judgedAttempts } from './analyticsService.js';

const milestones = [3, 7, 21].map(days => days * 86400000);

// Replay the recorded history so a corrected verdict or an older import
// produces the same schedule as receiving those submissions in order.
async function schedule(userId, now) {
  const active = new Map();
  for await (const { problemId, ok, submittedAt } of judgedAttempts(userId, { $lte: now })) {
    const key = String(problemId);
    const time = submittedAt.getTime();
    if (!ok) {
      active.set(key, { anchor: time, stage: 1, dueAt: new Date(time + milestones[0]) });
      continue;
    }
    const item = active.get(key);
    if (!item || submittedAt < item.dueAt) continue;
    if (item.stage === milestones.length) active.delete(key);
    else {
      item.stage++;
      item.dueAt = new Date(item.anchor + milestones[item.stage - 1]);
    }
  }
  return active;
}

export async function dueRevisions(userId, now = new Date()) {
  const active = await schedule(userId, now);
  const saved = await Revision.find({ userId }).lean();
  const changes = [];
  for (const item of saved) {
    const key = String(item.problemId);
    const current = active.get(key);
    if (!current) changes.push({ deleteOne: { filter: { userId, _id: item._id } } });
    else if (current.stage === item.stage && +current.dueAt === +item.dueAt) active.delete(key);
  }
  for (const [problemId, { stage, dueAt }] of active) {
    changes.push({ updateOne: {
      filter: { userId, problemId }, update: { $set: { stage, dueAt } }, upsert: true,
    } });
  }
  if (changes.length) await Revision.bulkWrite(changes);
  const due = await Revision.find({ userId, dueAt: { $lte: now } })
    .sort({ dueAt: 1, problemId: 1 })
    .populate('problemId', 'site externalId title url difficulty topics').lean();
  return due.map(({ problemId, stage, dueAt }) => ({ problem: problemId, stage, dueAt }));
}

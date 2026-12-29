import { sessionIdSchema } from '@bugnary/shared';
import { StressTest } from '@bugnary/shared/models';
import { runStress } from '../../../../sandbox/stress.js';

export async function failStress(job) {
  const id = sessionIdSchema.parse(job.data.stressTestId);
  await StressTest.updateOne({ _id: id, status: { $in: ['queued', 'running'] } },
    { status: 'failed', message: 'Stress-test worker failed' });
}

export async function processStress(job) {
  const id = sessionIdSchema.parse(job.data.stressTestId);
  const test = await StressTest.findOneAndUpdate({ _id: id, status: 'queued' },
    { status: 'running' }, { returnDocument: 'after' }).select('-_id code brute generator size').lean();
  // A stalled job must not get a second execution budget.
  if (!test) return failStress(job);
  try {
    const result = await runStress(test);
    await StressTest.updateOne({ _id: id, status: 'running' }, result);
  } catch {
    await failStress(job);
    throw new Error('Stress-test worker failed');
  }
}

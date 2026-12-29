import mongoose from 'mongoose';
import { createWorker } from '../../apps/worker/src/worker.js';

const name = process.argv[2];
if (!process.send || !/^bugnary_e2e_[0-9a-f]{32}$/.test(name)) throw new Error('Invalid test queue');
await mongoose.connect('mongodb://127.0.0.1:27017/' + name);
// Never contact Codeforces from browser tests. The app still queues, validates,
// stores and aggregates the returned submissions through the production worker.
async function fetchPage(url) {
  if (url.searchParams.get('handle') !== 'example_practice') {
    return Response.json({ status: 'FAILED', comment: 'handle: User not found' });
  }
  const result = [];
  const topics = ['dynamic programming', 'greedy', 'math', 'graphs', 'strings', 'implementation'];
  const today = Math.floor(Date.now() / 86400000) * 86400;
  for (let i = 0; i < 120; i++) {
    const problem = {
      contestId: 1000 + i, index: 'A', name: 'Practice problem ' + (i + 1),
      tags: [topics[i % topics.length]], rating: 800 + 100 * (i % 7),
    };
    const day = 4 + (i * 43 + Math.floor(i / 3) * 7) % 356;
    const time = today - day * 86400 + 36000;
    if (i % 4 !== 0) {
      result.push({ problem, verdict: 'WRONG_ANSWER', creationTimeSeconds: time });
      for (let j = 0; j < i % 5; j++) {
        result.push({ problem, verdict: 'WRONG_ANSWER', creationTimeSeconds: time + 60 * (j + 1) });
      }
    }
    if (i % 7 !== 1) result.push({ problem, verdict: 'OK', creationTimeSeconds: time + 600 + i * 20 });
  }
  result.sort((a, b) => b.creationTimeSeconds - a.creationTimeSeconds);
  return Response.json({ status: 'OK', result: result.map((row, i) => ({ ...row, id: 10000 - i })) });
}

const worker = await createWorker({ name, fetchPage });
await worker.waitUntilReady();
process.once('disconnect', async () => {
  await worker.close();
  await mongoose.disconnect();
});
process.send('ready');

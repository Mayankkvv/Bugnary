import mongoose from 'mongoose';
import { createWorker } from '../../apps/worker/src/worker.js';

const name = process.argv[2];
if (!process.send || !/^bugnary_e2e_[0-9a-f]{32}$/.test(name)) throw new Error('Invalid test queue');
await mongoose.connect('mongodb://127.0.0.1:27017/' + name);
const worker = await createWorker({ name });
await worker.waitUntilReady();
process.once('disconnect', async () => {
  await worker.close();
  await mongoose.disconnect();
});
process.send('ready');

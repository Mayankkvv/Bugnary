import mongoose from 'mongoose';
import { createApiServer } from './socket.js';
import { readConfig } from './config.js';
import { CodeforcesImport, Mistake, Revision } from '@bugnary/shared/models';
import { User } from './models/User.js';
import { createSessionQueue } from './queues/sessions.js';

// Do not print exception objects, URIs, request bodies or headers.
function fatal() {
  console.error('Bugnary API stopped unexpectedly');
  process.exit(1);
}
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
const { port, mongoUri, jwtSecret, web, queueLimit } = readConfig(process.env);

try {
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  await Promise.all([User.init(), CodeforcesImport.init(), Mistake.init(), Revision.init()]);
} catch {
  // Connection errors can include credentials from the URI.
  console.error('Bugnary could not initialize MongoDB');
  process.exit(1);
}

const producer = createSessionQueue(process.env.REDIS_URL || undefined, undefined, queueLimit);
const { server, ready, io } = createApiServer(jwtSecret, producer, () => web);
let stopping = false;
const upgrades = new Set();
server.on('upgrade', (_request, socket) => {
  upgrades.add(socket);
  socket.once('close', () => upgrades.delete(socket));
});
async function shutdown() {
  if (stopping) return;
  stopping = true;
  let stage = 'http';
  const deadline = setTimeout(() => {
    console.error('Shutdown deadline at ' + stage);
    fatal();
  }, 30000).unref();
  // Node's HTTP close does not own upgraded sockets. Give peers a chance
  // to complete their close handshake, then release only remaining upgrades.
  const drain = setTimeout(() => {
    if (upgrades.size) console.log('Closing outstanding upgrades');
    for (const socket of upgrades) socket.destroy();
  }, 2000).unref();
  await io.close();
  clearTimeout(drain);
  stage = 'redis';
  await producer.queue.close();
  producer.connection.disconnect();
  stage = 'mongo';
  await mongoose.disconnect();
  clearTimeout(deadline);
  console.log('Bugnary API stopped');
  process.exit(0);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
await ready;
if (!stopping) server.listen(port, () => {
  console.log(`Bugnary API listening on port ${port}`);
});

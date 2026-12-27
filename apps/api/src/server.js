import mongoose from 'mongoose';
import { createApiServer } from './socket.js';
import { readConfig } from './config.js';
import { User } from './models/User.js';
import { createSessionQueue } from './queues/sessions.js';

const { port, mongoUri, jwtSecret } = readConfig(process.env);

try {
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  await User.init();
} catch {
  // Connection errors can include credentials from the URI.
  console.error('Bugnary could not initialize MongoDB');
  process.exit(1);
}

const producer = createSessionQueue(process.env.REDIS_URL || undefined);
const { server, ready } = createApiServer(jwtSecret, producer);
await ready;
server.listen(port, () => {
  console.log(`Bugnary API listening on port ${port}`);
});

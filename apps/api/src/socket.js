import { allowed, localWeb } from './origins.js';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { sessionStatusSchema, statusChannel } from '@bugnary/shared';
import { Session } from '@bugnary/shared/models';
import { createApp } from './app.js';
import { authenticate } from './middleware/auth.js';

const room = id => 'owner:' + id;

export function createApiServer(secret, producer, web = localWeb) {
  function notify({ id, userId, status, error }) {
    io.to(room(userId)).emit('session:status', { sessionId: id, status, error });
  }

  const disconnect = id => io.in(room(id)).disconnectSockets(true);
  const server = createServer(createApp(secret, producer, notify, web, disconnect));
  const io = new Server(server, {
    cors: { origin: (origin, done) => done(null, allowed(origin, web)) },
    allowRequest: (req, done) => done(null, allowed(req.headers.origin, web)),
  });
  // Check subsequent polling requests and upgrades with a session ID too.
  io.engine.use((req, res, next) => {
    if (allowed(req.headers.origin, web)) return next();
    res.writeHead(403);
    res.end();
  });
  io.use(async (socket, next) => {
    try {
      const account = await authenticate(socket.handshake.auth?.token, secret);
      if (account) {
        socket.data.owner = account.user.id;
        socket.data.expires = account.expires;
        return next();
      }
    } catch {
      // Keep authentication and database diagnostics private.
    }
    next(new Error('Unauthorized'));
  });
  io.on('connection', socket => {
    socket.join(room(socket.data.owner));
    const timer = setTimeout(() => socket.disconnect(true), socket.data.expires - Date.now());
    socket.once('disconnect', () => clearTimeout(timer));
  });

  const subscriber = producer.connection.duplicate({ enableOfflineQueue: true });
  const unavailable = () => console.error('Session updates unavailable');
  subscriber.on('error', unavailable);
  // Serialize ownership lookups so two Redis messages cannot overtake each other.
  let pending = Promise.resolve();
  subscriber.on('message', (_, raw) => {
    pending = pending.then(async () => {
      const event = sessionStatusSchema.parse(JSON.parse(raw));
      const session = await Session.findById(event.sessionId).select('userId').lean();
      if (session) io.to(room(session.userId)).emit('session:status', event);
    }).catch(unavailable);
  });
  const ready = subscriber.subscribe(statusChannel(producer.queue.name)).catch(unavailable);
  server.once('close', () => subscriber.disconnect());
  return { server, io, ready };
}

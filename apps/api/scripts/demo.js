import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';

const base = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const signal = AbortSignal.timeout(90000);

async function request(path, token, body) {
  const response = await fetch(base + '/api/' + path, {
    signal,
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

async function demo() {
  const { token } = await request('auth/register', null, {
    name: 'Demo', email: randomUUID() + '@example.org', password: randomUUID(),
    inviteCode: process.env.INVITE_CODE || undefined,
  });
  console.log('Test user registered');
  const socket = io(base, { auth: { token }, autoConnect: false, reconnection: false });
  try {
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve).once('connect_error', reject).connect();
    });
    // The queued event can arrive before the POST response.
    const events = [];
    const finished = new Promise(resolve => {
      socket.on('session:status', event => {
        events.push(event);
        console.log(event.status);
        if (!['queued', 'compiling', 'running'].includes(event.status)) resolve();
      });
      signal.addEventListener('abort', resolve, { once: true });
    });
    const { id } = await request('sessions', token, {
      site: 'web', input: '2',
      code: '#include <iostream>\nint main(){int n; std::cin>>n; int sum=0; for(int i=0;i<n;i++) sum+=i;}',
    });
    await finished;
    const session = await request('sessions/' + id, token);
    if (events.some(event => event.sessionId !== id) || session.status !== 'done' ||
        events.map(event => event.status).join() !== 'queued,compiling,running,done') throw new Error();
    console.log('GET session:', session.status);
    const trace = await request('sessions/' + id + '/trace?chunk=0', token);
    console.log('Trace chunk', trace.index, '-', trace.events.length, 'events');
    console.log('Last event:', JSON.stringify(trace.events.at(-1)));
  } finally {
    socket.disconnect();
  }
}

demo().catch(() => {
  console.error('Demo failed. Check the API, worker, local services and sandbox image.');
  process.exitCode = 1;
});

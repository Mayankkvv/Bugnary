import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { io } from 'socket.io-client';

const secret = () => randomBytes(24).toString('hex');
const project = 'bugnary-smoke-' + secret().slice(0, 12);
const env = {
  ...process.env, COMPOSE_DISABLE_ENV_FILE: '1', PUBLIC_HOST: 'localhost',
  BIND_ADDRESS: '127.0.0.1', HTTPS_PORT: '18443', HTTP_PORT: '18080',
  VITE_API_URL: 'https://localhost:18443', MONGO_ROOT_PASSWORD: secret(), MONGO_APP_PASSWORD: secret(),
  REDIS_PASSWORD: secret(), JWT_SECRET: secret(), INVITE_CODE: secret(),
  AUTH_PER_MINUTE: '3', REQUESTS_PER_MINUTE: '300', QUEUE_LIMIT: '1',
  TRACE_RETENTION_DAYS: '7', SANDBOX_RUNTIME: 'runc',
};
const origin = 'https://localhost:' + env.HTTPS_PORT;
let phase = 'configuration', socket, ca;
const composeArgs = ['compose', '-p', project, '-f', 'compose.production.yml'];
function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    // Never dump resolved Compose settings, environment, or application logs.
    for (const line of result.stderr?.split('\n') ?? []) {
      if (/^(#\d+ .*error|failed to solve:|dependency failed|service .*unhealthy|.*Error response from daemon)/i.test(line)
          && !Object.values(env).some(v => v.length >= 16 && line.includes(v))) console.error(line.slice(0, 180));
    }
    throw new Error('Docker command failed');
  }
  return result.stdout.trim();
}
const compose = (...args) => docker([...composeArgs, ...args]);
function check(ok) { if (!ok) throw new Error('Check failed'); }
function call(path, status, body, token) {
  return new Promise((resolve, reject) => {
    const req = request(origin + path, { ca, family: 4, method: body ? 'POST' : 'GET',
      headers: { Origin: origin, ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token }) } }, res => {
      let text = '';
      res.on('data', part => { text += part; });
      res.on('end', () => {
        if (res.statusCode !== status) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(path.startsWith('/api/') ? JSON.parse(text) : text); } catch { reject(new Error('Invalid response')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy());
    req.end(body && JSON.stringify(body));
  });
}

try {
  const services = JSON.parse(compose('config', '--format', 'json')).services;
  for (const [name, service] of Object.entries(services)) {
    check(service.restart === 'unless-stopped' && service.healthcheck);
    check(Boolean(service.ports?.length) === (name === 'proxy'));
    check(Boolean(service.volumes?.some(v => v.target === '/var/run/docker.sock')) === (name === 'worker'));
  }
  check(services.proxy.ports.every(p => p.host_ip === '127.0.0.1'));
  check(!services.worker.environment.JWT_SECRET && !services.worker.environment.INVITE_CODE);
  console.log('PASS private services, worker-only socket, restart and health configuration');
  phase = 'build';
  compose('build');
  console.log('PASS production images');
  phase = 'startup';
  compose('up', '-d', '--wait', '--wait-timeout', '120');
  console.log('PASS all five services healthy');
  phase = 'HTTPS';
  ca = compose('exec', '-T', 'proxy', 'cat', '/data/caddy/pki/authorities/local/root.crt');
  const html = await call('/', 200);
  check(html.includes('id="root"'));
  const bundle = await call(html.match(/src="(\/assets\/[^"]+\.js)"/)[1], 200);
  check(bundle.includes(origin) && !bundle.includes(env.INVITE_CODE) && !bundle.includes(env.JWT_SECRET));
  check((await call('/api/health', 200)).status === 'ok');
  console.log('PASS web and API on verified loopback TLS');
  phase = 'registration';
  const password = secret();
  const profile = { email: project + '@example.org', name: 'Local test', password };
  await call('/api/auth/register', 403, profile);
  await call('/api/auth/register', 403, { ...profile, inviteCode: secret() });
  const { token } = await call('/api/auth/register', 201, { ...profile, inviteCode: env.INVITE_CODE });
  check(token);
  await call('/api/auth/login', 429, profile);
  console.log('PASS invite checks and authentication throttling');
  phase = 'socket';
  socket = io(origin, { ca, family: 4, auth: { token }, transports: ['websocket'],
    extraHeaders: { Origin: origin }, reconnection: false });
  const statuses = [];
  socket.on('session:status', event => statuses.push(event));
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  phase = 'capacity';
  compose('stop', 'worker');
  const code = 'int main(){int n = 41; int result = n+1;} // ' + secret();
  const job = { site: 'web', language: 'C++17', code, input: '' };
  const { id } = await call('/api/sessions', 201, job, token);
  check((await call('/api/sessions', 503, job, token)).error.includes('full'));
  console.log('PASS queue cap with worker stopped');
  phase = 'worker';
  compose('up', '-d', '--wait', 'worker');
  let status;
  for (let i = 0; i < 50; i++) {
    status = (await call('/api/sessions/' + id, 200, null, token)).status;
    if (!['queued', 'compiling', 'running'].includes(status)) break;
    await sleep(500);
  }
  check(status === 'done');
  check(statuses.some(e => e.sessionId === id && e.status === 'done'));
  check((await call('/api/sessions/' + id + '/trace?chunk=0', 200, null, token))
    .events.some(e => e.target === 'result' && e.value === 42));
  console.log('PASS WebSocket status, worker sandbox and stored trace');
  phase = 'shutdown';
  if (process.argv.includes('--client-close')) socket.close();
  compose('stop', 'api', 'worker');
  for (const name of ['api', 'worker']) {
    const id = compose('ps', '-aq', name);
    check(docker(['inspect', '--format={{.State.ExitCode}}', id]) === '0');
  }
  const logs = compose('logs', '--no-color', 'api', 'worker', 'proxy');
  check(/Bugnary API stopped\s*$/m.test(logs) && /Bugnary worker stopped\s*$/m.test(logs));
  if (logs.includes('Closing outstanding upgrades')) console.log('Released outstanding upgraded connection');
  for (const privateText of [password, token, code.slice(-30), env.JWT_SECRET, env.INVITE_CODE,
    env.MONGO_APP_PASSWORD, env.REDIS_PASSWORD]) check(!logs.includes(privateText));
  console.log('PASS graceful stops and no test secrets or code markers in logs');
} catch (err) {
  console.error('FAIL', phase, /^HTTP \d+$/.test(err.message) ? err.message : err.code || '');
  for (const message of ['Shutdown deadline at http', 'Shutdown deadline at redis', 'Shutdown deadline at mongo',
    'Closing outstanding upgrades', 'Worker readiness check failed', 'Bugnary API stopped unexpectedly',
    'Cannot start Bugnary worker', 'Session queue unavailable', 'Bugnary could not initialize MongoDB']) {
    if (compose('logs', '--no-color', 'api', 'worker').includes(message)) console.error(message);
  }
  process.exitCode = 1;
} finally {
  socket?.close();
  // Only this invocation's random project and its disposable volumes.
  compose('down', '--volumes');
  for (const target of ['proxy', 'api', 'worker']) {
    const tag = project + '-' + target;
    if (spawnSync('docker', ['image', 'inspect', tag], { env }).status === 0)
      docker(['image', 'rm', tag]);
  }
}

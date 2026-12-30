import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export const defaults = Object.freeze({
  compileMs: 15_000, runMs: 5_000, outputBytes: 1_000_000, traceEvents: 20_000,
});

function limitsFor(overrides) {
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(defaults, key) || !Number.isSafeInteger(value) ||
        value < 1 || value > defaults[key]) {
      throw new RangeError('Unknown or unsafe sandbox limit: ' + key);
    }
  }
  return { ...defaults, ...overrides };
}

const image = 'bugnary-sandbox:step12';
const flags = [
  '--pull=never', '--network=none', '--read-only', '--ipc=none',
  '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=32m,mode=1777',
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534',
  '--cpus=1', '--memory=256m', '--memory-swap=256m', '--pids-limit=64',
  '--ulimit=core=0:0', '--log-driver=none', '--init',
];

export class LimitReached extends Error {}

// Only fixed commands and trusted options go in argv. Source and input are bytes
// on stdin. Count stdout and stderr together before retaining each chunk.
function docker(args, { stdin = '', ms = 10000, bytes = 256 * 1024, until = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    const remaining = Math.floor(until - performance.now());
    if (remaining <= 0) return reject(new LimitReached('total_timeout'));
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(MONGO|REDIS|JWT)/i.test(key)) delete env[key];
    }
    const child = spawn('docker', args, { env, shell: false, windowsHide: true });
    const out = [], err = [];
    let finished = false;
    function stop(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      reject(error);
    }
    const timer = setTimeout(() => stop(new LimitReached(remaining <= ms ? 'total_timeout' : 'timeout')),
      Math.min(remaining, ms));
    for (const [stream, dest] of [[child.stdout, out], [child.stderr, err]]) {
      stream.on('data', chunk => {
        if (finished) return;
        bytes -= chunk.length;
        if (bytes < 0) return stop(new LimitReached('output_limit'));
        dest.push(chunk);
      });
    }
    child.on('error', stop);
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE' && error.code !== 'EOF') stop(error);
    });
    child.on('close', code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(out), err: Buffer.concat(err) });
    });
    child.stdin.end(stdin);
  });
}

async function control(args, until) {
  const result = await docker(args, { until });
  if (result.code !== 0) throw new Error('Docker ' + args[0] + ' failed: ' + result.err.toString().slice(0, 300));
  return result.out.toString().trim();
}

async function verify(name, inspect) {
  const variables = JSON.parse(await inspect(['inspect', '--format={{json .Config.Env}}', name]));
  if (variables.some(entry => /^(MONGO|REDIS|JWT)/i.test(entry))) {
    throw new Error('Unexpected sandbox environment');
  }
  const info = JSON.parse(await inspect(['inspect', '--format={{json .HostConfig}}', name]));
  if (info.NetworkMode !== 'none' || !info.ReadonlyRootfs || info.Binds?.length ||
      info.Mounts?.length || info.Privileged || info.Devices?.length ||
      info.Memory !== 268435456 || info.MemorySwap !== info.Memory ||
      info.PidsLimit !== 64 || info.NanoCpus !== 1e9 || info.IpcMode !== 'none') {
    throw new Error('Unsafe Docker configuration');
  }
  const data = await inspect(['exec', name, 'cat',
    '/sys/fs/cgroup/cpu.max', '/sys/fs/cgroup/memory.max',
    '/sys/fs/cgroup/memory.swap.max', '/sys/fs/cgroup/pids.max',
    '/proc/self/status', '/proc/self/mountinfo', '/proc/net/dev']);
  const lines = data.split('\n');
  const tmp = lines.find(line => line.includes(' /tmp rw,'));
  const interfaces = lines.filter(line => /^\s*[\w.-]+:\s*\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+/.test(line));
  if (lines.slice(0, 4).join(',') !== '100000 100000,268435456,0,64' ||
      !/^Uid:\s+65534\s+65534\s+65534\s+65534$/m.test(data) ||
      !/^NoNewPrivs:\s+1$/m.test(data) || !/^Seccomp:\s+2$/m.test(data) ||
      ['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].some(cap => !new RegExp('^Cap' + cap + ':\\s+0+$', 'm').test(data)) ||
      !lines.some(line => line.includes(' / / ro,')) ||
      !tmp?.includes(' - tmpfs ') || !tmp.includes('size=32768k') ||
      !tmp.includes('nosuid') || !tmp.includes('nodev') || tmp.includes('noexec') ||
      !interfaces.some(line => line.trimStart().startsWith('lo:')) ||
      interfaces.some(line => !line.trimStart().startsWith('lo:'))) {
    throw new Error('Effective kernel limits do not match sandbox policy');
  }
}

// This internal primitive also runs the fixed containment probes. No submitted
// bytes are sent until both Docker settings and the kernel controls pass.
export async function withSandbox(overrides, task, until = Infinity) {
  const limits = limitsFor(overrides);
  const name = 'bugnary-job-' + randomUUID();
  let phase = 'setup';
  try {
    const setup = args => control(args, until);
    const runtime = process.env.SANDBOX_RUNTIME || 'runc';
    if (!['runc', 'runsc'].includes(runtime)) throw new Error('Invalid sandbox runtime');
    await setup(['run', '-d', '--rm', '--name', name, '--runtime=' + runtime, ...flags,
      '--env=BUGNARY_TRACE_LIMIT=' + limits.traceEvents, image]);
    await verify(name, setup);
    const deadline = performance.now() + limits.compileMs;
    const exec = (args, options) => docker(['exec', '-i', name, ...args], { ...options, until });
    const compile = (args, stdin, bytes = limits.outputBytes) => {
      phase = 'compile';
      const ms = Math.floor(deadline - performance.now());
      if (ms <= 0) throw new LimitReached('timeout');
      return exec(args, { stdin, ms, bytes });
    };
    const run = (args, stdin) => {
      phase = 'run';
      return exec(args, { stdin, ms: limits.runMs, bytes: limits.outputBytes });
    };
    const read = async (file, bytes) => {
      phase = 'collect';
      const result = await exec(['dd', 'if=' + file, 'iflag=nofollow,nonblock', 'status=none'],
        { ms: 5000, bytes });
      if (result.code !== 0) throw new Error('Sandbox result unavailable');
      return result.out.toString();
    };
    return await task({ compile, run, read, limits, name });
  } catch (error) {
    // A stress job owns a shared deadline and attributes limits across nested sandboxes.
    if (until !== Infinity) throw error;
    if (!(error instanceof LimitReached) || !['compile', 'run'].includes(phase)) throw error;
    return { status: error.message, phase };
  } finally {
    // A killed Docker CLI does not stop the workload. Remove its whole cgroup
    // on every exit path and fail closed if removal cannot be verified.
    const removed = await docker(['rm', '--force', name]);
    if (removed.code !== 0 && !removed.err.toString().includes('No such container'))
      throw new Error('Failed to remove ' + name);
    if (await control(['ps', '-aq', '--filter', 'name=' + name]))
      throw new Error('Sandbox still exists: ' + name);
  }
}

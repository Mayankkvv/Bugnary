import { isUtf8 } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import { MAX_ERROR_LENGTH, stressTestSchema } from '@bugnary/shared';
import { LimitReached, withSandbox } from './container.js';

export const stressLimits = Object.freeze({
  seeds: 20, totalMs: 40000, runMs: 2000, outputBytes: 65536,
});

class ProgramError extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

function checkCompile(result) {
  if (result.code === 0) return;
  const diagnostic = result.err.toString().split(/\r?\n/).find(line => /^unsupported:|\berror:/.test(line));
  throw new ProgramError('compile_error', diagnostic || 'Compilation failed');
}

async function prepare({ compile }, program, source) {
  const upload = await compile(['dd', 'of=/tmp/source.cpp', 'status=none'], source);
  if (upload.code !== 0) throw new Error('Cannot stage source');
  const flag = program === 'generator' ? '--generator' : '--stress';
  const plain = await compile(['/opt/bugnary/rewrite', '/tmp/source.cpp', flag], '', 4 * 1024 * 1024);
  checkCompile(plain);
  const built = await compile([
    'clang++', '-std=c++17', '-I/opt/bugnary', '-x', 'c++', '-', '-x', 'none',
    '/opt/bugnary/libtrace-runtime.a', '-lLLVM-18', '-o', '/tmp/program',
  ], plain.out);
  checkCompile(built);
}

// Trusted tests can lower the caps. No limits are accepted in an API body.
export async function runStress(submission, overrides = {}) {
  const { code, brute, generator, size } = stressTestSchema.parse(submission);
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(stressLimits, key) || !Number.isSafeInteger(value) ||
        value < 1 || value > stressLimits[key]) throw new RangeError('Invalid stress limit');
  }
  const { seeds, totalMs, runMs, outputBytes } = { ...stressLimits, ...overrides };
  const until = performance.now() + totalMs;
  let program, seed, tested = 0;
  const runners = {};
  // Each role owns a distinct container for the job. Unwinding the callbacks
  // removes all three, including after early returns and timeouts.
  async function prepared(role, source, next) {
    program = role;
    return withSandbox({ runMs, outputBytes }, async box => {
      await prepare(box, role, source);
      runners[role] = box.run;
      return next();
    }, until);
  }
  async function execute(role, input) {
    program = role;
    const result = await runners[role](['/tmp/program'], input);
    if (result.code !== 0) {
      const detail = result.err.toString().match(/^input error: [^\r\n]+/m)?.[0];
      throw new ProgramError('runtime_error', detail || 'Program exited with code ' + result.code);
    }
    if (!isUtf8(result.out)) throw new ProgramError('invalid_output', 'Expected UTF-8 text');
    return result.out.toString();
  }
  async function compare() {
    for (seed = 1; seed <= seeds; seed++) {
      const input = await execute('generator', seed + ' ' + size + '\n');
      const bruteOutput = await execute('brute', input);
      const solutionOutput = await execute('solution', input);
      tested++;
      if (bruteOutput.trimEnd() !== solutionOutput.trimEnd())
        return { status: 'mismatch', tested, seed, input, bruteOutput, solutionOutput };
    }
    return { status: 'no_mismatch', tested, message: 'No mismatch found in ' + tested + ' tested seeds.' };
  }
  try {
    return await prepared('generator', generator, () =>
      prepared('brute', brute, () => prepared('solution', code, compare)));
  } catch (err) {
    if (err instanceof LimitReached) {
      return { status: 'error', tested, seed, program, reason: err.message,
        message: err.message === 'total_timeout' ? 'Total stress-test time exceeded'
          : err.message === 'output_limit' ? 'Output limit exceeded' : 'Time limit exceeded' };
    }
    if (!(err instanceof ProgramError)) throw err;
    return { status: 'error', tested, seed, program, reason: err.reason,
      message: err.message.slice(0, MAX_ERROR_LENGTH) };
  }
}

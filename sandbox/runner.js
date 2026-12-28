import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { withSandbox } from './container.js';

const compiler = [
  'clang++', '-std=c++17', '-I/opt/bugnary', '-x', 'c++', '-', '-x', 'none',
  '/opt/bugnary/libtrace-runtime.a', '-lLLVM-18', '-o', '/tmp/program',
];

export async function runJob({ code, input = '', site }, limits = {}, onRunning = async () => {}) {
  if (typeof code !== 'string' || typeof input !== 'string' ||
      Buffer.byteLength(code) > 65536 || Buffer.byteLength(input) > 262144)
    throw new RangeError('Invalid source or input size');

  return withSandbox(limits, async ({ compile, run, read, limits }) => {
    const upload = await compile(['dd', 'of=/tmp/source.cpp', 'status=none'], code);
    if (upload.code !== 0) throw new Error('Could not stage source');
    const rewrite = await compile(['/opt/bugnary/rewrite', '/tmp/source.cpp', ...(site === 'leetcode' ? ['--leetcode'] : [])], '', 4 * 1024 * 1024);
    if (rewrite.err.length > limits.outputBytes) return { status: 'output_limit', phase: 'compile' };
    if (rewrite.code !== 0) {
      const error = rewrite.err.toString();
      return { status: /^unsupported:/m.test(error) ? 'unsupported' : 'compile_error', error };
    }
    const built = await compile(compiler, rewrite.out);
    if (built.code !== 0) return { status: 'compile_error', error: built.err.toString() };

    await onRunning();
    const result = await run(['/tmp/program'], input);
    if (result.code === 137) {
      const events = await read('/sys/fs/cgroup/memory.events', 4096);
      return { status: 'runtime_error', exitCode: 137, oomKilled: /^oom_kill [1-9]\d*/m.test(events) };
    }
    if (result.code !== 0 && result.code !== 3)
      return { status: 'runtime_error', exitCode: result.code, error: result.err.toString() };

    const text = await read('/tmp/trace.jsonl', 16 * 1024 * 1024);
    const lines = text.trimEnd().split('\n').filter(Boolean);
    if (lines.length > limits.traceEvents) throw new Error('Trace limit exceeded');
    const trace = lines.map(line => JSON.parse(line));
    return {
      status: result.code === 0 ? 'done' : 'runtime_error',
      exitCode: result.code, output: result.out.toString(), trace,
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, inputFile] = process.argv;
  if (!source) throw new Error('Usage: node sandbox/runner.js source.cpp [input.txt]');
  const result = await runJob({
    code: await readFile(source, 'utf8'),
    input: inputFile ? await readFile(inputFile, 'utf8') : '',
  });
  console.log(JSON.stringify(result));
  if (result.status !== 'done') process.exitCode = 1;
}

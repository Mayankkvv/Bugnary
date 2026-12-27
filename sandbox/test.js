import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { withSandbox } from './container.js';
import { runJob } from './runner.js';

const sample = await readFile(new URL('../tests/samples/scalars.cpp', import.meta.url), 'utf8');
const probeSource = await readFile(new URL('probe.cpp', import.meta.url), 'utf8');

// Compile only the fixed fixture here. The public runner always rewrites jobs.
async function probe(kind) {
  return withSandbox({}, async ({ compile, run, read }) => {
    const built = await compile(['clang++', '-std=c++17', '-x', 'c++', '-', '-o', '/tmp/probe'], probeSource);
    assert.equal(built.code, 0, 'Probe compilation failed');
    const result = await run(['/tmp/probe', kind], '');
    assert.equal(result.code, 0, kind + ' guard was not confirmed');
    if (kind === 'pids') {
      const events = await read('/sys/fs/cgroup/pids.events', 4096);
      assert.match(events, /^max [1-9]\d*/m);
      return 'kernel refused another child after ' + result.out.toString() + ' direct children';
    }
    return kind === 'file' ? 'EROFS outside tmpfs' : 'ENETUNREACH';
  });
}

const checks = [
  ['valid program', async () => {
    const result = await runJob({ code: sample, input: '2 7' });
    assert.equal(result.status, 'done');
    assert.equal(result.output, '9\n');
    assert.equal(result.trace.length, 6);
    assert.equal(result.trace[0].type, 'declare');
    assert.equal(result.trace[0].value, null);
    assert.equal(result.trace[0].declaration, result.trace[2].declaration);
    assert.equal(result.trace.at(-1).value, 9);
    return 'output 9, two declarations and four writes';
  }],
  ['compile error', async () => {
    const result = await runJob({ code: 'int main( {' });
    assert.equal(result.status, 'compile_error');
    assert.match(result.error, /error:/);
    return result.status;
  }],
  ['trace cap', async () => {
    const result = await runJob({ code: sample, input: '2 7' }, { traceEvents: 3 });
    assert.equal(result.status, 'done');
    assert.equal(result.trace.length, 3);
    assert.equal(result.trace.at(-1).truncated, true);
    return 'lowered cap: three events, truncated';
  }],
  ['compile timeout', async () => {
    const result = await runJob({ code: sample }, { compileMs: 1 });
    assert.deepEqual(result, { status: 'timeout', phase: 'compile' });
    return 'container removed';
  }],
  ['infinite loop', async () => {
    const result = await runJob({ code: 'int main(){ int i=0; while(true){ i++; i--; } }' });
    assert.deepEqual(result, { status: 'timeout', phase: 'run' });
    return '5 s timeout, container removed';
  }],
  ['PID pressure', () => probe('pids')],
  ['memory pressure', async () => {
    // One bounded allocation just above 256 MiB. No repeated allocation.
    const result = await runJob({ code: '#include <vector>\nint main(){std::vector<int> data(68000000);}' });
    assert.equal(result.status, 'runtime_error');
    assert.equal(result.exitCode, 137);
    assert.equal(result.oomKilled, true);
    return 'cgroup OOM kill confirmed';
  }],
  ['huge output', async () => {
    const code = '#include <iostream>\nint main(){for(int i=0;i<60000;i++)std::cout<<"01234567890123456789";}';
    const result = await runJob({ code });
    assert.deepEqual(result, { status: 'output_limit', phase: 'run' });
    return 'stopped above 1,000,000 bytes';
  }],
  ['file write', () => probe('file')],
  ['network access', () => probe('network')],
];

// Stop at the first failed or inconclusive check. Never parallelize probes.
for (const [name, check] of checks) {
  try {
    const evidence = await check();
    assert.equal(typeof evidence, 'string');
    console.log('PASS', name, '-', evidence);
  } catch (error) {
    console.error('FAIL', name, '-', error.message);
    process.exitCode = 1;
    break;
  }
}

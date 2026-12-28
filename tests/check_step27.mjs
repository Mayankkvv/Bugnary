import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runJob } from '../sandbox/runner.js';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { variableState } from '../apps/web/src/variableState.js';

async function sample(path, output) {
  const code = await readFile(new URL(path + '.cpp', import.meta.url), 'utf8');
  const job = await runJob({ code });
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.output, output + '\n');
  const trace = job.trace;
  const get = n => trace[n - 1];
  const slice = async step => {
    const result = await backwardSlice(get, step);
    assert.deepEqual(result.missing, []);
    assert.equal(result.truncated, false);
    return result.steps;
  };
  return { trace, get, slice };
}

test('range references update the caller, copies expire and continue runs the stride', async () => {
  const { trace, get } = await sample('samples/range', '6');
  const writes = trace.filter(e => e.ownerFrame === 1 && e.type === 'write');
  assert.deepEqual(writes.map(e => e.value), [2, 4, 6, 8]);
  for (const e of writes) {
    assert.equal(get(e.controlledBy).target, 'range a');
    assert.equal(get(e.reads[0].fromStep).target, e.target);
  }
  assert.equal(trace.filter(e => e.type === 'scope_exit' && e.target === 'copy').length, 4);
  assert.equal(trace.find(e => e.target === 'range empty').value, false);
  for (const name of ['i', 'j']) {
    const updates = trace.filter(e => e.target === name && e.type === 'write').slice(1);
    assert.deepEqual(updates.map(e => e.value), name === 'i' ? [2, 4] : [2, 1, 0, -1]);
    assert.ok(updates.every(e => get(e.controlledBy).value === true));
  }
});

test('wide JSON strings survive vector reads, calls, returns, swaps and replay', async () => {
  const { trace } = await sample('samples/wide', '9007199254740995 -9007199254740991 9007199254740995');
  assert.equal(trace.find(e => e.type === 'call').args[1].value, '2');
  assert.equal(trace.find(e => e.type === 'return').value, '9007199254740995');
  assert.equal(trace.find(e => e.target === 'seed').value, '9007199254740993');
  const { variables } = variableState(trace, trace.length - 1);
  assert.deepEqual([...variables.find(v => v.name === 'a').values.values()],
    ['-9007199254740991', '9007199254740995', '9007199254740995']);
  assert.equal(trace.at(-1).value, '9007199254740995');
});

test('swap indices and selected min, max and abs arguments each execute once', async () => {
  const { trace, get } = await sample('samples/once', '8 3 6');
  assert.equal(trace.filter(e => e.type === 'call').length, 6);
  const choices = trace.filter(e => e.type === 'choice');
  assert.deepEqual(choices.map(e => get(e.controlledBy).value), [true, false]);
  for (const choice of choices) {
    const calls = trace.filter(e => e.type === 'call' && e.controlledBy === choice.controlledBy);
    assert.equal(calls.length, choice.value === 3 ? 2 : 1);
  }
  const swapped = trace.filter(e => e.type === 'write' && e.line === 17);
  assert.deepEqual(swapped.map(e => get(e.reads[0].fromStep).target), ['y', 'x']);
});

test('range copy bug leaves the original value as the only source', async () => {
  const { slice, get } = await sample('bugs/range_copy', '3');
  assert.equal(get(4).value, 5);
  assert.deepEqual(await slice(8), [1, 8]);
});

test('wrong stride and off-by-one wide seed survive slicing', async () => {
  const stride = await sample('bugs/stride', '4');
  assert.ok((await stride.slice(8)).includes(2));
  const wide = await sample('bugs/wide_seed', '9007199254740995');
  assert.deepEqual(await wide.slice(2), [1, 2]);
  assert.equal(wide.get(1).value, '9007199254740993');
});

test('wrong swap uses the index and both pre-swap sources', async () => {
  const { slice, get } = await sample('bugs/wrong_swap', '4');
  assert.deepEqual(await slice(8), [2, 4, 5, 8]);
  assert.deepEqual(get(6).reads.map(r => r.fromStep), [4, 1]);
});

test('wrong minimum includes the condition and excludes the unchosen value', async () => {
  const { slice, get } = await sample('bugs/wrong_choice', '7');
  assert.deepEqual(await slice(6), [1, 2, 4, 5, 6]);
  assert.equal(get(5).controlledBy, 4);
  assert.equal(get(6).reads[0].fromStep, 5);
  assert.equal(get(1).value, '-9007199254740993');
});

for (const [name, body] of [
  ['addition', 'long long x = LLONG_MAX; x += 1;'],
  ['division', 'long long x = LLONG_MIN; long long y = x / -1;'],
  ['absolute value', 'long long x = LLONG_MIN; long long y = std::abs(x);'],
  ['multiplication', 'std::vector<long long> a{5000000000LL}; a[0] *= 5000000000LL;'],
]) {
  test('stop before signed long long overflow in ' + name, async () => {
    const code = '#include <climits>\n#include <cstdlib>\n#include <vector>\nint main() {\n' + body + '\n}';
    const job = await runJob({ code });
    assert.equal(job.status, 'runtime_error', job.error);
    const last = job.trace.at(-1);
    assert.deepEqual([last.type, last.value, last.line], ['warning', 'signed_overflow', 5]);
  });
}

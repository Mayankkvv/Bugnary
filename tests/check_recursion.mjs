import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { variableState } from '../apps/web/src/variableState.js';
import { runJob } from '../sandbox/runner.js';

test('factorial slice reaches the incorrect base case across exited frames', async () => {
  const code = await readFile(new URL('bugs/base_case.cpp', import.meta.url), 'utf8');
  const { status, trace, output, error } = await runJob({ code });
  assert.equal(status, 'done', error);
  assert.equal(output, '0\n');
  const get = n => trace[n - 1];
  const answer = trace.at(-1);
  assert.equal(answer.target, 'answer');
  const slice = await backwardSlice(get, answer.step);
  assert.deepEqual(slice.missing, []);
  assert.equal(slice.truncated, false);
  assert.deepEqual(slice.steps, [1, 3, 4, 6, 7, 9, 10, 11, 13, 15, 17]);
  assert.equal(get(11).type, 'return');
  assert.equal(get(11).line, 3);
  assert.equal(get(11).value, 0);
  assert.ok(slice.edges.some(e => e.from === 10 && e.to === 11 && e.kind === 'condition'));
  const live = step => variableState(trace, step - 1).variables
    .filter(v => v.name === 'n').map(v => [v.frame, v.values.get(undefined)]);
  assert.deepEqual(live(17), [[1, 2]]);
  assert.deepEqual(live(11), [[1, 2], [2, 2], [3, 1], [4, 0]]);
  assert.deepEqual(live(12), [[1, 2], [2, 2], [3, 1]]);
  console.log('step line frame parent type target value reads control');
  for (const e of trace) {
    console.log(e.step, e.line, e.frame, e.parentFrame ?? '-', e.type, e.target,
      e.value ?? '-', e.reads.map(r => r.fromStep).join(',') || '-', e.controlledBy ?? '-');
  }
  console.log('Slice:', slice.steps.join(', '));
});

test('a skipped bool argument has no calls or dependencies', async () => {
  const code = `bool bad(int n) { return 1 / n > 0; }
bool check(bool ok, int x) { return ok && bad(x); }
int main() { int x = 0; bool result = check(false, x); }`;
  const { status, trace, error } = await runJob({ code });
  assert.equal(status, 'done', error);
  assert.deepEqual(trace.filter(e => e.type === 'call').map(e => e.target), ['check']);
  assert.deepEqual(trace.find(e => e.type === 'return').reads.map(r => r.ref), ['ok']);
  assert.equal(trace.at(-1).value, false);
});

// Run with node --test tests/check_knapsack.mjs after rebuilding the sandbox.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { runJob } from '../sandbox/runner.js';

test('the last knapsack cell depends on the item actually credited', async () => {
  const input = await readFile(new URL('samples/knapsack.in', import.meta.url), 'utf8');
  for (const [folder, expected, item] of [['samples', 7, 2], ['bugs', 6, 1]]) {
    const code = await readFile(new URL(folder + '/knapsack.cpp', import.meta.url), 'utf8');
    const { status, trace, output } = await runJob({ code, input });
    assert.equal(status, 'done');
    assert.equal(output, expected + '\n');
    const cell = trace.findLast(e => e.type === 'write' && e.target === 'dp[2][5]');
    assert.equal(cell.value, expected);
    const get = step => trace[step - 1];
    const slice = await backwardSlice(get, cell.step);
    assert.equal(slice.truncated, false);
    assert.deepEqual(slice.missing, []);
    const causes = slice.steps.map(get);
    const direct = slice.edges.filter(e => e.to === cell.step);
    const inputs = direct.filter(e => e.kind === 'data').map(e => get(e.from));
    const credit = inputs.find(e => e.target === 'value[' + item + ']');
    assert.equal(credit.line, 11);
    assert.equal(credit.value, item === 1 ? 3 : 4);
    assert.ok(code.split('\n')[cell.line - 1].includes(item === 1 ? 'value[1]' : 'value[i]'));
    assert.ok(inputs.some(e => e.target === 'dp[1][2]' && e.value === 3));
    assert.ok(inputs.some(e => e.target === 'dp[1][5]' && e.value === 3));
    assert.ok(direct.some(e => e.kind === 'condition' && get(e.from).line === 17));
    assert.ok(causes.some(e => e.target === 'weight[2]' && e.value === 3));
    if (item === 1) assert.ok(!causes.some(e => e.target === 'value[2]'));
    console.log(folder, slice.steps.length, 'steps in slice; direct causes');
    for (const e of direct) {
      const cause = get(e.from);
      console.log(cause.step, 'line', cause.line, cause.target, '=', cause.value, e.kind, '->', cell.step);
    }
  }
});

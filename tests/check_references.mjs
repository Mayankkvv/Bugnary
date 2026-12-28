import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { variableState } from '../apps/web/src/variableState.js';
import { runJob } from '../sandbox/runner.js';

async function run(path, expected) {
  const code = await readFile(new URL(path, import.meta.url), 'utf8');
  const { status, output, trace, error } = await runJob({ code });
  assert.equal(status, 'done', error);
  assert.equal(output, expected);
  const state = step => {
    const { variables, incomplete } = variableState(trace, step - 1);
    assert.equal(incomplete, false);
    return variables;
  };
  const get = n => trace[n - 1];
  const slice = async step => {
    const result = await backwardSlice(get, step);
    assert.deepEqual(result.missing, []);
    assert.equal(result.truncated, false);
    return result.steps.map(get);
  };
  return { trace, get, state, slice };
}

test('size slice reaches the extra pop in the helper and restores both cells on rewind', async () => {
  const { get, state, slice } = await run('bugs/vector_pop.cpp', '0\n');
  assert.deepEqual((await slice(10)).map(e => e.step), [1, 2, 3, 5, 6, 10]);
  assert.deepEqual([get(6).operation, get(6).line, get(6).ownerFrame], ['pop_back', 7, 1]);
  assert.equal(get(10).reads[0].fromStep, 6);
  const path = step => state(step).find(v => v.name === 'path');
  assert.equal(path(10).size, 0);
  assert.equal(path(10).lastWrites.size, 0);
  assert.deepEqual([...path(5).values.values()], [4]);
  assert.deepEqual([...path(3).values.values()], [4, 9]);
  assert.equal(path(1).size, 0);
});

test('self-push, one argument evaluation, const back and recursive backtracking', async () => {
  const { trace, state, slice, get } = await run('samples/vector_methods.cpp', '0 7 8 4:1 3:2 2 8\n10 11\n');
  assert.equal(trace.filter(e => e.type === 'call' && e.target === 'next').length, 1);
  const changes = trace.filter(e => e.operation);
  assert.deepEqual(changes.map(e => e.newSize), [1, 2, 3, 4, 3, 2, 3]);
  assert.equal(get(changes[6].reads[0].fromStep).value, 10);
  assert.ok((await slice(changes[1].step)).includes(changes[0]));
  const values = step => [...state(step).find(v => v.name === 'v').values.values()];
  assert.deepEqual(values(changes[5].step), [7, 8]);
  assert.deepEqual(values(changes[3].step), [7, 8, 2, 1]);
  assert.deepEqual(values(changes[1].step), [7, 7]);
});

test('size arithmetic cannot wrap a large subscript to index zero', async () => {
  const code = `#include <vector>
int main() { std::vector<int> a{1}; int x = a[a.size() * 4294967296]; }`;
  const { status, trace } = await runJob({ code });
  assert.equal(status, 'runtime_error');
  assert.equal(trace.at(-1).value, 'out_of_bounds');
});

test('forwarded matrix row cannot be resized through an alias', async () => {
  const code = `#include <vector>
using namespace std;
void grow(vector<int>& v) { v.push_back(1); }
void forwardRow(vector<int>& row) { grow(row); }
int main() { vector<vector<int>> m{{1}}; forwardRow(m[0]); }`;
  const { status, error } = await runJob({ code });
  assert.equal(status, 'unsupported');
  assert.match(error, /matrix row resize at line 3/);
});

test('two aliases share one caller cell, including across a later mutation in the same expression', async () => {
  const { get, state, slice } = await run('samples/vector_alias.cpp', '7 13\n');
  const data = step => state(step).find(v => v.name === 'data');
  assert.deepEqual(state(8).map(v => v.name), ['data', 'seed']);
  assert.equal(data(8).reads.has(0), true);
  assert.equal(data(8).writes.has(0), true);
  assert.equal(data(10).values.get(0), 6);
  assert.equal(data(17).values.get(0), 7);
  assert.equal(data(10).lastWrites.get(0), 8);
  assert.equal(data(4).values.get(0), 1);
  assert.equal(get(14).declaration, get(1).declaration);
  assert.deepEqual(get(18).reads.map(r => r.fromStep), [8, 16]);
  assert.deepEqual((await slice(18)).map(e => e.step), [2, 5, 8, 14, 16, 18]);
});

test('a matrix row keeps both coordinates and its selector until the owning frame exits', async () => {
  const { get, state, slice } = await run('samples/matrix_alias.cpp', 'row 7\n');
  const board = step => state(step).find(v => v.name === 'board');
  assert.equal(board(28), undefined);
  assert.equal(board(25).values.get('[0][0]'), 7);
  assert.equal(board(25).lastWrites.get('[1][0]'), 15);
  assert.equal(board(19).reads.has('[1][0]'), true);
  assert.equal(board(15).writes.has('[1][0]'), true);
  assert.equal(board(14).values.get('[1][0]'), 4);
  assert.equal(get(15).parentFrame, 3);
  assert.equal(get(15).ownerFrame, 2);
  assert.deepEqual((await slice(29)).map(e => e.step), [3, 4, 9, 11, 15, 20, 23, 27, 29]);
});

test('memoized Fibonacci reuses the wrong base write after its recursive frame exits', async () => {
  const { trace, get, state, slice } = await run('bugs/memo_base.cpp', '10 10\n');
  const memo = state(trace.length).find(v => v.name === 'memo');
  assert.deepEqual([...memo.values.values()], [0, 2, 2, 4, 6, 10]);
  assert.equal(trace.filter(e => e.type === 'call').length, 9);
  for (const event of trace.filter(e => e.type === 'frame_exit')) {
    const live = state(event.step);
    assert.equal(live.some(v => v.frame === event.frame), false);
    assert.equal(live.filter(v => v.name === 'memo').length, 1);
  }
  const causes = await slice(trace.at(-1).step);
  const writes = causes.filter(e => e.type === 'write' && e.ownerFrame);
  assert.deepEqual(writes.map(e => e.step), [37, 47, 52, 67, 82, 97]);
  assert.ok(writes.every(e => e.ownerFrame === 1 && e.declaration === get(1).declaration));
  assert.equal(get(37).controlledBy, 36);
  assert.ok(causes.includes(get(36)));
  assert.ok(causes.includes(get(64)));
  assert.equal(get(64).reads[1].fromStep, 37);
  console.log('Slice of answer:', causes.length, 'steps');
  for (const e of writes) console.log(e.step, 'line', e.line, 'frame', e.frame, e.target, '=', e.value);
});

test('bounds checks report the owning matrix cell through a row reference', async () => {
  const code = `#include <vector>
void set(std::vector<int>& row) { row[2] = 1; }
int main() { std::vector<std::vector<int>> a{{0, 1}}; set(a[0]); }`;
  const { status, trace } = await runJob({ code });
  assert.equal(status, 'runtime_error');
  const e = trace.at(-1);
  assert.deepEqual([e.type, e.value, e.target, e.axis, e.line, e.frame, e.ownerFrame],
    ['warning', 'out_of_bounds', 'a[0][2]', 'column', 2, 2, 1]);
});

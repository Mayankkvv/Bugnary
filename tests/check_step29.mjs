import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runJob } from '../sandbox/runner.js';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';

function solve(method, input, helpers = '') {
  const code = 'class Solution {\n' + helpers + '\npublic:\n' + method + '\n};';
  return runJob({ site: 'leetcode', code, input });
}

const text = '"; return 99; //\n\\';
for (const [method, input, answer] of [
  ['long long f(long long x) { return x; }', '-9223372036854775808', '-9223372036854775808'],
  ['int f() { cout << 123; return 7; }', '', '7'],
  ['int f(const vector<vector<int>>& grid) { return grid.size(); }', '[[0],[1]]', '2'],
  ['bool f(bool flag) { return !flag; }', 'false', 'true'],
  ['char f(char c) { return c; }', '"\\n"', '"\\n"'],
  ['string f(const string& s) { return s; }', JSON.stringify(text), JSON.stringify(text)],
  ['vector<int> f(vector<int> xs) { return xs; }', '[]', '[]'],
  ['vector<vector<int>> f(int x) { return {{x, 2}, {3, 4}}; }', '1', '[[1,2],[3,4]]'],
  ['vector<vector<int>> f(vector<vector<int>>& a) { a[0][1] += 2; return a; }',
    '[[1, 2], [3, 4]]', '[[1,4],[3,4]]'],
]) {
  test(method, async () => {
    const r = await solve(method, input);
    assert.equal(r.status, 'done', r.error);
    assert.equal(r.output, answer + '\n');
    const root = r.trace.at(-1);
    assert.equal(root.line, 4);
    assert.equal(root.target, 'result');
    const slice = await backwardSlice(step => r.trace[step - 1], root.step);
    assert.deepEqual(slice.missing, []);
    assert.ok(slice.steps.includes(r.trace.find(e => e.type === 'return').step));
  });
}

test('by-value helper copies preserve cell dependencies and isolate mutations', async () => {
  const r = await solve('int f(vector<int>& a) { return change(a) + a[0]; }', '[5]',
    'int change(vector<int> b) { b[0] += 1; return b[0]; }');
  assert.equal(r.status, 'done', r.error);
  assert.equal(r.output, '11\n');
  const writes = r.trace.filter(e => e.type === 'write');
  assert.equal(writes.find(e => e.target === 'b[0]').reads[0].fromStep, writes[0].step);
});

for (const [type, input, error] of [
  ['int', '2147483648', /argument 1 expected int/],
  ['int', '9\n10', /extra argument/],
  ['char', '"xy"', /one byte/],
  ['vector<int>', '[1,]', /int array/],
  ['vector<vector<int>>', '[[1],[2,3]]', /rectangular/],
  ['string', '', /argument 1/],
]) {
  test('reject bad input for ' + type + ' ' + error, async () => {
    const r = await solve('int f(' + type + ' x) { return 1; }', input);
    assert.equal(r.status, 'runtime_error', r.error);
    assert.match(r.error, error);
  });
}

test('ambiguous entry point reports the second public method', async () => {
  const r = await solve('int f() { return 0; }\nint g() { return 1; }', '');
  assert.equal(r.status, 'unsupported');
  assert.match(r.error, /multiple public Solution methods at line 5/);
});

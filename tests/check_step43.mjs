import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { variableState } from '../apps/web/src/variableState.js';
import { compare } from './compare_trace.mjs';

const program = body => '#include <bits/stdc++.h>\nusing namespace std;\nint main(){\n' + body + '\n}';
const sorts = trace => trace.filter(e => e.type === 'sort');

test('a wrong index after sorting reaches the right case, source cell and index', async () => {
  const code = await readFile(new URL('samples/sort_bug.cpp', import.meta.url), 'utf8');
  const trace = await compare(code, '2\n9 4 5\n6 1 8\n', '5\n6\n');
  const get = n => trace[n - 1];
  assert.equal(sorts(trace).length, 2);
  const [first, second] = sorts(trace);
  assert.deepEqual(second.oldValues, [6, 1, 8]);
  assert.deepEqual(second.value, [1, 6, 8]);
  assert.equal(get(second.controlledBy).target, 't--');
  const answer = trace.findLast(e => e.type === 'write' && e.target === 'answer');
  const result = await backwardSlice(get, answer.step);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.sorts[second.step], [{ before: [0], after: [1] }]);
  assert.deepEqual(second.fromSteps.filter(n => result.steps.includes(n)), [second.fromSteps[0]]);
  assert.ok(!result.steps.includes(first.step));
  assert.ok(result.steps.some(n => get(n).target === 'index' && get(n).line === 12));
  console.log(result.steps.map(n => {
    const e = get(n);
    return [n, e.line, e.target, e.value].join(' ');
  }).join('\n'));
});

test('equal long longs keep exact distinct values and all possible origins through two sorts', async () => {
  const trace = await compare(program(`
    vector<long long> v={9007199254740993LL,9007199254740992LL,9007199254740993LL};
    std::sort(v.begin(),v.end(),greater<>());
    sort(v.begin(),v.end());
    long long x=v[1]; cout<<x;`), '', '9007199254740993');
  const [a,b] = sorts(trace);
  assert.equal(a.direction, 'descending');
  assert.deepEqual(a.value, ['9007199254740993','9007199254740993','9007199254740992']);
  assert.deepEqual(b.oldValues, a.value);
  const result = await backwardSlice(n => trace[n - 1], trace.find(e => e.target === 'x').step);
  assert.deepEqual(result.steps, [1,3,a.step,b.step,trace.find(e => e.target === 'x').step]);
  assert.deepEqual(result.sorts[a.step], [{ before: [0,2], after: [0,1] }]);
  assert.deepEqual(result.sorts[b.step], [{ before: [0,1], after: [1] }]);
});

test('empty and single vectors each emit one sort without changing size history', async () => {
  const trace = await compare(program(`
    vector<int> v;
    sort(v.begin(),v.end());
    v.push_back(7);
    sort(v.begin(),v.end(),greater<int>());
    int n=v.size(); cout<<v[0]<<n;`), '', '71');
  assert.deepEqual(sorts(trace).map(e => e.value), [[], [7]]);
  const n = trace.find(e => e.target === 'n');
  assert.equal(trace[n.reads[0].fromStep - 1].operation, 'push_back');
});

test('reverse iterators update the caller, and replay rewinds cells and write links', async () => {
  const trace = await compare(`#include <bits/stdc++.h>
    using namespace std;
    void order(vector<int>& a){ sort(a.rbegin(),a.rend()); }
    int main(){vector<int> v={3,9,1}; order(v); int y=v[0]+v[2]; cout<<y;}`, '', '10');
  const [e] = sorts(trace);
  assert.equal(e.ownerFrame, 1);
  const state = step => variableState(trace, step-1).variables.find(v => v.name === 'v');
  assert.deepEqual([...state(e.step).values.values()], [9,3,1]);
  assert.deepEqual([...state(e.step-1).values.values()], [3,9,1]);
  assert.deepEqual([...state(e.step-1).lastWrites.values()], e.fromSteps);
  assert.equal(state(trace.length).lastWrites.get(0), e.step);
  const slice = await backwardSlice(n => trace[n-1], trace.find(x => x.target === 'y').step);
  assert.deepEqual(slice.steps.filter(n => n < e.step), [2,3]);
});

test('the snapshot budget truncates between events while later code still runs', async () => {
  const trace = await compare(program(`
    vector<long long> v(4096,9007199254740993LL);
    for (int i=0; i<32; ++i) {
      v[0]=i;
      sort(v.begin(),v.end());
    }
    cout<<v[0];`), '', '31');
  assert.equal(trace.at(-1).truncated, true);
  assert.equal(trace.at(-1).target, 'v[0]');
  const snapshots = sorts(trace);
  assert.ok(snapshots.length > 1 && snapshots.length < 32);
  for (const e of snapshots) {
    assert.equal(e.value.length, 4096);
    assert.equal(e.oldValues.length, 4096);
    assert.equal(e.fromSteps.length, 4096);
  }
});

test('4096 values in one snapshot, bounded duplicate slice', async () => {
  const trace = await compare(program(`
    vector<long long> v(4096,5LL); v[0]=1;
    sort(v.rbegin(),v.rend()); cout<<v[4095];`), '', '1');
  const [e] = sorts(trace);
  assert.equal(e.value.length, 4096);
  assert.equal(e.value[4095], '1');
  const slice = await backwardSlice(n => trace[n-1], e.step, { index: 0, maxSize: 12 });
  assert.equal(slice.steps.length, 12);
  assert.equal(slice.truncated, true);
  assert.equal(slice.sorts[e.step][0].before.length, 4095);
});

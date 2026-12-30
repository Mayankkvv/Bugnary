import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { withSandbox } from '../sandbox/container.js';
import { runJob } from '../sandbox/runner.js';

async function compare(code, input, expected) {
  const original = await withSandbox({}, async ({ compile, run }) => {
    const build = await compile(['clang++', '-std=c++17', '-x', 'c++', '-', '-o', '/tmp/original'], code);
    assert.equal(build.code, 0, build.err.toString());
    const result = await run(['/tmp/original'], input);
    assert.equal(result.code, 0);
    return result.out.toString();
  });
  assert.equal(original, expected);
  const job = await runJob({ code, input, site: 'codeforces' });
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.output, original);
  return job.trace;
}

test('two cases use pre-decrement values and the second sum reaches the bad constant', async () => {
  const code = await readFile(new URL('samples/codeforces_bug.cpp', import.meta.url), 'utf8');
  const events = await compare(code, '2\n2\n-2 -3\n3\n2 -1 5\n', '1\n8\n');
  const get = n => events[n - 1];
  const checks = events.filter(e => e.type === 'branch' && e.target === 't--');
  assert.deepEqual(checks.map(e => e.value), [true, true, false]);
  assert.deepEqual(checks.map(e => get(e.reads[0].fromStep).value), [2, 1, 0]);
  const sums = events.filter(e => e.type === 'write' && e.target === 'sum');
  assert.deepEqual(sums.map(e => e.value), ['1', '1', '3', '8']);
  assert.equal(sums[1].controlledBy, checks[1].step);
  const slice = await backwardSlice(get, sums.at(-1).step);
  assert.deepEqual(slice.missing, []);
  assert.equal(slice.truncated, false);
  assert.deepEqual(slice.steps.map(get).filter(e => ['START', 'sum'].includes(e.target))
    .map(e => [e.line, e.value]), [[7, '1'], [18, '1'], [21, '3'], [21, '8']]);
  assert.ok(!slice.steps.includes(sums[0].step));
});

test('constant dependencies survive a helper frame and local shadowing', async () => {
  const code = [
    '#include <iostream>', 'const int BASE = 10;', 'const int MOD = BASE + 1;',
    'int f(int n) { return n % MOD; }', 'int main() {',
    'std::ios_base::sync_with_stdio(0); std::cin.tie(0);',
    'typedef int Count; using Num = Count; Num MOD = 9;',
    'int result = f(25); std::cout << result << std::endl;', '}',
  ].join('\n');
  const events = await compare(code, '', '3\n');
  const root = events.find(e => e.target === 'result');
  const slice = await backwardSlice(n => events[n - 1], root.step);
  assert.deepEqual(slice.missing, []);
  const lines = slice.steps.map(n => events[n - 1].line);
  assert.ok(lines.includes(2) && lines.includes(3) && !lines.includes(7));
});

for (const call of ['sort(v.begin(), v.end())', 'std::sort(v.rbegin(), v.rend())',
  'sort(a, a + 3)', 'sort(v.begin(), v.end(), greater<int>())']) {
  test('reject before recording misleading writes for ' + call, async () => {
    const code = ['#include <bits/stdc++.h>', 'using namespace std;', 'int main() {',
      'vector<int> v={3,2,1}; int a[3]={3,2,1};', call + ';', '}'].join('\n');
    const job = await runJob({ code });
    assert.equal(job.status, 'unsupported', job.error);
    assert.match(job.error, /std::sort\(\) at line 5/);
    assert.equal(job.trace, undefined);
  });
}

for (const [top, body, line] of [
  ['int counter = 0;', '', 2],
  ['const int x = 1 ? 2 : 3;', '', 2],
  ['', 'int x=1; std::ios::sync_with_stdio(x++);', 4],
  ['', 'int x=1; std::cin.tie((x++, nullptr));', 4],
]) {
  test('reject untracked state in ' + (top || body), async () => {
    const job = await runJob({ code: ['#include <iostream>', top, 'int main(){', body, '}'].join('\n') });
    assert.equal(job.status, 'unsupported', job.error);
    assert.ok(job.error.includes('at line ' + line), job.error);
  });
}

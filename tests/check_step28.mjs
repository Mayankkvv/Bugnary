import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runJob } from '../sandbox/runner.js';
import { backwardSlice } from '../apps/api/src/services/backwardSlice.js';
import { variableState } from '../apps/web/src/variableState.js';

async function sample(path, output, input = '') {
  const code = await readFile(new URL(path + '.cpp', import.meta.url), 'utf8');
  const job = await runJob({ code, input });
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.output, output);
  return job.trace;
}

function state(events, name, step = events.length) {
  const { variables, incomplete } = variableState(events, step - 1);
  assert.equal(incomplete, false);
  return variables.find(v => v.name === name && v.frame === 1);
}

async function slice(events, root) {
  const result = await backwardSlice(step => events[step - 1], root);
  assert.deepEqual(result.missing, []);
  assert.equal(result.truncated, false);
  return result.steps;
}

test('palindrome reads the caller string and stops recursion on a mismatch', async () => {
  const yes = await sample('samples/palindrome', '1\n', 'ababa');
  const no = await sample('samples/palindrome', '0\n', 'abc');
  assert.equal(yes.filter(e => e.type === 'call').length, 3);
  assert.equal(no.filter(e => e.type === 'call').length, 1);
  const causes = await slice(no, no.find(e => e.target === 'answer').step);
  for (const i of [0, 2]) assert.ok(causes.includes(state(no, 's').lastWrites.get(i)));
});

test('input chars and s[i] minus a drive the same frequency as const range references', async () => {
  const events = await sample('samples/frequency', '3 3\n', 'ababa a');
  assert.equal(state(events, 'count').values.get(0), 3);
  assert.equal(state(events, 'count').values.get(1), 2);
  const causes = await slice(events, events.find(e => e.target === 'answer').step);
  for (const i of [0, 2, 4]) assert.ok(causes.includes(state(events, 's').lastWrites.get(i)));
});

test('character aliases, recursive copies and self-append preserve the caller and return links', async () => {
  const events = await sample('samples/text_calls', 'b !tab> !tab>\n');
  const text = name => [...state(events, name).values.values()].join('');
  assert.equal(text('a'), 'bat');
  assert.equal(text('b'), '>bat!');
  assert.equal(text('result'), '!tab> !tab>\n');
  const first = state(events, 'result').lastWrites.get(0);
  const causes = await slice(events, first);
  assert.ok(causes.some(n => events[n - 1].type === 'return' && events[n - 1].target === 'reverseWord'));
  const change = events.find(e => e.target === 'a[0]' && e.ownerFrame === 1);
  assert.equal(change.value, 'b');
  assert.ok(change.reads.some(r => r.ref === 'replacement' && r.fromStep > 0));
});

test('one subscript evaluation, comparisons, mutable range and assignment rewind', async () => {
  const events = await sample('samples/text_ops', '1b 1 3\n');
  assert.equal(events.filter(e => e.type === 'call' && e.target === 'tick').length, 1);
  const resets = events.filter(e => e.type === 'declare' && e.target === 's');
  assert.deepEqual(resets.map(e => e.size), [2, 1, 3]);
  assert.deepEqual([...state(events, 's').values.values()], ['b', 'c', 'd']);
  assert.deepEqual([...state(events, 's', resets[2].step - 1).values.values()], ['x']);
});

test('wrong character slice reaches the incorrect index and excludes the intended cell', async () => {
  const events = await sample('bugs/wrong_character', 'a\n');
  const root = events.find(e => e.target === 'answer' && e.type === 'write');
  assert.deepEqual(await slice(events, root.step), [3, 5, 6, 10, 12]);
  assert.equal(state(events, 'result', 9).size, 2);
  assert.equal(state(events, 'result', 10).size, 3);
});

const main = body => '#include <string>\n#include <iostream>\nusing namespace std;\nint main(){\n' + body + '\n}';
test('index side effects, length and distinct sources after append, pop and replacement', async () => {
  const code = main('string s="ab"; int i=0; s += s[i++]; int n=s.size(); s.pop_back(); int m=s.length(); s="z"; cout<<i<<n<<m<<s;');
  const { status, output, trace, error } = await runJob({ code });
  assert.equal(status, 'done', error);
  assert.equal(output, '132z');
  for (const [target, operation] of [['n', 'append'], ['m', 'pop_back']]) {
    const write = trace.find(e => e.target === target);
    assert.equal(trace[write.reads[0].fromStep - 1].operation, operation);
  }
  const added = trace.find(e => e.target === 's[2]');
  assert.ok(added.reads.some(r => r.ref === 's[0]' && r.fromStep === 2));
});

for (const [body, reason] of [
  ['string s="a"; char c=s[1];', 'out_of_bounds'],
  ['string s="a"; s[-1]=\'x\';', 'out_of_bounds'],
  ['string s; char c=s.back();', 'empty_string'],
  ['string s; s.pop_back();', 'empty_string'],
  ['string s="x"; for(char& c:s) s+=c;', 'range_invalidated'],
]) {
  test('stop before ' + body, async () => {
    const job = await runJob({ code: main(body) });
    assert.equal(job.status, 'runtime_error', job.error);
    const last = job.trace.at(-1);
    assert.deepEqual([last.type, last.value, last.line], ['warning', reason, 5]);
  });
}

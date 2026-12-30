import assert from 'node:assert/strict';
import { withSandbox } from '../sandbox/container.js';
import { runJob } from '../sandbox/runner.js';

export async function compare(code, input, expected) {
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

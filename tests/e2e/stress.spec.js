import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test.beforeEach(async ({ page, site }) => {
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(site);
  await click('Create account');
  await page.getByLabel('Name', { exact: true }).fill('Stress tester');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await click('Create account');
  await click('Stress Test');
});

test('stress test shrinks a mismatch and opens a trace or explains unsupported code', async ({ page }) => {
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Load example');
  const solution = page.getByLabel('Solution', { exact: true });
  const source = await solution.inputValue();
  await click('Run stress test');
  const original = page.getByRole('region', { name: 'Original' });
  const smallest = page.getByRole('region', { name: 'Smallest found' });
  await expect(original).toBeVisible({ timeout: 60000 });
  await expect(original).toContainText('Size 6 · Seed 1');
  await expect(original.locator('pre')).toHaveText(['7', '50', '49']);
  await expect(smallest).toContainText('Size 1 · Seed 3');
  await expect(smallest.locator('pre')).toHaveText(['4', '17', '16']);
  await expect(smallest).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'build/phase6/stress-test.png', fullPage: true });

  const submission = page.waitForRequest(req =>
    req.method() === 'POST' && new URL(req.url()).pathname === '/api/sessions');
  await click('Debug this input');
  expect((await submission).postDataJSON()).toEqual({
    code: source, site: 'web', language: 'C++17', input: '4\n', expected: '16\n',
  });
  await expect(page.getByRole('slider', { name: 'Trace event' })).toBeVisible({ timeout: 60000 });
  await click('Back to stress test');
  await expect(smallest.locator('pre')).toHaveText(['4', '17', '16']);

  // A pointer is legal in the untraced comparison but unsupported by the tracer.
  await solution.fill(source.replace('int x;', 'int x; int *p = &x;'));
  await page.getByLabel('Size', { exact: true }).fill('4');
  await click('Run stress test');
  await expect(original).toContainText('Size 4 · Seed 1', { timeout: 60000 });
  await click('Debug this input');
  await expect(page.getByRole('alert')).toContainText('Unsupported code', { timeout: 60000 });
  await expect(page.getByRole('alert')).toContainText(/pointer.*line 3/i);
  await click('Back to stress test');
  await expect(page.getByRole('alert')).toContainText(/pointer.*line 3/i);
  await expect(original.locator('pre')).toHaveText(['5', '26', '25']);
  await expect(smallest.locator('pre')).toHaveText(['4', '17', '16']);
  await expect(solution).toHaveValue(/int \*p/);
});

test('the smallest all-negative case leads back to the empty subarray bug', async ({ page }) => {
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const source = async role => readFile(new URL('../samples/stress/max_subarray_' + role + '.cpp', import.meta.url), 'utf8');
  const solution = page.getByLabel('Solution', { exact: true });
  const buggy = await source('bug');
  await solution.fill(buggy);
  await page.getByLabel('Brute force').fill(await source('brute'));
  await page.getByLabel('Generator').fill(await source('generator'));
  await page.getByLabel('Size', { exact: true }).fill('5');
  await click('Run stress test');
  const original = page.getByRole('region', { name: 'Original' });
  const smallest = page.getByRole('region', { name: 'Smallest found' });
  await expect(original).toContainText('Size 5 · Seed 1', { timeout: 60000 });
  await expect(original.locator('pre')).toHaveText(['5\n-5 -2 -8 -5 -2', '0', '-2']);
  await expect(smallest).toContainText('Size 1 · Seed 1');
  await expect(smallest.locator('pre')).toHaveText(['1\n-5', '0', '-5']);

  await click('Debug this input');
  await expect(page.getByRole('slider', { name: 'Trace event' })).toBeVisible({ timeout: 60000 });
  await click('Last');
  await click('Explain best at line 13, value 0');
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  const rows = slice.getByRole('listitem');
  await expect(rows.last()).toContainText('Line 17 best = 0 Selected write');
  await expect(slice).toContainText('Line 16 ending = -5');
  const cause = rows.filter({ hasText: 'Line 13 best = 0' });
  await expect(cause).toContainText('data');
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await cause.getByRole('button').click();
  await expect(page.locator('.source [aria-current="step"]')).toContainText('int best = 0;');
  await page.screenshot({ path: 'build/phase6/max-subarray-slice.png', fullPage: true });

  await click('Back to stress test');
  await solution.fill(buggy.replace('int best = 0; // Bug: allows an empty subarray.', 'int best = a[0];'));
  await click('Run stress test');
  await expect(page.getByRole('status')).toHaveText(
    'No mismatch found in 20 tested seeds. Other inputs may still fail.', { timeout: 60000 });
  await expect(original).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Debug this input' })).toHaveCount(0);
});

test('stress errors identify the failing program and preserve the submitted form', async ({ page }) => {
  await page.getByRole('button', { name: 'Load example' }).click();
  const alert = page.getByRole('alert');
  for (const [label, broken, diagnostic] of [
    ['Generator', 'int main( {', /error:/i],
    ['Brute force', 'int main() { return 7; }', /exited with code 7/],
    ['Solution', 'int main() { while (true) {} }', /Time limit exceeded/],
  ]) {
    const field = page.getByLabel(label, { exact: true });
    const good = await field.inputValue();
    await field.fill(broken);
    await page.getByRole('button', { name: 'Run stress test' }).click();
    await expect(alert).toContainText(label + ' failed', { timeout: 60000 });
    await expect(alert).toContainText(diagnostic);
    await expect(field).toHaveValue(broken);
    await field.fill(good);
  }
});

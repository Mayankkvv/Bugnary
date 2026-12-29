import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './services.js';

test('stress test shrinks a mismatch and opens a trace or explains unsupported code', async ({ page, site }) => {
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(site);
  await click('Create account');
  await page.getByLabel('Name', { exact: true }).fill('Stress tester');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await click('Create account');
  await click('Stress Test');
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

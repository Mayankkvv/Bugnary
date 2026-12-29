import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { TraceChunk } from '@bugnary/shared/models';
import { test } from './services.js';

test('Bugnary Phase 3 in a single laptop browser', async ({ page, site }) => {
  const folder = 'build/phase3';
  await mkdir(folder, { recursive: true });
  async function capture(name) {
    await page.screenshot({ path: folder + '/' + name + '.png', animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const code = page.getByLabel('Source code');
  const slider = page.getByRole('slider', { name: 'Trace event' });
  const current = page.locator('.source [aria-current="step"]');
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));

  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Phase Three');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();

  await code.fill(await readFile(new URL('../bugs/off_by_one.cpp', import.meta.url), 'utf8'));
  await capture('submission');
  await button('Run code').click();
  // A terminal submission error cannot produce a slider. Include it in the failure report.
  await expect(slider).toHaveValue('1', { timeout: 60000 }).catch(async error => {
    const alerts = await page.getByRole('alert').allTextContents();
    if (alerts.length) error.message += '\nSubmission error: ' + alerts.join(' ');
    throw error;
  });
  await expect(slider).toHaveAttribute('max', '10');
  await expect(button('Explain a[0] at line 3, value 2')).toBeVisible();
  await expect(button('Explain a[1] at line 3, value ?')).toBeVisible();
  await button('Next').click();
  await expect(slider).toHaveValue('2');
  await expect(button('Explain a[1] at line 3, value 5')).toBeVisible();
  await button('Back').click();
  await expect(slider).toHaveValue('1');
  await expect(button('Explain a[1] at line 3, value ?')).toBeVisible();
  await slider.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveValue('7');
  await expect(current.locator('b')).toHaveText('5');
  const sum = button('Explain sum at line 4, value 2');
  await expect(sum).toHaveAttribute('data-access', 'Read and written');
  await capture('player');
  await sum.click();
  const rows = slice.getByRole('listitem');
  await expect(rows).toHaveCount(5);
  await expect(rows).toContainText([
    'Step 1 Line 3 a[0] = 2', 'Step 3 Line 4 sum = 0', 'Step 4 Line 5 i = 0',
    'Step 5 Line 5 i < 1 = true', 'Step 7 Line 5 sum = 2',
  ]);
  await expect(rows.nth(0).locator('.data')).toContainText('Step 7');
  await expect(rows.nth(2).locator('.data')).toContainText(['Step 7', 'Step 5']);
  await expect(rows.nth(3).locator('.condition')).toContainText('Step 7');
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await capture('slice');
  await rows.nth(1).getByRole('button').click();
  await expect(slider).toHaveValue('3');
  await expect(current.locator('b')).toHaveText('4');
  await button('Edit submission').click();

  const updates = Array.from({ length: 520 }, (_, i) => '    sum += ' + (i + 1) + ';');
  await code.fill(['int main() {', '    int sum = 0;', ...updates, '}'].join('\n'));
  await code.press('Home');
  await expect(code).toBeFocused();

  // Temporarily hide only this test run's second chunk. Let the real API
  // handle the request, then restore the data before the browser retries.
  const middle = /\/trace\?chunk=1$/;
  await page.route(middle, async route => {
    const id = new URL(route.request().url()).pathname.split('/')[3];
    const chunk = await TraceChunk.findOne({ sessionId: id, index: 1 }).lean();
    await TraceChunk.updateOne({ _id: chunk._id }, { generation: -1 });
    await route.continue();
  }, { times: 1 });
  const unavailable = page.waitForResponse(middle, { timeout: 60000 });
  await button('Run code').click();
  const response = await unavailable;
  expect(response.status()).toBe(503);
  await expect(page.getByRole('alert')).toContainText('Could not load the trace');
  await expect(slider).toHaveCount(0);
  await capture('unavailable');
  const id = new URL(response.url()).pathname.split('/')[3];
  const first = await TraceChunk.findOne({ sessionId: id, index: 0 }).select('generation').lean();
  await TraceChunk.updateOne({ sessionId: id, index: 1 }, { generation: first.generation });
  await button('Retry').click();
  await expect(slider).toHaveAttribute('max', '521');
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.getByRole('heading', { name: 'Done' }).click();
  for (const [key, step, line] of [['ArrowRight', 2, 3], ['ArrowLeft', 1, 2],
    ['End', 521, 522], ['Home', 1, 2], ['End', 521, 522]]) {
    await page.keyboard.press(key);
    await expect(slider).toHaveValue(String(step));
    await expect(current.locator('b')).toHaveText(String(line));
    await expect(current).toBeInViewport({ ratio: 1 });
  }
  expect(await page.locator('.source').evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
  await capture('long-program');
  await button('Explain sum at line 2, value 135460').click();
  await expect(slice.getByText(/Slice truncated/)).toBeInViewport();
  await expect(rows).toHaveCount(5);
  await expect(rows.last()).toContainText('Step 521');
  await capture('truncated');
  expect(errors).toEqual([]);
});

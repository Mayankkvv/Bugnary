import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('explain the buggy knapsack cell and scroll a sparse table', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const code = page.getByLabel('Source code');
  const slider = page.getByRole('slider', { name: 'Trace event' });
  const sample = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Table Test');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await code.fill(await sample('bugs/knapsack.cpp'));
  await page.getByLabel('Input', { exact: true }).fill(await sample('samples/knapsack.in'));
  await button('Run code').click();
  await expect(slider).toHaveValue('1', { timeout: 60000 });
  await button('Last').click();
  const table = page.getByRole('table', { name: 'dp' });
  await expect(table.getByRole('rowheader')).toHaveText(['0', '1', '2']);
  await expect(table.getByRole('columnheader')).toHaveText(['r / c', '0', '1', '2', '3', '4', '5']);
  await expect(table.getByRole('cell')).toHaveCount(18);
  const cell = button('Explain dp[2][5] at line 13, value 6');
  await expect(cell).toHaveAttribute('data-access', 'Read');
  await cell.click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  await expect(slice.getByRole('heading')).toHaveText('Dependencies for dp[2][5] at step 154');
  const rows = slice.getByRole('listitem');
  await expect(rows).toHaveCount(47);
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await expect(rows.filter({ hasText: 'value[1] = 3' }).locator('.data').filter({ hasText: 'Step 154' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'value[2] = 4' })).toHaveCount(0);
  await expect(rows.last()).toContainText('Step 154 Line 18 dp[2][5] = 6');
  await rows.last().getByRole('button').click();
  await expect(slider).toHaveValue('154');
  await expect(cell).toHaveAttribute('data-access', 'Written');
  for (const c of [2, 5]) {
    await expect(button('Explain dp[1][' + c + '] at line 13, value 3')).toHaveAttribute('data-access', 'Read');
  }
  await mkdir('build/phase4', { recursive: true });
  await rows.filter({ hasText: 'value[1] = 3' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'build/phase4/knapsack.png', fullPage: true, animations: 'disabled' });

  await button('Edit submission').click();
  await code.fill('int main() { int dp[100][100]; dp[99][99] = 7; }');
  await button('Run code').click();
  await expect(slider).toHaveValue('1', { timeout: 60000 });
  await button('Last').click();
  const viewport = page.locator('.matrix');
  await viewport.evaluate(el => el.scrollTo(el.scrollWidth, el.scrollHeight));
  const last = button('Explain dp[99][99] at line 1, value 7');
  await expect(last).toBeInViewport();
  const row = page.getByRole('rowheader', { name: '99' });
  const col = page.getByRole('columnheader', { name: '99' });
  await expect(row).toBeInViewport();
  await expect(col).toBeInViewport();
  const box = await viewport.boundingBox();
  expect(Math.abs((await row.boundingBox()).x - box.x)).toBeLessThan(2);
  expect(Math.abs((await col.boundingBox()).y - box.y)).toBeLessThan(2);
  await button('Back').click();
  await button('Explain dp[99][99] at line 1, value ?').click();
  await expect(slice).toContainText('No write recorded');
});

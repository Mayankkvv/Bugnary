import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('inspect factorial and Fibonacci frames in the real player', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const slider = page.getByRole('slider', { name: 'Trace event' });
  const stack = page.getByRole('region', { name: 'Call stack' });
  const tree = page.getByRole('region', { name: 'Recursion tree' });
  const node = frame => tree.getByRole('button', { name: new RegExp('frame ' + frame + ',') });
  const current = stack.locator('[aria-current="step"]');
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  await mkdir('build/phase4', { recursive: true });
  async function run(sample) {
    const code = await readFile(new URL('../samples/' + sample + '.cpp', import.meta.url), 'utf8');
    await page.getByLabel('Source code').fill(code);
    await button('Run code').click();
    await expect(slider).toHaveValue('1', { timeout: 60000 });
    await button('Last').click();
  }
  async function capture(name) {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'build/phase4/' + name + '.png', fullPage: true, animations: 'disabled' });
  }

  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Recursive Calls');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();

  await run('factorial');
  await expect(node(2)).toContainText('Return 120');
  await expect(stack.getByRole('button')).toHaveCount(1);
  await node(6).click();
  await expect(slider).toHaveValue('14');
  await expect(page.locator('.timeline dd').nth(4)).toHaveText('(n = 1)');
  await expect(current).toContainText('factorial(n = 1)');
  await expect(node(6)).toHaveAttribute('aria-current', 'step');
  await expect(stack.getByRole('button')).toHaveCount(6);
  await button('Back').click();
  await expect(node(6)).toHaveCount(0);
  await button('Next').click();
  await expect(node(6)).toBeInViewport();
  await capture('factorial');
  await button('Next').click();
  const variables = page.getByRole('region', { name: 'Variables' });
  const params = variables.getByRole('button', { name: /^Explain n at line 2,/ });
  await expect(params).toHaveCount(5);
  for (let i = 0; i < 5; i++) {
    await expect(params.nth(i)).toHaveAccessibleName('Explain n at line 2, value ' + (5 - i));
    await expect(variables.getByTitle('Frame : declaration').nth(i + 1)).toHaveText('Line 2 · ' + (i + 2) + ':1');
  }
  await params.last().click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  const rows = slice.getByRole('listitem');
  await expect(slice.getByRole('heading')).toHaveText('Dependencies for n at step 15');
  await expect(rows.last()).toContainText('Step 15 Line 2 n = 1');
  await expect(rows.filter({ hasText: 'Step 12 Line 2 n = 2' }).locator('.data').filter({ hasText: 'Step 15' })).toHaveCount(1);
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await capture('recursive-parameters');
  await button('Close dependencies').click();
  await button('Last').click();
  await expect(params).toHaveCount(0);
  await button('Explain answer at line 8, value 120').click();
  await expect(rows.last()).toContainText('Step 31 Line 8 answer = 120');
  const base = rows.filter({ hasText: 'Step 17 Line 3 factorial = 1' });
  await expect(base.locator('.data')).toContainText('Step 19');
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await base.getByRole('button').click();
  await expect(slider).toHaveValue('17');
  await expect(node(6)).toContainText('Return 1');
  await expect(params).toHaveCount(5);
  await button('Next').click();
  await expect(params).toHaveCount(4);
  await expect(current).toContainText('factorial(n = 2)');
  await button('Back').click();
  await expect(params).toHaveCount(5);
  await expect(current).toContainText('factorial(n = 1)');
  await button('Close dependencies').click();
  await stack.getByRole('button', { name: /factorial\(n = 4\)/ }).click();
  await expect(slider).toHaveValue('5');
  await expect(tree.getByRole('button')).toHaveCount(3);
  await button('Edit submission').click();

  await run('fibonacci');
  await expect(tree.getByRole('button')).toHaveCount(26);
  await expect(node(2)).toContainText('Return 8');
  await expect(node(18)).toContainText('Return 3');
  await node(18).click();
  await expect(slider).toHaveValue('80');
  await expect(node(3)).toContainText('Return 5');
  await expect(node(18)).toHaveAttribute('aria-current', 'step');
  await expect(current).toContainText('fib(n = 4)');
  await expect(tree.getByRole('button')).toHaveCount(18);
  await capture('fibonacci');
  await button('Back').click();
  await expect(node(18)).toHaveCount(0);
  await expect(current).toContainText('fib(n = 6)');
  expect(errors).toEqual([]);
});

import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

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

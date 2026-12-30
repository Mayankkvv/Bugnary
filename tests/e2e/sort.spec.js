import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('sort replay explains the wrong score and restores the original positions', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Sort Test');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  const source = await readFile(new URL('../samples/sort_bug.cpp', import.meta.url), 'utf8');
  await page.getByLabel('Source code').fill(source);
  await page.getByLabel('Input', { exact: true }).fill('2\n9 4 5\n6 1 8\n');
  await button('Run code').click();
  const slider = page.getByRole('slider', { name: 'Trace event' });
  await expect(slider).toHaveValue('1', { timeout: 60000 });
  await slider.fill('29');
  await button('Explain answer at line 13, value 6').click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  await expect(slice).toContainText('index = 1');
  await expect(slice).toContainText('Moved from scores[0]');
  await slice.getByRole('button', { name: /Step 26 Line 11/ }).click();
  await expect(slider).toHaveValue('26');
  await button('Back').click();
  await expect(button('Explain scores[1] at line 9, value 1')).toBeVisible();
  await button('Next').click();
  await button('Explain scores[1] at line 9, value 6').click();
  await expect(slice).toContainText('Selected sort');
  await expect(slice).toContainText('scores[0] = 6');
  await expect(slice).not.toContainText('index = 1');
});

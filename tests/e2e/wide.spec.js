import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('large signed values stay exact across storage, replay and a ternary slice', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const slider = page.getByRole('slider', { name: 'Trace event' });
  const variables = page.getByRole('region', { name: 'Variables' });
  const run = async path => {
    const source = await readFile(new URL('../' + path + '.cpp', import.meta.url), 'utf8');
    await page.getByLabel('Source code').fill(source);
    await button('Run code').click();
    await expect(slider).toHaveValue('1', { timeout: 60000 });
    await button('Last').click();
  };
  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Wide Integer Test');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await run('samples/wide');
  await expect(variables.getByLabel('a[1]', { exact: true })).toContainText('9007199254740995');
  await expect(variables.getByRole('button', { name: /^Explain seed .*value 9007199254740993$/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Recursion tree' })
    .getByText('Return 9007199254740995', { exact: true })).toBeVisible();

  await button('Edit submission').click();
  await run('bugs/wrong_choice');
  await button('Explain answer at line 8, value 7').click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  await expect(slice.getByRole('listitem')).toHaveCount(5);
  await expect(slice).toContainText('balance = -9007199254740993');
  await expect(slice).not.toContainText('unused');
  await expect(slice).toContainText('condition');
  await slice.getByRole('button', { name: /Step 5 Line 8/ }).click();
  await expect(slider).toHaveValue('5');
});

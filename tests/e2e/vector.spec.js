import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('trace the extra pop through size and replay the caller vector', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const variables = page.getByRole('region', { name: 'Variables' });
  const slider = page.getByRole('slider', { name: 'Trace event' });
  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Vector Test');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  const source = await readFile(new URL('../bugs/vector_pop.cpp', import.meta.url), 'utf8');
  await page.getByLabel('Source code').fill(source);
  await button('Run code').click();
  await expect(slider).toHaveValue('1', { timeout: 60000 });
  await button('Last').click();
  await expect(variables.getByText('Empty')).toBeVisible();
  await button('Explain remaining at line 15, value 0').click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  const rows = slice.getByRole('listitem');
  await expect(rows).toHaveCount(6);
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await rows.filter({ hasText: 'pop_back · size 0' }).getByRole('button').click();
  await expect(slider).toHaveValue('6');
  await button('Back').click();
  await expect(button('Explain path[0] at line 11, value 4')).toBeVisible();
  await button('Back').click();
  await expect(button('Explain path[1] at line 11, value 9')).toBeVisible();
  await button('Next').click();
  await button('Next').click();
  await expect(variables.getByText('Empty')).toBeVisible();
});

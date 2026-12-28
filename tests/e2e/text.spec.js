import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ sliceDepth: 64 });

test('strings replay as escaped text and a cell slice reaches the wrong index', async ({ page, site }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const slider = page.getByRole('slider', { name: 'Trace event' });
  const variables = page.getByRole('region', { name: 'Variables' });
  const run = async source => {
    await page.getByLabel('Source code').fill(source);
    await button('Run code').click();
    await expect(slider).toHaveValue('1', { timeout: 60000 });
    await button('Last').click();
  };
  await page.goto(site);
  await button('Create account').click();
  await page.getByLabel('Name', { exact: true }).fill('Text Test');
  await page.getByLabel('Email address').fill(randomUUID() + '@example.org');
  await page.getByLabel('Password', { exact: true }).fill(randomUUID());
  await button('Create account').click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await run('#include <string>\nint main(){std::string s = "<b> \\n\\t&";}');
  const cell = i => variables.getByLabel('s[' + i + ']', { exact: true }).getByRole('button');
  for (const [i, text] of ['<', 'b', '>', '␠', '\\n', '\\t', '&'].entries())
    await expect(cell(i)).toContainText(text);
  await expect(variables.locator('b')).toHaveCount(0);
  await button('Edit submission').click();
  await run(await readFile(new URL('../bugs/wrong_character.cpp', import.meta.url), 'utf8'));
  await button('Explain result[2] at line 8, value a').click();
  const slice = page.getByRole('region', { name: 'Dependency slice' });
  await expect(slice).toContainText('index = 1');
  await expect(slice).toContainText('word[1] = a');
  await expect(slice).not.toContainText('word[2]');
  await expect(slice.getByText(/truncated|missing dependencies/i)).toHaveCount(0);
  await slice.getByRole('button', { name: /Step 10 Line 9/ }).click();
  await button('Back').click();
  await expect(variables.getByLabel('result[2]', { exact: true })).toHaveCount(0);
  await button('Next').click();
  await expect(button('Explain result[2] at line 8, value a')).toBeVisible();
});

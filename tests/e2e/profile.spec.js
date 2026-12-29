import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './services.js';

test.use({ timezoneId: 'Asia/Kolkata' });

test('profile imports history, filters local activity and corrects a debug label', async ({ page, site }) => {
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const metric = name => page.locator('.metric').filter({ has: page.getByRole('heading', { name, exact: true }) }).locator('strong');
  async function capture(name) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'build/phase7/' + name + '.png', fullPage: true, animations: 'disabled' });
  }
  await page.goto(site);
  await click('Create account');
  await page.getByLabel('Name', { exact: true }).fill('Profile tester');
  const email = randomUUID() + '@example.org';
  const password = randomUUID();
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await click('Create account');
  const statsRequest = page.waitForRequest(req => new URL(req.url()).pathname === '/api/profile/stats');
  await click('Profile');
  // Chromium can report Asia/Calcutta as the canonical name for Asia/Kolkata.
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(await page.evaluate(() => new Date().getTimezoneOffset())).toBe(-330);
  expect(new URL((await statsRequest).url()).searchParams.get('timeZone')).toBe(zone);
  await expect(page.getByText(zone)).toBeVisible();
  await expect(page.getByText('LeetCode history is partial.')).toBeVisible();
  await expect(metric('Acceptance rate')).toHaveText('not enough data');
  await expect(page.getByText('No revisions due.')).toBeVisible();
  await capture('profile-empty');

  await page.getByLabel('Codeforces handle').fill('example_practice');
  await click('Save handle');
  await click('Import history');
  await expect(page.getByText(/Import complete/)).toBeVisible({ timeout: 30000 });
  await expect(metric('Problems solved')).toHaveText('103');
  await expect(page.getByText('dynamic programming')).toBeVisible();
  await expect(page.locator('.revisions tbody tr')).toHaveCount(90);
  await expect(page.locator('.heat-cell:not(.level-0)').first()).toBeVisible();
  await capture('profile-import');

  await click('Week');
  await expect(page.getByRole('heading', { name: 'Submissions by week' })).toBeVisible();
  await click('Year');
  await expect(page.getByRole('heading', { name: 'Submissions by year' })).toBeVisible();
  const today = await page.getByLabel('To', { exact: true }).inputValue();
  await page.getByLabel('From', { exact: true }).fill(today);
  await expect(metric('Submissions')).toHaveText('0');
  await expect(page.locator('.revisions tbody tr')).toHaveCount(90);
  await click('Debugger');
  await page.getByLabel('Source code').fill('int main() { int x = 1; x = x + 2; }');
  const posted = page.waitForResponse(res => new URL(res.url()).pathname === '/api/sessions' && res.status() === 201);
  await click('Run code');
  const { id } = await (await posted).json();
  await expect(page.getByRole('slider')).toBeVisible({ timeout: 60000 });
  const select = page.getByLabel('Mistake label');
  await select.selectOption('off_by_one');
  await click('Save label');
  await expect(page.getByRole('button', { name: 'Label saved' })).toBeVisible();
  await select.selectOption('wrong_base_case');
  await click('Save label');
  await expect(page.getByRole('button', { name: 'Label saved' })).toBeVisible();
  await page.goto(site + '/sessions/' + id);
  await expect(select).toHaveValue('wrong_base_case');
  await expect(page.getByRole('button', { name: 'Label saved' })).toBeVisible();
  await capture('mistake-label');

  await click('Profile');
  await expect(page.getByText('Wrong base case')).toBeVisible();
  await expect(page.getByText('Off by one')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Wrong base case')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Codeforces handle' })).toHaveText('example_practice');
  await expect(page.locator('.revisions tbody tr')).toHaveCount(90);
  await capture('profile');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByText('Wrong base case')).toBeVisible();
  await expect(page.locator('.revisions tbody tr')).toHaveCount(90);
  expect(await page.locator('.revisions .profile-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('profile-mobile');

  // Only confirm deletion for the random account created in this isolated fixture.
  await click('Delete account');
  await expect(page.getByRole('heading', { name: 'Permanently delete ' + email + '?' })).toBeVisible();
  const confirm = page.getByRole('button', { name: 'Permanently delete my account' });
  await expect(confirm).toBeDisabled();
  await click('Cancel');
  await click('Delete account');
  await page.getByLabel('Current password').fill(randomUUID());
  await confirm.click();
  await expect(page.getByText('Incorrect password.')).toBeVisible();
  await page.getByLabel('Current password').fill(password);
  const deleted = page.waitForResponse(res => new URL(res.url()).pathname === '/api/account' && res.request().method() === 'DELETE');
  await confirm.click();
  expect((await deleted).status()).toBe(204);
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('bugnary.token') === null)).toBe(true);
});

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';
import { chromium, expect } from '@playwright/test';
import { extensionOrigin } from '../../apps/api/src/origins.js';
import { test as base } from './services.js';

const notice = 'Practice only. Do not use during live contests.';

const test = base.extend({
  signedInPanel: async ({ site, request }, use) => {
    const email = randomUUID() + '@example.org';
    const password = randomUUID();
    const registration = await request.post(site + '/api/auth/register', {
      data: { email, password, name: 'Manual tester' },
    });
    expect(registration.status()).toBe(201);

    // The fixture starts private services on random ports. Leave the user build untouched.
    const dir = resolve('build/test-extension');
    await build({
      root: 'apps/extension', logLevel: 'error', define: { __WEB__: JSON.stringify(site) },
      build: { outDir: dir },
    });
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true,
      args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
    });
    try {
      const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      expect(worker.url()).toBe(extensionOrigin + '/background.js');
      const behavior = await worker.evaluate(() => chrome.sidePanel.getPanelBehavior());
      expect(behavior.openPanelOnActionClick).toBe(true);
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 360, height: 780 });
      await panel.goto(extensionOrigin + '/index.html');
      await expect(panel.getByText(notice, { exact: true })).toBeVisible();
      await panel.getByLabel('Email').fill(email);
      await panel.getByLabel('Password').fill(password);
      await panel.getByRole('button', { name: 'Log in' }).click();
      await expect(panel.getByLabel('Solution')).toBeVisible();
      await expect(panel.getByText(notice, { exact: true })).toBeVisible();
      await use({ context, panel, email, password });
    } finally {
      await context.close();
    }
  },
});

test('manual extension submission opens the owner’s web debugger after login', async ({ site, signedInPanel }) => {
  const { context, panel, email, password } = signedInPanel;
  const source = await readFile(new URL('../samples/solution.cpp', import.meta.url), 'utf8');
  const posts = [];
  panel.on('request', req => {
    if (req.method() === 'POST') posts.push(req.url());
  });
  await panel.getByLabel('Solution').fill(source);
  await panel.getByLabel(/Input/).fill('[2,7,11,15]\n9');
  expect(posts).toEqual([]);
  const statuses = [];
  panel.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('42["session:status",'))
        statuses.push(JSON.parse(payload.slice(2))[1].status);
    });
  });
  await panel.getByRole('button', { name: 'Debug this' }).click();
  await expect(panel.getByRole('status')).toHaveText('Done', { timeout: 45000 });
  expect(statuses).toContain('done');
  expect(posts).toEqual(['http://localhost:' + process.env.PORT + '/api/sessions']);
  const opened = context.waitForEvent('page');
  await panel.getByRole('button', { name: 'Open debugger' }).click();
  const web = await opened;
  await web.waitForURL(site + '/sessions/*');
  expect(web.url().slice(site.length)).toMatch(/^\/sessions\/[a-f0-9]{24}$/);
  await web.getByLabel('Email address').fill(email);
  await web.getByLabel('Password', { exact: true }).fill(password);
  await web.getByRole('button', { name: 'Log in' }).click();
  await expect(web.getByText('25 events')).toBeVisible();
  await expect(web.locator('.source')).toContainText('class Solution');
  await panel.getByRole('button', { name: 'Log out' }).click();
  await expect(panel.getByLabel('Email')).toBeVisible();
});

test('manual Codeforces practice accepts multiple cases without reading a page', async ({ signedInPanel }) => {
  const { panel } = signedInPanel;
  const code = await readFile(new URL('../samples/codeforces_bug.cpp', import.meta.url), 'utf8');
  const posts = [];
  panel.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/sessions')) posts.push(request.postDataJSON());
  });
  await panel.getByLabel('Program format').selectOption('codeforces');
  await expect(panel.getByText(notice, { exact: true })).toBeVisible();
  await panel.getByLabel('Solution').fill(code);
  const input = '2\n2\n-2 -3\n3\n2 -1 5';
  await panel.getByLabel(/Input/).fill(input);
  expect(posts).toEqual([]);
  await panel.getByRole('button', { name: 'Debug this' }).click();
  await expect(panel.getByRole('status')).toHaveText('Done', { timeout: 45000 });
  expect(posts).toEqual([{ site: 'codeforces', code, input, language: 'C++17' }]);
  await expect(panel.getByRole('button', { name: 'Open debugger' })).toBeVisible();
});

test('panel reports unsupported signatures and bad arguments from the sandbox', async ({ signedInPanel }) => {
  const { panel } = signedInPanel;
  const debug = panel.getByRole('button', { name: 'Debug this' });
  await panel.getByLabel('Solution').fill('class Solution {\npublic: double f() { return 1; }\n};');
  await debug.click();
  await expect(panel.getByRole('status')).toHaveText('Unsupported code', { timeout: 45000 });
  await expect(panel.getByRole('alert')).toContainText('return type double at line 2');

  await panel.getByLabel('Solution').fill('class Solution { public: int f(int x) { return x; } };');
  await panel.getByLabel(/Input/).fill('oops');
  await debug.click();
  await expect(panel.getByRole('status')).toHaveText('Runtime error', { timeout: 45000 });
  await expect(panel.getByRole('alert')).toContainText('input error: argument 1 expected int');
});

test('offline submission keeps the draft and login expiry clears the stored token', async ({ signedInPanel }) => {
  const { panel } = signedInPanel;
  const source = 'class Solution { public: int f(int x) { return x; } };';
  await panel.getByLabel('Solution').fill(source);
  await panel.getByLabel(/Input/).fill('42');
  // Refuse the panel's connection without stopping the shared API process.
  await panel.route('**/api/sessions', route => route.abort('connectionrefused'), { times: 1 });
  await panel.getByRole('button', { name: 'Debug this' }).click();
  await expect(panel.getByRole('alert')).toContainText('Cannot reach the local API');
  await expect(panel.getByLabel('Solution')).toHaveValue(source);
  await expect(panel.getByLabel(/Input/)).toHaveValue('42');

  // Reload under a controlled browser clock so the restored JWT sets its normal timer.
  await panel.clock.install();
  await panel.reload();
  await expect(panel.getByLabel('Solution')).toBeVisible();
  await panel.clock.fastForward('01:01:00');
  await expect(panel.getByRole('alert')).toContainText('Session expired');
  await expect(panel.getByLabel('Email')).toBeVisible();
  await expect.poll(() => panel.evaluate(async () => !(await chrome.storage.session.get('token')).token)).toBe(true);
});

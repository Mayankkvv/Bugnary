import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';
import { chromium, expect } from '@playwright/test';
import { extensionOrigin } from '../../apps/api/src/origins.js';
import { test } from './services.js';

test('manual extension submission opens the owner’s web debugger after login', async ({ site, request }) => {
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
    await panel.getByLabel('Email').fill(email);
    await panel.getByLabel('Password').fill(password);
    await panel.getByRole('button', { name: 'Log in' }).click();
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
  } finally {
    await context.close();
  }
});

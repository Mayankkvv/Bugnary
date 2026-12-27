import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './build/playwright',
  workers: 1,
  timeout: 150000,
  expect: { timeout: 10000 },
  use: {
    channel: process.env.BUGNARY_BROWSER || 'chrome',
    viewport: { width: 1366, height: 768 },
  },
});

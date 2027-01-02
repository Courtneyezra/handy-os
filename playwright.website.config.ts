import { defineConfig } from '@playwright/test';

/** The website's visit counting, played in a real browser against the built site: `pnpm e2e:website-visits`. */
export default defineConfig({
  testDir: './tools/website-visits',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 60_000,
  globalTimeout: 600_000,
  retries: 0,
  reporter: [['list']],
  use: {
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined },
  },
});

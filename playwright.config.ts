import { defineConfig, devices } from '@playwright/test';
import { apiOrigin, webOrigin } from './tools/e2e/addresses';
export default defineConfig({
  testDir: './tools/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 2,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: webOrigin, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'iphone-webkit', use: { ...devices['iPhone 15'], browserName: 'webkit' } },
    {
      name: 'iphone-chromium',
      use: {
        ...devices['iPhone 15'],
        defaultBrowserType: 'chromium',
        browserName: 'chromium',
        launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined },
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx tools/e2e/server.ts',
      url: `${apiOrigin}/__e2e/fixture`,
      timeout: 180_000,
    },
    {
      command: 'pnpm exec vite --config tools/e2e/vite.config.ts',
      url: webOrigin,
      timeout: 60_000,
    },
  ],
});

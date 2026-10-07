import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tools/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 2,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'iphone-webkit', use: { ...devices['iPhone 15'], browserName: 'webkit' } },
    {
      name: 'iphone-chromium',
      use: {
        ...devices['iPhone 15'],
        defaultBrowserType: 'chromium',
        browserName: 'chromium',
        launchOptions: { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] },
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx tools/e2e/server.ts',
      url: 'http://127.0.0.1:4174/__e2e/fixture',
      timeout: 180_000,
    },
    {
      command: 'pnpm exec vite --config tools/e2e/vite.config.ts',
      url: 'http://127.0.0.1:4173',
      timeout: 60_000,
    },
  ],
});

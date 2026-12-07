import { defineConfig, devices } from '@playwright/test';
import { apiOrigin, productionOrigin, webOrigin } from './tools/e2e/addresses';
export default defineConfig({
  testDir: './tools/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 2,
  // Journeys take up to a minute in CI's WebKit; the visit journey, about 90 seconds, sets its own
  // limit. A stuck one fails at its own timeout with its name, and a stuck tap, wait or page load
  // fails sooner, naming its locator or address.
  timeout: 90_000,
  // The whole run takes about 9 minutes on CI's two-core runner, which leaves a slow runner room
  // here. The CI step's own limit sits above this one, so the run ends with its report.
  globalTimeout: 900_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: webOrigin,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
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
      timeout: 120_000,
    },
    {
      command: 'pnpm exec vite --config tools/e2e/vite.config.ts',
      url: webOrigin,
      timeout: 60_000,
    },
    {
      command:
        'pnpm exec vite build --config tools/e2e/vite.production.config.ts && pnpm exec vite preview --config tools/e2e/vite.production.config.ts',
      url: productionOrigin,
      timeout: 120_000,
    },
  ],
});

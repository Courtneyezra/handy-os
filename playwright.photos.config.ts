/**
 * `pnpm photos`: every screen of the app at computer and phone width, on the invented fixtures, with a
 * contrast list (tools/photos/README.md). Apart from the iPhone journeys: it photographs, and drives
 * nothing.
 */
import { defineConfig, devices } from '@playwright/test';
import { apiOrigin, webOrigin } from './tools/e2e/addresses';

const chromium = {
  ...devices['Desktop Chrome'],
  launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined },
};

export default defineConfig({
  testDir: './tools/photos',
  testMatch: '**/*.shoot.ts',
  outputDir: 'test-results/photos',
  workers: 1,
  timeout: 300_000,
  retries: 0,
  reporter: 'list',
  use: { baseURL: webOrigin, actionTimeout: 15_000, navigationTimeout: 30_000, reducedMotion: 'reduce' },
  projects: [
    { name: '1280', use: { ...chromium, viewport: { width: 1280, height: 800 } } },
    {
      name: '390',
      use: { ...chromium, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
  ],
  webServer: [
    {
      command: 'pnpm exec tsx tools/e2e/server.ts',
      url: `${apiOrigin}/__e2e/fixture`,
      timeout: 120_000,
    },
    { command: 'pnpm exec vite --config tools/e2e/vite.config.ts', url: webOrigin, timeout: 60_000 },
  ],
});

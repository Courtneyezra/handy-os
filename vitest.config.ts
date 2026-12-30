import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * The most workers a run may use, however it is started. Several working copies share one computer,
 * and four workers a run, each loading its own databases, overloaded it.
 */
export const MAX_WORKERS = 2;

export default defineConfig({
  plugins: [
    {
      name: 'handy-os:worker-cap',
      // Runs once Vitest has resolved `--maxWorkers` and `VITEST_MAX_WORKERS`, which both override
      // `maxWorkers` below; a lower value still applies.
      configureVitest({ vitest, project }) {
        for (const config of [vitest.config, project.config]) {
          if (!config.maxWorkers || config.maxWorkers > MAX_WORKERS) config.maxWorkers = MAX_WORKERS;
        }
      },
    },
  ],
  test: {
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    globalSetup: ['./tools/test-database-setup.ts'],
    env: {
      HANDY_TEST_DATABASE_SNAPSHOT: fileURLToPath(
        new URL('./node_modules/.cache/handy-os-test-database.tar.gz', import.meta.url),
      ),
    },
    maxWorkers: MAX_WORKERS,
    testTimeout: 30_000,
    // A file’s first real PostgreSQL database waits for the run’s server to start.
    hookTimeout: 180_000,
  },
});

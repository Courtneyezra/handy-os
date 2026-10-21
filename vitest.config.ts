import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    globalSetup: ['./tools/test-database-setup.ts'],
    env: {
      HANDY_TEST_DATABASE_SNAPSHOT: fileURLToPath(
        new URL('./node_modules/.cache/handy-os-test-database.tar.gz', import.meta.url),
      ),
    },
    // Each database test file loads a private Postgres from the current run’s migrated image.
    // A full run shares this machine with the other lanes, so keep concurrency low and allow a hook
    // time to start its database.
    // VITEST_MAX_WORKERS lowers or raises the bound for a loaded host.
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS) || 4,
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});

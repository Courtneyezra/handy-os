import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    // Each database test file boots its own embedded Postgres (PGlite); nothing is shared.
    // A full run shares this machine with the other lanes, so keep concurrency low and allow a hook
    // time to start its database.
    // VITEST_MAX_WORKERS lowers or raises the bound for a loaded host.
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS) || 4,
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});

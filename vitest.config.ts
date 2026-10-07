import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: 2,
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    maxWorkers: 2,
    // Each database test file boots its own embedded Postgres (PGlite); nothing is shared.
    // A full run shares this machine with the other lanes, so keep concurrency low and allow a hook
    // time to start its database.
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});

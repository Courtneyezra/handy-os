import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    // Each database test file boots its own embedded Postgres (PGlite); nothing is shared.
    // A full run shares this machine with the other lanes, so a hook can sit for a minute
    // before its database is up. The ceiling is only the failure point.
    // Bound concurrent embedded Postgres instances on shared development and CI hosts.
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,tools}/**/*.test.{ts,tsx}'],
    // Each database test file boots its own embedded Postgres (PGlite); nothing is shared.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

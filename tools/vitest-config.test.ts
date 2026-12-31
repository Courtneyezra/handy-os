/** A test run uses at most two workers, whichever way it asks for more. */
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { createVitest } from 'vitest/node';

const config = fileURLToPath(new URL('../vitest.config.ts', import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function workersFor(options: { maxWorkers?: number }): Promise<number[]> {
  const vitest = await createVitest('test', { config, watch: false, ...options });
  try {
    return [vitest.config.maxWorkers, ...vitest.projects.map((project) => project.config.maxWorkers)];
  } finally {
    await vitest.close();
  }
}

it('runs two workers by default', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', undefined);
  expect(await workersFor({})).toEqual([2, 2]);
});

it('caps a larger --maxWorkers at two', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', undefined);
  expect(await workersFor({ maxWorkers: 8 })).toEqual([2, 2]);
});

it('caps a larger VITEST_MAX_WORKERS at two', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '6');
  expect(await workersFor({})).toEqual([2, 2]);
});

it('keeps a lower bound', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '1');
  expect(await workersFor({ maxWorkers: 8 })).toEqual([1, 1]);
});

import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli';

afterEach(() => vi.unstubAllEnvs());

describe('pnpm evals:list', () => {
  it('refuses a production host before it lists anything', () => {
    vi.stubEnv('HANDY_HOST', 'production');
    expect(main([])).toBe(1);
  });

  it('the script exits when the host is production', () => {
    const run = spawnSync('pnpm', ['evals:list'], {
      env: { ...process.env, HANDY_HOST: 'production' },
      encoding: 'utf8',
    });
    expect(run.status).toBe(1);
    expect(`${run.stdout}\n${run.stderr}`).toMatch(/never production/);
  });
});

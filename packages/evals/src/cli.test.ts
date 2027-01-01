import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('pnpm evals:list', () => {
  it('lists the approved quote bench fixtures', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main([])).toBe(0);
    expect(
      log.mock.calls.some(([line]) => String(line).startsWith('quote fixture quote-unlisted-doorbell ')),
    ).toBe(true);
    log.mockRestore();
  });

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

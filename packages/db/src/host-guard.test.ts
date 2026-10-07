import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { guardHost } from './host-guard';

describe('drizzle-kit host guard', () => {
  it('allows the test host and refuses production', () => {
    expect(guardHost({ NODE_ENV: 'test' })).toBeNull();
    expect(guardHost({ HANDY_HOST: 'production' })).toMatch(/never production/);
  });

  it('the generate script stops before drizzle-kit on a production host', () => {
    const run = spawnSync('pnpm', ['--filter', '@handy-os/db', 'run', 'generate'], {
      env: { ...process.env, HANDY_HOST: 'production' },
      encoding: 'utf8',
    });
    expect(run.status).toBe(1);
    expect(`${run.stdout}\n${run.stderr}`).toMatch(/never production/);
  });
});

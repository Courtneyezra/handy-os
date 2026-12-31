/** The playground's rule that the bench's drain is the only stop (HAO-1858): the database library's own exit hooks never exist. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..', '..');

it('loads the embedded database without any signal or exit hook of its own', () => {
  const script = `
    const events = ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGBREAK', 'exit', 'beforeExit', 'uncaughtException', 'unhandledRejection'];
    const count = () => Object.fromEntries(events.map((e) => [e, process.listenerCount(e)]));
    const before = count();
    const { embeddedPostgres } = await import('./tools/bench/persist.ts');
    const Postgres = await embeddedPostgres();
    console.log(JSON.stringify({ before, after: count(), constructible: typeof Postgres === 'function' }));
  `;
  const out = JSON.parse(
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    }).trim(),
  ) as { before: Record<string, number>; after: Record<string, number>; constructible: boolean };
  expect(out.constructible).toBe(true);
  expect(out.after).toEqual(out.before);
});

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
    expect(existsSync(folder)).toBe(false);
  }
});

it('stops at once a database that exited before it was ready, instead of waiting for an exit that already happened', () => {
  const data = mkdtempSync(join(tmpdir(), 'persist-exited-'));
  folders.push(data);
  const script = `
    import { existsSync, readFileSync } from 'node:fs';
    import { join } from 'node:path';
    const { benchPostgres, stopStartingCluster } = await import('./tools/bench/persist.ts');
    const pidFile = join(process.env.BENCH_DATA_DIR, 'pg', 'postmaster.pid');
    const starting = benchPostgres('handy_bench').then(() => 'started', () => 'failed');
    // initdb and postgres's own start-up write a negative number here first; the server's is positive.
    const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').split('\\n')[0]) : 0);
    while (!(pid() > 0)) await new Promise((r) => setTimeout(r, 25));
    process.kill(pid(), 'SIGKILL');
    const outcome = await starting;
    const stopped = await Promise.race([
      stopStartingCluster().then(() => 'stopped'),
      new Promise((r) => setTimeout(() => r('hung'), 30000)),
    ]);
    console.log(JSON.stringify({ outcome, stopped }));
    process.exit(0);
  `;
  const out = JSON.parse(
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, BENCH_DATA_DIR: data },
    })
      .trim()
      .split('\n')
      .pop()!,
  ) as { outcome: string; stopped: string };
  expect(out).toEqual({ outcome: 'failed', stopped: 'stopped' });
}, 240_000);

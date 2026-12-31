/** The playground's rule that the bench's drain is the only stop (HAO-1858): the database library's own exit hooks never exist. */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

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

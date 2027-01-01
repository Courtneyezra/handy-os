/**
 * The API's pre-deploy migration on a real PostgreSQL server: lock waits between sessions are what
 * PGlite cannot host.
 *
 * Seen in production and on staging: the first deploy of a new table's guard migration
 * failed in `SELECT handy_apply_guards();` while the previous API and worker still served, and the
 * log said only the query layer's "Failed query". The next deploy of the same migrations passed.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { MIGRATIONS_FOLDER, realPostgres, type RealPostgres } from '@handy-os/db/testing';
import { reportMigrateFailure, runMigrationsRetrying } from './migrate';

let t: RealPostgres;
const folders: string[] = [];
beforeAll(async () => {
  t = await realPostgres();
}, 120_000);
afterAll(async () => {
  await t?.close();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The real migrations and one more after them, as a release carries it. The test database already
 * has the real ones, so the added one is the only one pending. Returns the folder and its journal
 * time, which the migrator records as the applied migration's `created_at`.
 */
async function releaseCarrying(tag: string, statement: string, after: number) {
  const folder = await mkdtemp(join(tmpdir(), 'handy-migrate-'));
  folders.push(folder);
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalFile = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalFile, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1)!;
  const when = last.when + after;
  journal.entries.push({ idx: last.idx + 1, version: last.version, when, tag, breakpoints: true });
  await writeFile(journalFile, JSON.stringify(journal));
  await writeFile(join(folder, `${tag}.sql`), statement);
  return { env: { HANDY_MIGRATIONS_DIR: folder }, when };
}

async function timesApplied(when: number): Promise<number> {
  const [row] = await t.admin<{ applied: number }>(
    'select count(*)::integer as applied from drizzle.__drizzle_migrations where created_at = $1',
    [when],
  );
  return row!.applied;
}

/** A transaction of its own, as the previous API's requests hold one while a release migrates. */
async function session() {
  const client = await t.pool.connect();
  await client.query('begin');
  const [{ pid }] = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows as [
    { pid: number },
  ];
  return {
    pid,
    run: async (statement: string) => {
      await client.query(statement);
    },
    commit: async () => {
      try {
        await client.query('commit');
      } finally {
        client.release();
      }
    },
  };
}

function polled(read: () => Promise<number>) {
  return expect.poll(read, { timeout: 20_000, interval: 25 }).toBeGreaterThan(0);
}

/** Resolves once some session waits on a lock the backend holds. */
const waitedOn = (pid: number) =>
  polled(
    async () =>
      (
        await t.admin<{ waiting: number }>(
          'select count(*)::integer as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
          [pid],
        )
      )[0]!.waiting,
  );

/** Resolves once the backend waits on a lock another holds. */
const waiting = (pid: number) =>
  polled(
    async () =>
      (
        await t.admin<{ blockers: number }>('select cardinality(pg_blocking_pids($1))::integer as blockers', [
          pid,
        ])
      )[0]!.blockers,
  );

function stubbedExit() {
  return vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
}

it('retries the pending migrations after the guard sweep loses a deadlock to live traffic, and applies them once', async () => {
  const release = await releaseCarrying('9001_guard_again', 'SELECT handy_apply_guards();', 1_000);
  const retries = vi.spyOn(console, 'warn').mockImplementation(() => {});

  // The sweep takes each table by name and holds it until the migration commits. A request that
  // read quotes and then reads businesses, which the sweep already holds, closes a cycle once the
  // sweep reaches quotes. `holder` stops the sweep at jobs until the request waits on businesses,
  // so the sweep is the session that finds the deadlock and the one PostgreSQL ends.
  const holder = await session();
  await holder.run('select 1 from jobs limit 1');
  const request = await session();
  await request.run("set local deadlock_timeout = '1min'");
  await request.run('select 1 from quotes limit 1');
  const migrating = runMigrationsRetrying(t.url, release.env, () => Promise.resolve());
  await waitedOn(holder.pid);
  const reading = request.run('select 1 from businesses limit 1');
  await waiting(request.pid);
  await holder.commit();
  await reading;
  await request.commit();
  await migrating;

  expect(retries.mock.calls.map(([line]) => String(line))).toEqual([
    expect.stringMatching(/40P01: deadlock detected.*retry 1 of 3/),
  ]);
  expect(await timesApplied(release.when)).toBe(1);
}, 60_000);

it('prints the database’s code and message when a migration fails for another reason, and exits at once', async () => {
  const release = await releaseCarrying(
    '9002_broken',
    'ALTER TABLE no_such_table ADD COLUMN note text;',
    2_000,
  );
  const retries = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = stubbedExit();

  await runMigrationsRetrying(t.url, release.env, () => Promise.resolve()).catch(reportMigrateFailure);

  expect(retries).not.toHaveBeenCalled();
  expect(exit.mock.calls).toEqual([[1]]);
  const log = printed.mock.calls.map(([line]) => String(line)).join('\n');
  expect(log).toContain('database error 42P01: relation "no_such_table" does not exist');
  expect(log).toContain('Failed query: ALTER TABLE no_such_table ADD COLUMN note text;');
  expect(log).not.toContain('params:');
  expect(log).not.toMatch(/postgres(?:ql)?:\/\//);
  expect(await timesApplied(release.when)).toBe(0);
});

// The step after the migrations backfills stored rows with the query's values as parameters. A data
// exception's message quotes the value it refused, which can be a person's words.
it('prints a data exception’s code without the value it quotes, and never the query’s values', async () => {
  const refused = await t.db.execute(sql`select ${'Ada Lovelace'}::integer`).catch((error: unknown) => error);
  const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = stubbedExit();

  reportMigrateFailure(refused);

  expect(exit.mock.calls).toEqual([[1]]);
  const log = printed.mock.calls.map(([line]) => String(line)).join('\n');
  expect(log).toContain('database error 22P02');
  expect(log).toContain('Failed query: select $1::integer');
  expect(log).not.toContain('Ada Lovelace');
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { Database } from './client';

interface JournalEntry {
  when: number;
  tag: string;
}

/**
 * The one row a single-row select answers. Both drivers answer `execute` with the rows under `rows`;
 * Drizzle's type leaves the shape open.
 */
async function onlyRow<T>(db: Pick<Database, 'execute'>, query: ReturnType<typeof sql>): Promise<T> {
  const [row] = ((await db.execute(query)) as unknown as { rows: T[] }).rows;
  if (!row) throw new Error('the database answered a single-row select with no row');
  return row;
}

/**
 * The newest migration in `folder` the database has not applied, by its tag, or null when it has
 * them all.
 *
 * This is Drizzle's own rule, so it agrees with what the migrator would do: a migration is applied
 * when its journal time is later than the newest one recorded in `drizzle.__drizzle_migrations`.
 * A database a newer release has migrated has nothing pending for an older build.
 */
export async function pendingMigration(
  db: Pick<Database, 'execute'>,
  folder: string,
): Promise<string | null> {
  const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: JournalEntry[];
  };
  const newest = journal.entries.reduce<JournalEntry | null>(
    (latest, entry) => (latest && latest.when >= entry.when ? latest : entry),
    null,
  );
  if (!newest) return null;
  const { recorded } = await onlyRow<{ recorded: boolean }>(
    db,
    sql`select to_regclass('drizzle.__drizzle_migrations') is not null as recorded`,
  );
  if (!recorded) return newest.tag;
  // `created_at` is a bigint: node-postgres reads it as a string.
  const { applied } = await onlyRow<{ applied: string | number | bigint | null }>(
    db,
    sql`select max(created_at) as applied from drizzle.__drizzle_migrations`,
  );
  return applied !== null && Number(applied) >= newest.when ? null : newest.tag;
}

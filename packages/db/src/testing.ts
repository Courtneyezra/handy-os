/**
 * Test databases and the synthetic seed. Nothing here is for production: the database is an embedded
 * Postgres (PGlite) that lives in memory, and every person in the seed is invented.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { refuseProductionHost } from '@handy-os/contracts';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Database } from './client';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import * as schema from './schema';

export { seedTestBusinesses, type SeededBusiness, type SeededBusinesses } from './seed';
export { FIXTURE_MATERIAL_SKUS, FIXTURE_SERVICE_SKUS, FIXTURE_SKUS, type SkuFixture } from './sku-fixtures';

export { MIGRATIONS_FOLDER };
export { realPostgres, type RealPostgres } from './real-postgres';

export interface TestDatabase {
  db: Database;
  /** Run SQL as the database's superuser, past row-level security: for asserting what is really there. */
  admin<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    params?: unknown[],
  ): Promise<T[]>;
  /** Apply any migration not yet in the journal. */
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/** A fresh in-memory Postgres with every migration applied. One per test file; nothing is shared. */
export async function createTestDatabase(): Promise<TestDatabase> {
  refuseProductionHost('the test database');
  const snapshot = process.env.HANDY_TEST_DATABASE_SNAPSHOT;
  const client = snapshot ? new PGlite({ loadDataDir: new Blob([await readFile(snapshot)]) }) : new PGlite();
  const pglite = drizzle(client, { schema });
  const run = () => migrate(pglite, { migrationsFolder: MIGRATIONS_FOLDER });
  if (!snapshot) await run();
  return {
    db: pglite,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await client.query<T>(query, params)).rows,
    migrate: run,
    close: () => client.close(),
  };
}

/** Capture a file's fixture once; restore its rows between tests without rebooting Postgres. */
export async function snapshotTestDatabase(database: TestDatabase): Promise<() => Promise<void>> {
  const snapshot = `test_fixture_${randomUUID().replaceAll('-', '')}`;
  await database.admin(`DO $$
    DECLARE t record;
    BEGIN
      CREATE SCHEMA ${snapshot};
      FOR t IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'queue') LOOP
        EXECUTE format('CREATE TABLE ${snapshot}.%I AS TABLE %I.%I',
          t.schemaname || '_' || t.tablename, t.schemaname, t.tablename);
      END LOOP;
    END $$`);
  // Compare full rows (including duplicates) and reload only changed tables: TRUNCATE rebuilds
  // every table and index even when a case touched only a handful of rows.
  // Only fixture restoration bypasses append-only/FK guards. SET LOCAL ends with this statement's
  // transaction, including on failure; every test runs with all production triggers enabled.
  return async () => {
    await database.admin(`DO $$
    DECLARE changed boolean; t record;
    BEGIN
      SET LOCAL session_replication_role = replica;
      FOR t IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'queue') LOOP
        EXECUTE format('SELECT EXISTS ((TABLE %I.%I EXCEPT ALL TABLE ${snapshot}.%I) UNION ALL (TABLE ${snapshot}.%I EXCEPT ALL TABLE %I.%I))',
          t.schemaname, t.tablename, t.schemaname || '_' || t.tablename,
          t.schemaname || '_' || t.tablename, t.schemaname, t.tablename) INTO changed;
        IF changed THEN
          EXECUTE format('DELETE FROM %I.%I', t.schemaname, t.tablename);
          EXECUTE format('INSERT INTO %I.%I OVERRIDING SYSTEM VALUE SELECT * FROM ${snapshot}.%I',
            t.schemaname, t.tablename, t.schemaname || '_' || t.tablename);
        END IF;
      END LOOP;
    END $$`);
  };
}

/**
 * Make the database refuse a table's inserts as a full disk does, inside the writer's own
 * transaction, until the returned call lifts it. `when` is a condition on `new`: the inserts of one
 * test, in a file whose database they all share.
 */
export async function refuseInserts(
  database: TestDatabase,
  table: string,
  when: string,
): Promise<() => Promise<void>> {
  const name = `test_refusal_${randomUUID().replaceAll('-', '')}`;
  await database.admin(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'could not extend file: No space left on device' USING ERRCODE = 'disk_full'; END $$`);
  await database.admin(
    `CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION ${name}()`,
  );
  return async () => {
    await database.admin(`DROP FUNCTION ${name}() CASCADE`);
  };
}

/**
 * Why a promise was rejected, as one string: the error's message and every cause under it. Drizzle
 * wraps the database's own error ("violates row-level security policy") as the cause of its
 * "Failed query", so a test that reads only the top message never sees the reason.
 */
export async function failure(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (thrown) {
    const messages: string[] = [];
    for (let e: unknown = thrown; e instanceof Error; e = e.cause) messages.push(`${e.name}: ${e.message}`);
    return messages.join('\n  caused by ');
  }
  throw new Error('expected the work to fail, and it succeeded');
}

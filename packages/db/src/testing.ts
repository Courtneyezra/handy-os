/**
 * Test databases and the synthetic seed. Nothing here is for production: the database is an embedded
 * Postgres (PGlite) that lives in memory, and every person in the seed is invented.
 */
import { randomUUID } from 'node:crypto';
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
  const client = new PGlite();
  const pglite = drizzle(client, { schema });
  const run = () => migrate(pglite, { migrationsFolder: MIGRATIONS_FOLDER });
  await run();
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
  // Only fixture restoration bypasses append-only/FK guards. SET LOCAL ends with this statement's
  // transaction, including on failure; every test runs with all production triggers enabled.
  return async () => {
    await database.admin(`DO $$
    DECLARE tables text; t record;
    BEGIN
      SELECT string_agg(format('%I.%I', schemaname, tablename), ', ')
        INTO tables FROM pg_tables WHERE schemaname IN ('public', 'queue');
      SET LOCAL session_replication_role = replica;
      EXECUTE 'TRUNCATE TABLE ' || tables || ' CASCADE';
      FOR t IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public', 'queue') LOOP
        EXECUTE format('INSERT INTO %I.%I OVERRIDING SYSTEM VALUE SELECT * FROM ${snapshot}.%I',
          t.schemaname, t.tablename, t.schemaname || '_' || t.tablename);
      END LOOP;
    END $$`);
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

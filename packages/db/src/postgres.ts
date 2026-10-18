import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { reportFailure } from '@handy-os/contracts';
import type { Database } from './client';
import { migrationsFolder } from './migrations-folder';
import { queueJobs } from './queue-schema';
import * as schema from './schema';

/** The statement that lets the login `withBusiness` switches from become `handy_app`. A second grant changes nothing. */
export const GRANT_APP_ROLE = 'GRANT handy_app TO CURRENT_USER';

export interface ProductionHandle {
  db: Database;
  /** The same pool, for a caller that needs the driver's own handle. */
  pool: Pool;
  close(): Promise<void>;
}

/**
 * A pool for the live database. The URL is the founder's, including `sslmode=require` on the direct
 * Neon host. The pool is not connected until the first query.
 */
export function openDatabase(databaseUrl: string): ProductionHandle {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  // The database may end an idle connection (Neon does on a restart or suspend). The pool drops that
  // client; with no listener the process would die on the event.
  pool.on('error', (error) => reportFailure({ about: 'database pool' }, error));
  const db = drizzle(pool, { schema: { ...schema, queueJobs } }) as unknown as Database;
  return { db, pool, close: () => pool.end() };
}

/**
 * A second, small pool to the same database for the durable workflow runtime's system schema
 * (TECHNICAL-DECISIONS.md 2): its own, so its listener and its polling never starve the queries of
 * the worker, and so each is closed on its own at shutdown.
 */
export function openSystemPool(databaseUrl: string, max = 5): Pool {
  const pool = new Pool({ connectionString: databaseUrl, max });
  pool.on('error', (error) => reportFailure({ about: 'workflow runtime pool' }, error));
  return pool;
}

/**
 * Apply migrations once, then grant the application role. A session advisory lock serializes Drizzle's migrator,
 * so this wants the direct Neon URL, not the pooled one. A database that is already migrated is left
 * as it is.
 */
export async function runMigrations(
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(hashtext('handy-os:migrations'))");
      await migrate(drizzle(client), { migrationsFolder: migrationsFolder(env) });
      await client.query(GRANT_APP_ROLE);
    } finally {
      // Closing the session also releases its advisory lock if migration failed.
      client.release(true);
    }
  } finally {
    await pool.end();
  }
}

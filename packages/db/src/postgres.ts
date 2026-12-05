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

/** The SSL modes pg 8 treats as `verify-full` and pg 9 gives libpq's weaker meanings. */
const PG8_VERIFY_FULL_ALIASES = new Set(['prefer', 'require', 'verify-ca']);

/**
 * The URL with its SSL mode named as pg 8 already reads it. pg 8 checks the server's certificate and
 * host name under `sslmode=require`, and warns at every start that pg 9 will give `require` libpq's
 * meaning, which checks neither. `verify-full` keeps both checks under either version. Only the
 * query changes, so the credentials pass through byte for byte. A URL that already asks for libpq's
 * meanings (`uselibpqcompat=true`) is left as written.
 */
function withSslModeAsRead(databaseUrl: string): string {
  const queryStart = databaseUrl.indexOf('?');
  if (queryStart === -1) return databaseUrl;
  const params = new URLSearchParams(databaseUrl.slice(queryStart + 1));
  // pg reads the last of a repeated parameter.
  const last = (name: string) => params.getAll(name).at(-1);
  if (last('uselibpqcompat') === 'true' || !PG8_VERIFY_FULL_ALIASES.has(last('sslmode') ?? '')) {
    return databaseUrl;
  }
  params.set('sslmode', 'verify-full');
  return `${databaseUrl.slice(0, queryStart)}?${params.toString()}`;
}

function poolFor(databaseUrl: string, max: number): Pool {
  return new Pool({ connectionString: withSslModeAsRead(databaseUrl), max });
}

/**
 * A pool for the live database. The URL is the founder's, including `sslmode=require` on the direct
 * Neon host, which the pool connects with as `verify-full`. The pool is not connected until the first
 * query.
 */
export function openDatabase(databaseUrl: string): ProductionHandle {
  const pool = poolFor(databaseUrl, 10);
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
  const pool = poolFor(databaseUrl, max);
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
  const pool = poolFor(databaseUrl, 1);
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

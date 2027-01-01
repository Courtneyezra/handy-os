import { randomUUID } from 'node:crypto';
import { Client, Pool, escapeIdentifier } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type Database } from '@handy-os/db';
import { runMigrations } from '@handy-os/db/production';

/** A playground database's name carries when it was made, since PostgreSQL keeps no creation time. */
const PREFIX = 'playground_';
/** A playground database this old belongs to a start that never got to drop it. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export const playgroundDatabaseName = (madeAt: number) =>
  `${PREFIX}${Math.floor(madeAt / 1000)}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;

/** The moment a playground database was made, read from its name; null for any other database. */
const madeAtOf = (name: string) => {
  const seconds = /^playground_(\d{10,})_[0-9a-f]{12}$/.exec(name)?.[1];
  return seconds === undefined ? null : Number(seconds) * 1000;
};

const dropStatement = (name: string) => `DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`;

/** On the server at `serverUrl`, drops every playground database made more than a day before `now`. */
export async function sweepPlaygroundDatabases(serverUrl: string, now: number) {
  const client = new Client({ connectionString: serverUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(
      "select datname from pg_database where datname like 'playground\\_%'",
    );
    for (const { datname } of rows) {
      const madeAt = madeAtOf(datname);
      if (madeAt !== null && now - madeAt > STALE_AFTER_MS) await client.query(dropStatement(datname));
    }
  } finally {
    await client.end();
  }
}

let cleanup: Promise<void> | null = null;
let owned: { serverUrl: string; name: string } | null = null;
/** Set once the drop starts: the server then ends the pools' connections, which is not a fault. */
let dropping = false;

/**
 * The one cleanup, for a normal stop and for any failure after the database exists: drop the database
 * this process made. The playground starts no database process, so there is nothing else to stop.
 */
export function cleanupPlayground(): Promise<void> {
  cleanup ??= (async () => {
    if (owned === null) return;
    dropping = true;
    const client = new Client({ connectionString: owned.serverUrl });
    await client.connect();
    try {
      await client.query(dropStatement(owned.name));
    } finally {
      await client.end();
    }
  })();
  return cleanup;
}

/**
 * The playground's database: one uniquely named database on the PostgreSQL server at `serverUrl`
 * (`BENCH_POSTGRES_URL`), migrated and dropped again on every exit. Each start first drops the
 * playground databases a day old or more that earlier starts left behind.
 */
export async function playgroundPostgres(serverUrl: string | undefined) {
  if (!serverUrl)
    throw new Error(
      'the playground needs BENCH_POSTGRES_URL: the address of a PostgreSQL server on this computer',
    );
  const host = new URL(serverUrl).hostname;
  if (!LOOPBACK.has(host))
    throw new Error(`the playground makes its database on a server on this computer only; ${host} was named`);
  await sweepPlaygroundDatabases(serverUrl, Date.now());
  const name = playgroundDatabaseName(Date.now());
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  // A failure after the database opens ends the process through here, beside the drain's own path.
  process.once('uncaughtException', (error) => {
    console.error(error);
    void cleanupPlayground().then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });
  owned = { serverUrl, name };
  try {
    const admin = new Client({ connectionString: serverUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${escapeIdentifier(name)}`);
    } finally {
      await admin.end();
    }
    console.log(`playground database: ${name}`);
    await runMigrations(url.href);
    const applicationPool = new Pool({ connectionString: url.href, max: 10 });
    const pool = new Pool({ connectionString: url.href, max: 3 });
    for (const each of [applicationPool, pool])
      each.on('error', (error: Error & { code?: string }) => {
        if (dropping && error.code === '57P01') return;
        throw error;
      });
    return {
      url: url.href,
      db: drizzle(applicationPool, { schema }) as unknown as Database,
      admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
        (await pool.query<T>(query, params)).rows,
      close: async () => {
        await Promise.all([applicationPool.end(), pool.end()]);
        await cleanupPlayground();
      },
    };
  } catch (error) {
    await cleanupPlayground();
    throw error;
  }
}

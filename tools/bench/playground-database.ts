import { randomUUID } from 'node:crypto';
import { Client, Pool, escapeIdentifier } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type Database } from '@handy-os/db';

/**
 * The migrated template database the bench server holds (the same name the test run's server gives
 * its template). A new database is cloned from it, so the playground runs no migration: the
 * migrations create a cluster role, which belongs to the server and not to one playground.
 */
export const TEMPLATE = 'handy_template';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MARKER_TABLE = 'playground_owner';

/** The address a connection really reached, read from the driver after it connects. */
const reached = (client: Client) =>
  (client as unknown as { connection: { stream: { remoteAddress?: string } } }).connection.stream
    .remoteAddress;

/**
 * Connects to `url` and refuses unless the driver's own resolved host, and the address its socket
 * reached, are this computer's loopback and the host the URL names: a `host` in the URL's query or a
 * name that resolves elsewhere does not pass for the bench server.
 */
export async function connectToBenchServer(url: string) {
  const named = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const client = new Client({ connectionString: url });
  const host = (client as unknown as { host?: string }).host ?? '';
  if (!(LOOPBACK.has(host) || host === 'localhost') || host !== named)
    throw new Error(
      `the playground makes its database on a server on this computer only; the driver resolved ${host || 'no host'} for ${named}`,
    );
  await client.connect();
  const address = reached(client) ?? '';
  if (!LOOPBACK.has(address)) {
    await client.end();
    throw new Error(
      `the playground makes its database on a server on this computer only; the connection reached ${address}`,
    );
  }
  return client;
}

const databaseUrl = (serverUrl: string, name: string) => {
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.href;
};

/**
 * Drops `name` on the bench server only if this run owns it: its marker row holds `runId`, or this
 * process began to make it and was stopped before the marker was written. Another run's database, and any
 * database with no marker that this process did not make, is left alone.
 */
export async function dropPlaygroundDatabase(
  serverUrl: string,
  name: string,
  runId: string,
  madeHere: boolean,
): Promise<'dropped' | 'left'> {
  let marker: string | null = null;
  const inside = await connectToBenchServer(databaseUrl(serverUrl, name)).catch(() => null);
  if (inside) {
    try {
      marker =
        (await inside.query(`select run_id from ${MARKER_TABLE}`).catch(() => ({ rows: [] }))).rows[0]
          ?.run_id ?? null;
    } finally {
      await inside.end();
    }
  }
  if (marker !== runId && !(marker === null && madeHere)) return 'left';
  const admin = await connectToBenchServer(serverUrl);
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
  return 'dropped';
}

let cleanup: Promise<void> | null = null;
let owned: { serverUrl: string; name: string; runId: string } | null = null;
let made = false;
let creating: Promise<unknown> = Promise.resolve();
/** Set once the drop starts: the server then ends the pools' connections, which is not a fault. */
let dropping = false;

/**
 * The one cleanup, for a normal stop and for any failure after the database may exist: drop the
 * database this run owns. The playground starts no database process, so there is nothing else to stop.
 */
export function cleanupPlayground(): Promise<void> {
  cleanup ??= (async () => {
    await creating.catch(() => undefined);
    if (owned === null) return;
    dropping = true;
    await dropPlaygroundDatabase(owned.serverUrl, owned.name, owned.runId, made);
  })();
  return cleanup;
}

/**
 * A stop signal during the start, before the server has its own handler: wait for a create in flight,
 * drop the database, and exit. Once the server's handler exists it owns the stop and this does nothing.
 */
const stopDuringStart = (signal: 'SIGINT' | 'SIGTERM') => {
  if (process.listenerCount(signal) > 1) return;
  void cleanupPlayground().then(
    () => process.exit(signal === 'SIGINT' ? 130 : 143),
    () => process.exit(1),
  );
};

/**
 * The playground's database: one database with a random name on the bench server at `serverUrl`
 * (`BENCH_POSTGRES_URL`), cloned from its migrated template, marked as this run's, and dropped on every
 * exit. The stop handlers are installed before the database is created.
 */
export async function playgroundPostgres(serverUrl: string | undefined) {
  if (!serverUrl)
    throw new Error(
      'the playground needs BENCH_POSTGRES_URL: the address of the bench PostgreSQL server on this computer',
    );
  process.on('SIGINT', stopDuringStart);
  process.on('SIGTERM', stopDuringStart);
  // A failure after the database opens ends the process through here, beside the drain's own path.
  process.once('uncaughtException', (error) => {
    console.error(error);
    void cleanupPlayground().then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });
  const runId = randomUUID();
  const name = `playground_${randomUUID().replaceAll('-', '')}`;
  owned = { serverUrl, name, runId };
  try {
    creating = (async () => {
      const admin = await connectToBenchServer(serverUrl);
      try {
        // Set before the statement: a stop or a crash after the server made it and before this process heard
        // the answer still leaves a database this process owns.
        made = true;
        await admin.query(`CREATE DATABASE ${escapeIdentifier(name)} TEMPLATE ${escapeIdentifier(TEMPLATE)}`);
      } finally {
        await admin.end();
      }
      const inside = await connectToBenchServer(databaseUrl(serverUrl, name));
      try {
        await inside.query(`create table ${MARKER_TABLE} (run_id text primary key)`);
        await inside.query(`insert into ${MARKER_TABLE} (run_id) values ($1)`, [runId]);
      } finally {
        await inside.end();
      }
    })();
    await creating;
    console.log(`playground database: ${name}`);
    const url = databaseUrl(serverUrl, name);
    const applicationPool = new Pool({ connectionString: url, max: 10 });
    const pool = new Pool({ connectionString: url, max: 3 });
    for (const each of [applicationPool, pool])
      each.on('error', (error: Error & { code?: string }) => {
        if (dropping && error.code === '57P01') return;
        throw error;
      });
    return {
      url,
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

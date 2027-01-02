/**
 * A disposable real PostgreSQL database with the production migrations applied, for the tests
 * PGlite cannot host: lock contention between sessions, and the durable workflow runtime, which
 * needs `pg`, advisory locks and LISTEN/NOTIFY. No shared database, no Docker daemon, no
 * credentials: the packaged binaries supply the server, on loopback, with data under the ignored
 * `eval-results/postgres/`.
 *
 * Inside a test run, every file's database is cloned from a migrated template on the run's one
 * server (`tools/test-postgres.ts`), and dropped when the file closes it. Anywhere else, as in
 * the evaluation harness, each database gets a cluster of its own, stopped and removed on close.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { Client, escapeIdentifier, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { refuseProductionHost } from '@handy-os/contracts';
import type { Database } from './client';
import { runMigrations } from './production';
import * as schema from './schema';
import type { TestDatabase } from './testing';

export interface RealPostgres extends TestDatabase {
  /** The connection string, for a runtime that opens its own pool. */
  url: string;
  /** A pool of the application's own login, for a runtime that takes one. */
  pool: Pool;
}

/**
 * Where a test file asks for the run's one server, set by the runner's global setup. Its answer is
 * the server's maintenance-database address and the template to clone.
 */
export const RUN_POSTGRES = 'HANDY_TEST_POSTGRES';

/**
 * How many ports one start tries. The helper probes a free port and closes it before the server
 * binds it, so another cluster starting at the same moment, or an outbound connection, can take it
 * in between; the server then exits before it is ready.
 */
export const START_ATTEMPTS = 5;
/** The server's last log lines a failed start carries: its FATAL line and what led to it. */
const LOG_LINES_KEPT = 30;
/** What PostgreSQL logs, under the English messages the package forces, when its port is taken. */
const PORT_TAKEN = 'could not create any TCP/IP sockets';
const PASSWORD = 'fixture-only';
/** Where a cluster's data folder goes unless its starter names another. */
const dataRootHere = () => join(process.cwd(), 'eval-results', 'postgres');

/** A loopback port nothing listens on at the moment of asking. */
export function freeLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No private Postgres port'));
      server.close(() => resolve(address.port));
    });
  });
}

/** The test run's database when inside one; otherwise a cluster of its own. */
export async function realPostgres(databaseName = 'handy_test'): Promise<RealPostgres> {
  refuseProductionHost('the real test Postgres');
  const run = process.env[RUN_POSTGRES];
  return run ? cloneRunDatabase(run, databaseName) : startPostgres(databaseName);
}

/**
 * A new cluster holding one migrated database, stopped and removed on close.
 * @param choosePort where each start attempt's port comes from; a test passes a port another
 * listener holds.
 */
export async function startPostgres(
  databaseName = 'handy_test',
  choosePort: () => Promise<number> = freeLoopbackPort,
): Promise<RealPostgres> {
  refuseProductionHost('the real test Postgres');
  const cluster = await startCluster(choosePort, dataRootHere());
  try {
    await onServer(cluster.url('postgres'), `CREATE DATABASE ${escapeIdentifier(databaseName)}`);
    await runMigrations(cluster.url(databaseName));
    return connect(cluster.url(databaseName), cluster.stop);
  } catch (error) {
    await cluster.stop();
    throw error;
  }
}

export interface RunPostgres {
  /** The maintenance database's address, from which each file's database is created. */
  url: string;
  template: string;
  stop(): Promise<void>;
}

/**
 * The test run's one server: a cluster with a migrated template database and nothing connected to
 * it, since PostgreSQL clones only a database no session is using.
 */
export async function startRunPostgres(dataRoot = dataRootHere()): Promise<RunPostgres> {
  refuseProductionHost('the real test Postgres');
  const template = 'handy_template';
  // A disposable server: losing its data in a crash loses nothing, and skipping flushes spares the
  // shared disk.
  const cluster = await startCluster(freeLoopbackPort, dataRoot, [
    '-c',
    'fsync=off',
    '-c',
    'full_page_writes=off',
  ]);
  try {
    const url = cluster.url('postgres');
    await onServer(url, `CREATE DATABASE ${template}`);
    await runMigrations(cluster.url(template));
    await onServer(url, `ALTER DATABASE ${template} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`);
    return { url, template, stop: cluster.stop };
  } catch (error) {
    await cluster.stop();
    throw error;
  }
}

async function cloneRunDatabase(run: string, prefix: string): Promise<RealPostgres> {
  const answer = await fetch(run);
  if (!answer.ok) throw new Error(`The test run’s Postgres did not start: ${await answer.text()}`);
  const server = (await answer.json()) as { url: string; template: string };
  // Two files may ask for the same name; each gets its own database.
  const name = `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const quoted = escapeIdentifier(name);
  await onServer(server.url, `CREATE DATABASE ${quoted} TEMPLATE ${escapeIdentifier(server.template)}`);
  const url = new URL(server.url);
  url.pathname = `/${encodeURIComponent(name)}`;
  // FORCE ends any session the file left open, so the database cannot outlive it.
  return connect(url.href, () => onServer(server.url, `DROP DATABASE ${quoted} WITH (FORCE)`));
}

async function onServer(url: string, query: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}

/** The database's pools, and a close that ends them and then releases the database. */
function connect(url: string, release: () => Promise<void>): RealPostgres {
  const applicationPool = new Pool({ connectionString: url, max: 10 });
  const pool = new Pool({ connectionString: url, max: 3 });
  let stopping = false;
  const disconnected: Promise<void>[] = [];
  for (const ownedPool of [applicationPool, pool]) {
    ownedPool.on('error', (error: Error & { code?: string }) => {
      if (stopping && error.code === '57P01') return;
      throw error;
    });
    ownedPool.on('connect', (client) => {
      disconnected.push(new Promise<void>((resolve) => client.once('end', resolve)));
    });
  }
  return {
    url,
    pool: applicationPool,
    db: drizzle(applicationPool, { schema }) as unknown as Database,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await pool.query<T>(query, params)).rows,
    migrate: () => runMigrations(url),
    close: async () => {
      await Promise.all([applicationPool.end(), pool.end()]);
      // Pool.end() can resolve after removing clients but before their sockets close.
      await Promise.all(disconnected);
      stopping = true;
      await release();
    },
  };
}

interface Cluster {
  url(database: string): string;
  /** Stops the server and removes its data. */
  stop(): Promise<void>;
}

async function startCluster(
  choosePort: () => Promise<number>,
  dataRoot: string,
  flags: string[] = [],
): Promise<Cluster> {
  await mkdir(dataRoot, { recursive: true });
  const dir = await mkdtemp(join(dataRoot, 'cluster-'));
  // Loaded only here: on import the package hooks `beforeExit` to call `process.exit(0)`, which
  // would turn a failed run into a passing one in any process that merely imports this module, as
  // the test runner's global setup does.
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  // One instance moves to a new port rather than a new instance per attempt: the package stops
  // every instance it ever made when the process exits, and stopping one whose server already
  // exited waits for an exit event that never comes.
  class Server extends EmbeddedPostgres {
    listenOn(port: number) {
      this.options.port = port;
    }
  }
  // The package rejects a start whose server exits early with no reason, so the server's own log
  // is the only record of why.
  const log: string[] = [];
  const record = (message: unknown) => {
    log.push(
      ...String(message)
        .split('\n')
        .filter((line) => line.trim() !== ''),
    );
    log.splice(0, log.length - LOG_LINES_KEPT);
  };
  const pg = new Server({
    databaseDir: dir,
    user: 'postgres',
    password: PASSWORD,
    persistent: true,
    createPostgresUser: false,
    // handy_apply_guards() alters every table in one transaction, so the locks it holds grow with
    // the table count; the default of 64 per transaction ran out ("out of shared memory", 53200)
    // once the schema passed its ceiling.
    postgresFlags: [
      '-h',
      '127.0.0.1',
      '-c',
      'unix_socket_directories=',
      '-c',
      'max_locks_per_transaction=512',
      ...flags,
    ],
    onLog: record,
    onError: record,
  });
  let started = false;
  const stop = async () => {
    if (started) await pg.stop();
    await rm(dir, { recursive: true, force: true });
  };
  try {
    await pg.initialise().catch((reason: unknown) => {
      throw startFailure('set up its data directory', reason, log);
    });
    for (let attempt = 1; ; attempt++) {
      const port = await choosePort();
      pg.listenOn(port);
      log.length = 0;
      try {
        await pg.start();
        started = true;
        return { url: (database) => `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/${database}`, stop };
      } catch (reason) {
        if (attempt < START_ATTEMPTS && log.some((line) => line.includes(PORT_TAKEN))) continue;
        throw startFailure(`start on port ${port} (attempt ${attempt} of ${START_ATTEMPTS})`, reason, log);
      }
    }
  } catch (error) {
    await stop();
    throw error;
  }
}

function startFailure(step: string, reason: unknown, log: readonly string[]): Error {
  const why =
    reason instanceof Error
      ? reason.message
      : reason === undefined
        ? 'the server exited before it was ready'
        : String(reason);
  const said = log.length ? `Its last log lines:\n${log.join('\n')}` : 'It logged nothing.';
  return new Error(`The test Postgres could not ${step}: ${why}\n${said}`, { cause: reason });
}

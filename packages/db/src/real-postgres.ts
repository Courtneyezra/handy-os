/**
 * A disposable real PostgreSQL cluster on loopback, with the production migrations applied, for the
 * tests PGlite cannot host: lock contention between sessions, and the durable workflow runtime,
 * which needs `pg`, advisory locks and LISTEN/NOTIFY. Data lives under the ignored
 * `eval-results/postgres/`; the cluster is stopped and removed when the test closes it. No shared
 * database, no Docker daemon, no credentials: the packaged binaries supply the server.
 */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { Pool } from 'pg';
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
  /** Stop the disposable server during a probe, then restart the same data directory. No concurrent queries. */
  whileStopped<T>(probe: () => Promise<T>): Promise<T>;
}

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

/**
 * @param choosePort where each start attempt's port comes from; a test passes a port another
 * listener holds.
 */
export async function realPostgres(
  databaseName = 'handy_test',
  choosePort: () => Promise<number> = freeLoopbackPort,
): Promise<RealPostgres> {
  refuseProductionHost('the real test Postgres');
  const base = join(process.cwd(), 'eval-results', 'postgres');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'cluster-'));
  // Loaded only here: on import the package hooks `beforeExit` to call `process.exit(0)`, which
  // would turn a failed run into a passing one in any process that merely imports this module, as
  // the test runner's global setup does.
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  // One instance moves to a new port rather than a new instance per attempt: the package stops
  // every instance it ever made when the process exits, and stopping one whose server already
  // exited waits for an exit event that never comes.
  class Cluster extends EmbeddedPostgres {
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
  const pg = new Cluster({
    databaseDir: dir,
    user: 'postgres',
    password: 'fixture-only',
    persistent: true,
    createPostgresUser: false,
    postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='],
    onLog: record,
    onError: record,
  });
  let started = false;
  let port = 0;
  try {
    await pg.initialise().catch((reason: unknown) => {
      throw startFailure('set up its data directory', reason, log);
    });
    for (let attempt = 1; !started; attempt++) {
      port = await choosePort();
      pg.listenOn(port);
      log.length = 0;
      try {
        await pg.start();
        started = true;
      } catch (reason) {
        if (attempt < START_ATTEMPTS && log.some((line) => line.includes(PORT_TAKEN))) continue;
        throw startFailure(`start on port ${port} (attempt ${attempt} of ${START_ATTEMPTS})`, reason, log);
      }
    }
    await pg.createDatabase(databaseName);
    const url = `postgres://postgres:fixture-only@127.0.0.1:${port}/${databaseName}`;
    await runMigrations(url);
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
    const restart = async () => {
      log.length = 0;
      try {
        await pg.start();
        started = true;
      } catch (reason) {
        throw startFailure('restart its data directory', reason, log);
      } finally {
        stopping = false;
      }
    };
    return {
      url,
      pool: applicationPool,
      db: drizzle(applicationPool, { schema }) as unknown as Database,
      admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
        (await pool.query<T>(query, params)).rows,
      migrate: () => runMigrations(url),
      async whileStopped<T>(probe: () => Promise<T>) {
        stopping = true;
        await pg.stop();
        started = false;
        try {
          await Promise.all(disconnected);
          return await probe();
        } finally {
          await restart();
        }
      },
      close: async () => {
        await Promise.all([applicationPool.end(), pool.end()]);
        // Pool.end() can resolve after removing clients but before their sockets close.
        await Promise.all(disconnected);
        stopping = true;
        if (started) await pg.stop();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (started) await pg.stop();
    await rm(dir, { recursive: true, force: true });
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

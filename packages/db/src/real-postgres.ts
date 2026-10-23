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
}

export async function realPostgres(databaseName = 'handy_test'): Promise<RealPostgres> {
  refuseProductionHost('the real test Postgres');
  const base = join(process.cwd(), 'eval-results', 'postgres');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'cluster-'));
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No private Postgres port'));
      server.close(() => resolve(address.port));
    });
  });
  // Loaded only here: on import the package hooks `beforeExit` to call `process.exit(0)`, which
  // would turn a failed run into a passing one in any process that merely imports this module, as
  // the test runner's global setup does.
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: 'postgres',
    password: 'fixture-only',
    persistent: true,
    createPostgresUser: false,
    postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='],
    onLog: () => {},
    onError: () => {},
  });
  let started = false;
  try {
    await pg.initialise();
    await pg.start();
    started = true;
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
        await pg.stop();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (started) await pg.stop();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

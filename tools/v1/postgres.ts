/** Disposable real PostgreSQL cluster with a private pool, used only by contention tests. */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type Database } from '@handy-os/db';
import { runMigrations } from '@handy-os/db/production';
import type { TestDatabase } from '@handy-os/db/testing';

export async function realPostgres(): Promise<TestDatabase> {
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
    await pg.createDatabase('handy_contention');
    const url = `postgres://postgres:fixture-only@127.0.0.1:${port}/handy_contention`;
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

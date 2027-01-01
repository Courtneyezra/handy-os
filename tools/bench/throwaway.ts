import type { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type Database } from '@handy-os/db';
import { runMigrations } from '@handy-os/db/production';

const PASSWORD = 'fixture-only';
/** How long a database process gets to exit once asked, before its folder is left in place and the stop fails. */
const EXIT_WAIT_MS = 30_000;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No private Postgres port'));
      server.close(() => resolve(address.port));
    });
  });

/**
 * The embedded database library starts initdb and postgres through `child_process.spawn`. This one
 * spawns them in a process group of their own, so a terminal's Ctrl-C reaches only the server and
 * postgres is not cut off while the drain still answers requests, and it keeps each handle in
 * `globalThis.__benchSpawned` so that this process can stop exactly the children it started.
 */
const SPAWN =
  'data:text/javascript,' +
  encodeURIComponent(
    "import cp from 'node:child_process'; export const exec = cp.exec; export const spawn = (command, args, options) => { const child = cp.spawn(command, args, { ...options, detached: true }); (globalThis.__benchSpawned ??= []).push(child); return child; };",
  );
const held = () => ((globalThis as { __benchSpawned?: ChildProcess[] }).__benchSpawned ??= []);

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** Asks one held child to stop and waits for its exit; false when the exit is not seen in time. */
const stopChild = (child: ChildProcess) =>
  new Promise<boolean>((resolve) => {
    if (child.pid === undefined || exited(child)) return resolve(true);
    const timer = setTimeout(() => resolve(false), EXIT_WAIT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
    child.kill('SIGINT');
  });

let folder: string | null = null;
let cleanup: Promise<void> | null = null;
/** Set once the cleanup starts: postgres then ends the pools' connections, which is not a fault. */
let stoppingAll = false;

/**
 * The one cleanup, for a normal stop and for any failure after the folder exists: stop the children this
 * process started and still holds, wait for each to exit, and only then delete the folder. If an exit
 * is not confirmed the folder stays, its path is logged and the call rejects.
 */
export function cleanupPlayground(): Promise<void> {
  cleanup ??= (async () => {
    if (folder === null) return;
    stoppingAll = true;
    const owned = folder;
    const confirmed = await Promise.all(held().map(stopChild));
    if (!confirmed.every(Boolean)) {
      console.error(`playground: a database process did not exit; ${owned} was left in place`);
      throw new Error(`a database process did not exit; ${owned} was left in place`);
    }
    await rm(owned, { recursive: true, force: true });
  })();
  return cleanup;
}

/**
 * The playground's own throwaway database: a private cluster under `<BENCH_OUT_DIR>/postgres`, created
 * before initdb starts so that a half-initialised folder is still cleaned up, and removed after its
 * processes have exited.
 */
export async function playgroundPostgres(databaseName: string) {
  const root = join(process.env.BENCH_OUT_DIR ?? join(process.cwd(), 'eval-results'), 'postgres');
  await mkdir(root, { recursive: true });
  folder = await mkdtemp(join(root, 'cluster-'));
  // A failure after the database opens ends the process through here, beside the drain's own path.
  process.once('uncaughtException', (error) => {
    console.error(error);
    void cleanupPlayground().then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });
  try {
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'child_process' && context.parentURL?.includes('/embedded-postgres/'))
          return { url: SPAWN, shortCircuit: true };
        return next(specifier, context);
      },
    });
    let EmbeddedPostgres;
    try {
      EmbeddedPostgres = (await import('embedded-postgres')).default;
    } finally {
      hooks.deregister();
    }
    const port = await freePort();
    const pg = new EmbeddedPostgres({
      databaseDir: folder,
      port,
      user: 'postgres',
      password: PASSWORD,
      persistent: true,
      createPostgresUser: false,
      postgresFlags: ['-h', '127.0.0.1', '-c', 'unix_socket_directories='],
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase(databaseName);
    const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/${databaseName}`;
    await runMigrations(url);
    const applicationPool = new Pool({ connectionString: url, max: 10 });
    const pool = new Pool({ connectionString: url, max: 3 });
    for (const owned of [applicationPool, pool])
      owned.on('error', (error: Error & { code?: string }) => {
        if (stoppingAll && error.code === '57P01') return;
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

/**
 * Local messaging bench (scratch): opt-in persistence, `BENCH_PERSIST=1`, so a restart keeps the
 * captain's test conversations. Everything lives under the ignored `eval-results/bench-data/`:
 *   pg/        the PostgreSQL cluster: reused when present, migrated on every start, never removed
 *   objects/   the object store's files (customers' photos and videos, the desk's uploads)
 *   chat.json  what the chat page shows (its customers and both sides of each thread) and the
 *              seeded business, so a restart re-seeds nothing
 * Without the flag the bench is as before: a fresh cluster each start, removed on stop.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type Database } from '@handy-os/db';
import { runMigrations } from '@handy-os/db/production';
import { memoryObjectStore, type MemoryObjectStore } from '@handy-os/money';

export const PERSIST = process.env.BENCH_PERSIST === '1';
export const DATA_DIR = process.env.BENCH_DATA_DIR ?? join(process.cwd(), 'eval-results', 'bench-data');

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

type Cluster = { stop: () => Promise<unknown> };
let starting: { pg: Cluster; startup: Promise<unknown> } | undefined;

/**
 * The library's `stop` waits for the child's `exit` event, which never comes again once postgres has
 * already exited (killed, or crashed before it was ready), so an exited child is not asked to stop.
 */
const stopCluster = async (pg: Cluster) => {
  // The library keeps its child in a private field; only its exit state is read.
  const child = (pg as { process?: { exitCode: number | null; signalCode: string | null } }).process;
  if (child && (child.exitCode !== null || child.signalCode !== null)) return;
  await pg.stop();
};
let abandoned = false;
/**
 * Stops the cluster `benchPostgres` has begun and not yet returned: what is mid-start finishes or fails,
 * the server is stopped and has exited when this returns, and nothing starts after it.
 */
export const stopStartingCluster = async () => {
  abandoned = true;
  const cluster = starting;
  starting = undefined;
  await cluster?.startup.catch(() => undefined);
  await (cluster ? stopCluster(cluster.pg).catch(() => undefined) : undefined);
};

/**
 * The embedded PostgreSQL class, loaded so that the bench's drain is the only thing that stops a cluster.
 * Two swaps apply to this one import. The package's exit-hook library becomes a no-op: on load it hooks
 * SIGHUP, SIGINT and SIGTERM to stop its clusters and exit, beside the drain. And the package's
 * `child_process` spawns every process detached, in its own process group: a terminal's Ctrl-C reaches
 * only node, so postgres is not cut off while the drain is still answering requests, and the drain
 * stops it itself.
 */
export async function embeddedPostgres() {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'async-exit-hook')
        return { url: 'data:text/javascript,export default () => {}', shortCircuit: true };
      if (specifier === 'child_process' && context.parentURL?.includes('/embedded-postgres/'))
        return { url: DETACHED_SPAWN, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try {
    return (await import('embedded-postgres')).default;
  } finally {
    hooks.deregister();
  }
}

const DETACHED_SPAWN =
  'data:text/javascript,' +
  encodeURIComponent(
    "import cp from 'node:child_process'; export const exec = cp.exec; export const spawn = (command, args, options) => cp.spawn(command, args, { ...options, detached: true });",
  );

/** As `realPostgres` (@handy-os/db/testing), on a cluster that outlives the process. */
export async function benchPostgres(databaseName: string) {
  const dir = join(DATA_DIR, 'pg');
  const fresh = !existsSync(join(dir, 'PG_VERSION'));
  mkdirSync(DATA_DIR, { recursive: true });
  const port = await freePort();
  const EmbeddedPostgres = await embeddedPostgres();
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
  const startup = (async () => {
    if (fresh) await pg.initialise();
    if (abandoned) throw new Error('stopped before the database started');
    await pg.start();
    // A kept folder normally has the database already; one left by a launch that stopped early may not.
    // A real fault shows at the migrations that follow.
    if (fresh) await pg.createDatabase(databaseName);
    else await pg.createDatabase(databaseName).catch(() => undefined);
  })();
  starting = { pg, startup };
  await startup;
  const url = `postgres://postgres:fixture-only@127.0.0.1:${port}/${databaseName}`;
  // Main moves between restarts: its new migrations apply to the kept database.
  await runMigrations(url);
  starting = undefined;
  const applicationPool = new Pool({ connectionString: url, max: 10 });
  const pool = new Pool({ connectionString: url, max: 3 });
  let stopping = false;
  for (const owned of [applicationPool, pool])
    owned.on('error', (error: Error & { code?: string }) => {
      if (stopping && error.code === '57P01') return;
      throw error;
    });
  return {
    fresh,
    url,
    db: drizzle(applicationPool, { schema }) as unknown as Database,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await pool.query<T>(query, params)).rows,
    close: async () => {
      stopping = true;
      await Promise.all([applicationPool.end(), pool.end()]);
      await stopCluster(pg);
    },
  };
}

const keyFile = (dir: string, key: string) => join(dir, encodeURIComponent(key));

/** The memory object store, with every object also kept as a file and loaded back on start. */
export async function persistentObjectStore(): Promise<MemoryObjectStore> {
  const dir = join(DATA_DIR, 'objects');
  mkdirSync(dir, { recursive: true });
  const store = memoryObjectStore({ durability: 'stored' });
  const save = (key: string, bytes: Uint8Array, contentType: string) => {
    writeFileSync(keyFile(dir, key), bytes);
    writeFileSync(`${keyFile(dir, key)}.type`, contentType);
  };
  for (const name of readdirSync(dir).filter((n) => !n.endsWith('.type'))) {
    const type = existsSync(join(dir, `${name}.type`)) ? readFileSync(join(dir, `${name}.type`), 'utf8') : '';
    await store.put(decodeURIComponent(name), new Uint8Array(readFileSync(join(dir, name))), type);
  }
  const grants = new Map<string, string>();
  return {
    ...store,
    durability: store.durability,
    async signUpload(input) {
      const signed = await store.signUpload(input);
      grants.set(signed.url.split('/').pop()!, input.storageKey);
      return signed;
    },
    async put(key, bytes, contentType) {
      await store.put(key, bytes, contentType);
      save(key, bytes, contentType);
    },
    async receive(grant, bytes, contentType) {
      const ok = await store.receive(grant, bytes, contentType);
      const key = grants.get(grant);
      if (ok && key) save(key, bytes, contentType);
      return ok;
    },
    async delete(key) {
      await store.delete(key);
      rmSync(keyFile(dir, key), { force: true });
      rmSync(`${keyFile(dir, key)}.type`, { force: true });
    },
  };
}

/** The chat page's own record and the seeded business, kept as one JSON file. */
export function chatFile<T>() {
  const file = join(DATA_DIR, 'chat.json');
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    load: (): T | null =>
      PERSIST && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null,
    /** Written a moment after the last change, and at once on stop. */
    save: (state: () => T, now = false) => {
      if (!PERSIST) return;
      clearTimeout(timer);
      const write = () => {
        mkdirSync(DATA_DIR, { recursive: true });
        writeFileSync(file, JSON.stringify(state()));
      };
      if (now) write();
      else timer = setTimeout(write, 300);
    },
  };
}

/** What customers attached, by Twilio media id: a map that is also kept as files when persisting. */
export function uploadsMap() {
  const dir = join(DATA_DIR, 'uploads');
  const map = new Map<string, { bytes: Uint8Array; contentType: string }>();
  if (PERSIST && existsSync(dir))
    for (const name of readdirSync(dir).filter((n) => !n.endsWith('.type')))
      map.set(name, {
        bytes: new Uint8Array(readFileSync(join(dir, name))),
        contentType: existsSync(join(dir, `${name}.type`))
          ? readFileSync(join(dir, `${name}.type`), 'utf8')
          : '',
      });
  const set = map.set.bind(map);
  map.set = (key, value) => {
    if (PERSIST) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, key), value.bytes);
      writeFileSync(join(dir, `${key}.type`), value.contentType);
    }
    return set(key, value);
  };
  return map;
}

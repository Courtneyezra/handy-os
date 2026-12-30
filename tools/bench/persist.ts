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
import { createServer } from 'node:net';
import type { ChildProcess } from 'node:child_process';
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

/** As `realPostgres` (@handy-os/db/testing), on a cluster that outlives the process. */
export async function benchPostgres(databaseName: string) {
  const dir = join(DATA_DIR, 'pg');
  const fresh = !existsSync(join(dir, 'PG_VERSION'));
  mkdirSync(DATA_DIR, { recursive: true });
  const port = await freePort();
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
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase(databaseName);
  const url = `postgres://postgres:fixture-only@127.0.0.1:${port}/${databaseName}`;
  // Main moves between restarts: its new migrations apply to the kept database.
  await runMigrations(url);
  const applicationPool = new Pool({ connectionString: url, max: 10 });
  const pool = new Pool({ connectionString: url, max: 3 });
  let stopping = false;
  for (const owned of [applicationPool, pool])
    owned.on('error', (error: Error & { code?: string }) => {
      if (stopping && error.code === '57P01') return;
      throw error;
    });
  // embedded-postgres keeps its child in a private field; the child is the only handle that proves a
  // process is ours to signal.
  const child = () => (pg as unknown as { process?: ChildProcess }).process;
  return {
    fresh,
    url,
    /** The database process this start spawned. */
    owned: {
      get pid() {
        return child()?.pid;
      },
      running: () => !!child() && child()!.exitCode === null && child()!.signalCode === null,
      kill: (signal: NodeJS.Signals) => child()?.kill(signal) ?? false,
      dir,
    },
    db: drizzle(applicationPool, { schema }) as unknown as Database,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await pool.query<T>(query, params)).rows,
    close: async () => {
      stopping = true;
      await Promise.all([applicationPool.end(), pool.end()]);
      await pg.stop();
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

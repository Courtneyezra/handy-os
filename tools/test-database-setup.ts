/**
 * Migrate once per run; each test file loads its own database with all production guards intact.
 * A file that needs a real PostgreSQL gets a database on the run's one server (`./test-postgres`).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_FOLDER } from '@handy-os/db/testing';
import type { TestProject } from 'vitest/node';
import { serveRunPostgres } from './test-postgres';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const path = project.config.env.HANDY_TEST_DATABASE_SNAPSHOT as string;
  const client = new PGlite();
  try {
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const snapshot = await client.dumpDataDir();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, new Uint8Array(await snapshot.arrayBuffer()));
  } finally {
    await client.close();
  }
  return serveRunPostgres();
}

/** Migrate once per run; each test file loads its own database with all production guards intact. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_FOLDER } from '@handy-os/db/testing';
import type { TestProject } from 'vitest/node';

export default async function setup(project: TestProject): Promise<void> {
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
}

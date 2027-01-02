/**
 * Intent (HAO-876 Part 4 review): the later-day column upgrades a database that already holds team
 * parts without touching them, and the build still serving keeps inserting parts that name no later day.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from './testing';

let t: TestDatabase;
beforeEach(async () => {
  t = await createTestDatabase();
  await seedTestBusinesses(t.db);
}, 300_000);
afterEach(() => t.close());

it('adds the later day to a populated table with no rewrite of a row, and the column takes no value from an old writer', async () => {
  // Step the schema back to what the serving build has, with the seed's part in it.
  await t.admin('ALTER TABLE job_parts DROP CONSTRAINT job_parts_day_check');
  await t.admin('ALTER TABLE job_parts DROP COLUMN partner_day');
  const before = await t.admin('SELECT id, day FROM job_parts ORDER BY id');
  expect(before.length).toBeGreaterThan(0);

  // A rewrite of the row without an event would fail at commit, as every domain change does.
  const migration = readFileSync(new URL('../migrations/0208_job_part_day.sql', import.meta.url), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) await t.admin(statement);

  expect(await t.admin('SELECT id, day, partner_day FROM job_parts ORDER BY id')).toEqual(
    before.map((row) => ({ ...row, partner_day: null })),
  );
  expect(
    await t.admin(
      `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'job_parts' AND column_name = 'partner_day'`,
    ),
  ).toEqual([{ is_nullable: 'YES' }]);
});

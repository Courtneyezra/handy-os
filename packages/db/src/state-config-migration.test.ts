import { readFileSync } from 'node:fs';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations-folder';

it('upgrades main with existing contractor rate-card events without narrowing existing vocabularies', async () => {
  const db = new PGlite();
  try {
    const journal = JSON.parse(readFileSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`, 'utf8')) as {
      entries: { tag: string }[];
    };
    const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
    const boundary = journal.entries.findIndex((entry) => entry.tag === '0059_thread_hold');
    expect(boundary).toBeGreaterThan(0);
    const apply = async (index: number) => {
      await db.exec('BEGIN');
      for (const statement of migrations[index]!.sql) await db.exec(statement);
      await db.exec('COMMIT');
    };
    for (let index = 0; index < boundary; index++) await apply(index);
    const constraints = async () =>
      (
        await db.query<{ conname: string; definition: string }>(`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname IN ('events_subject_table_check', 'jobs_stage_check')
    `)
      ).rows;
    const before = await constraints();
    await db.exec(`BEGIN;
      INSERT INTO businesses (id, slug, trading_name, is_test) VALUES
        ('00000000-0000-4000-8000-000000000001', 'migration-fixture', 'Invented Migration Business', true);
      INSERT INTO events (business_id, type, schema_version, actor, subject_table, subject_id, payload, idempotency_key) VALUES
        ('00000000-0000-4000-8000-000000000001', 'business.created', 1, 'system:test', 'businesses', '00000000-0000-4000-8000-000000000001', '{}', 'fixture-business'),
        ('00000000-0000-4000-8000-000000000001', 'contractor.rate_card_set', 1, 'system:test', 'contractor_rate_cards', '00000000-0000-4000-8000-000000000002', '{"partyId":"00000000-0000-4000-8000-000000000003","hourlyPence":4000,"minimumChargePence":0,"materialsMarkupBps":1000}', 'fixture-rate-card');
      COMMIT;`);
    const values = (definition: string) => [...definition.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    for (let index = boundary; index < migrations.length; index++) {
      await apply(index);
      const after = await constraints();
      for (const constraint of before) {
        const rebuilt = after.find((row) => row.conname === constraint.conname)!;
        expect(values(rebuilt.definition)).toEqual(expect.arrayContaining(values(constraint.definition)));
      }
    }
    expect(
      (await db.query("SELECT type, subject_table FROM events WHERE idempotency_key = 'fixture-rate-card'"))
        .rows,
    ).toEqual([{ type: 'contractor.rate_card_set', subject_table: 'contractor_rate_cards' }]);
  } finally {
    await db.close();
  }
}, 120_000);

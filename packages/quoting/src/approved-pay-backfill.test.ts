import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { schema, withBusiness } from '@handy-os/db';
import { MIGRATIONS_FOLDER, seedTestBusinesses, type SeededBusinesses } from '@handy-os/db/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadQuoteForJob } from './quotes';
import { payOf } from './pay';
import { recordImportedQuote } from './price-writer';
import { systemActor } from '@handy-os/contracts';

const client = new PGlite();
const db = drizzle(client, { schema });
let seeded: SeededBusinesses;

// Database startup and the full migration history use the setup hook's loaded-host budget.
beforeAll(async () => {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seeded = await seedTestBusinesses(db);
});
afterAll(() => client.close());

it('backfills pre-launch approvals once by business and freezes their displayed pay', async () => {
  const migration = await readFile(
    new URL('../../db/migrations/0040_prelaunch_approved_pay.sql', import.meta.url),
    'utf8',
  );
  for (const [business, share] of [
    [seeded.first, 61],
    [seeded.second, 73],
  ] as const) {
    await client.exec(
      'ALTER TABLE settings DISABLE TRIGGER require_event; ALTER TABLE quote_versions DISABLE TRIGGER require_event;',
    );
    await client.query(
      `INSERT INTO settings (business_id, key, value, changed_by)
      VALUES ($1, 'pricing.handyman_labour_share_percent', $2::jsonb, 'system:test')`,
      [business.businessId, JSON.stringify(share)],
    );
    await client.query(
      `UPDATE quote_versions SET status = 'approved', approved_by = $2,
      approved_at = now(), pricing = '{}'::jsonb WHERE business_id = $1`,
      [business.businessId, `party:${business.parties.contractor}`],
    );
    await client.exec(
      'ALTER TABLE settings ENABLE TRIGGER require_event; ALTER TABLE quote_versions ENABLE TRIGGER require_event;',
    );
  }
  await client.exec(`BEGIN; ${migration} COMMIT;`);
  const first = await withBusiness(db, seeded.first, (scope) => loadQuoteForJob(scope, seeded.first.jobId));
  const second = await withBusiness(db, seeded.second, (scope) =>
    loadQuoteForJob(scope, seeded.second.jobId),
  );
  expect(first!.current!.pricing).toEqual({ handymanLabourSharePercent: 61 });
  expect(second!.current!.pricing).toEqual({ handymanLabourSharePercent: 73 });
  expect(payOf(first!.current!, 99)).toBe(payOf(first!.current!, 1));
  expect(() => payOf({ ...first!.current!, pricing: {} }, 61)).toThrow('snapshot');
  expect(() => payOf({ ...first!.current!, pricing: { handymanLabourSharePercent: 63.5 } }, 61)).toThrow(
    TypeError,
  );
  const before = await client.query('SELECT count(*)::int AS n FROM events');
  await expect(
    withBusiness(db, seeded.first, (scope) =>
      recordImportedQuote(scope, {
        jobId: seeded.first.jobId,
        sourceKey: 'fractional-share',
        standing: 'approved',
        approvedByPartyId: seeded.first.parties.operator,
        agreedLabourSharePercent: 63.5,
        lines: [
          {
            description: 'Synthetic work',
            category: 'other',
            minutes: 60,
            labourPence: 1000,
            materialsPence: 0,
          },
        ],
        depositPence: 0,
        by: systemActor('test'),
      }),
    ),
  ).rejects.toThrow('agreed labour share');
  expect((await client.query('SELECT count(*)::int AS n FROM events')).rows).toEqual(before.rows);

  await client.exec(`BEGIN; ALTER TABLE settings DISABLE TRIGGER require_event;
    UPDATE settings SET value = '22'::jsonb WHERE key = 'pricing.handyman_labour_share_percent';
    ALTER TABLE settings ENABLE TRIGGER require_event; ${migration} COMMIT;`);
  const unchanged = await withBusiness(db, seeded.first, (scope) =>
    loadQuoteForJob(scope, seeded.first.jobId),
  );
  expect(unchanged!.current!.pricing).toEqual(first!.current!.pricing);
  const guards = await client.query<{ tgenabled: string }>(
    "SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'quote_versions'::regclass AND tgname = 'require_event'",
  );
  expect(guards.rows).toEqual([{ tgenabled: 'O' }]);
});

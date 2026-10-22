/**
 * The weekly Screwfix import on the queue: one job on the clock for the next run day however many
 * workers start; the handler imports through the configured search and puts the next run on the
 * clock; with no `APIFY_TOKEN` it scrapes nothing and stops. The search is a recorded fake: no
 * network, no live scrape.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { systemActor } from '@handy-os/contracts';
import { setMaterialsSetting } from '@handy-os/quoting';
import { and, eq, like } from 'drizzle-orm';
import { materialsImportRun, MATERIALS_IMPORT_DEDUPE, scheduleMaterialsImport } from './materials-import';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setMaterialsSetting(
      scope,
      'seedKeywords',
      [{ category: 'plumbing_minor', group: 'small_plumbing', keyword: 'ptfe tape' }],
      systemActor('test'),
    ),
  );
}, 180_000);
afterAll(() => t.close());

const queued = (businessId: string) =>
  t.admin<{ dedupe_key: string; run_at: string }>(
    `select dedupe_key, run_at::text from queue.jobs where business_id = $1 and type = 'materials.import' order by run_at`,
    [businessId],
  );

it('puts one import on the clock for the next run day, however many workers start', async () => {
  const now = new Date('2026-10-16T09:00:00Z');
  const one = await scheduleMaterialsImport(t.db, seeded.first, now);
  const two = await scheduleMaterialsImport(t.db, seeded.first, new Date('2026-10-21T09:00:00Z'));
  expect(one).toEqual({ runOn: '2026-10-22', enqueued: true });
  expect(two).toEqual({ runOn: '2026-10-22', enqueued: false });
  const rows = await queued(seeded.first.businessId);
  expect(rows.map((row) => row.dedupe_key)).toEqual([MATERIALS_IMPORT_DEDUPE('2026-10-22')]);
  expect(rows[0]!.run_at.startsWith('2026-10-22 03:00')).toBe(true);
});

it('without APIFY_TOKEN the run scrapes nothing and puts nothing more on the clock', async () => {
  const outcome = await materialsImportRun(t.db, seeded.second, new Date('2026-10-22T03:00:00Z'), null);
  expect(outcome).toEqual({ outcome: 'not_configured' });
  expect(await queued(seeded.second.businessId)).toEqual([]);
});

it('imports through the search and schedules the next run', async () => {
  const asked: string[] = [];
  const search = (keyword: string) => {
    asked.push(keyword);
    return Promise.resolve([
      {
        item_id: '1357E',
        productTitle: 'Example PTFE Tape 12m',
        price: 1.2,
        price_ex_vat: 1,
        currency: 'GBP',
      },
    ]);
  };
  const outcome = await materialsImportRun(t.db, seeded.first, new Date('2026-10-22T03:00:00Z'), search);
  expect(asked).toEqual(['ptfe tape']);
  expect(outcome).toMatchObject({
    outcome: 'ran',
    next: '2026-10-29',
    result: { outcome: 'completed', added: 1 },
  });
  expect((await queued(seeded.first.businessId)).map((row) => row.dedupe_key)).toContain(
    MATERIALS_IMPORT_DEDUPE('2026-10-29'),
  );
  const rows = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select({ code: schema.skus.code, unitCostPence: schema.skus.unitCostPence })
      .from(schema.skus)
      .where(and(eq(schema.skus.businessId, scope.businessId), like(schema.skus.code, 'SFX-%'))),
  );
  expect(rows).toEqual([{ code: 'SFX-1357E', unitCostPence: 100 }]);
});

it('commits no import or next run after losing its claim', async () => {
  const before = await queued(seeded.second.businessId);
  const importsBefore = await withBusiness(t.db, seeded.second, (scope) =>
    scope.tx.select().from(schema.materialImports),
  );
  await expect(
    materialsImportRun(t.db, seeded.second, new Date('2026-10-26T03:00:00Z'), async () => [], {
      assertCurrent: async () => {
        throw new Error('lost claim');
      },
    }),
  ).rejects.toThrow('lost claim');
  expect(await queued(seeded.second.businessId)).toEqual(before);
  expect(
    await withBusiness(t.db, seeded.second, (scope) => scope.tx.select().from(schema.materialImports)),
  ).toEqual(importsBefore);
});

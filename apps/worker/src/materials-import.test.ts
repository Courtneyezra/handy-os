/**
 * The weekly Screwfix import on the queue: one job on the clock for the next run day however many
 * workers start; the day's first slice puts the next run on the clock, and each slice enqueues the
 * next until the crawl is read in; with no `APIFY_TOKEN` it scrapes nothing and stops. Apify is a
 * recorded fake: no network, no live scrape.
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
import { setMaterialsSetting, type ScrewfixApify } from '@handy-os/quoting';
import { and, eq, like } from 'drizzle-orm';
import { materialsImportRun, MATERIALS_IMPORT_DEDUPE, scheduleMaterialsImport } from './materials-import';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
      await setMaterialsSetting(
        scope,
        'screwfixCategories',
        [{ path: 'screws-nails-fixings/wall-plugs/cat840026', group: 'fixings', category: 'general_fixing' }],
        systemActor('test'),
      );
      await setMaterialsSetting(
        scope,
        'seedKeywords',
        [{ category: 'plumbing_minor', group: 'small_plumbing', keyword: 'ptfe tape' }],
        systemActor('test'),
      );
    });
}, 180_000);
afterAll(() => t.close());

const queued = (businessId: string) =>
  t.admin<{ dedupe_key: string; run_at: string }>(
    `select dedupe_key, (run_at at time zone 'UTC')::text as run_at from queue.jobs where business_id = $1 and type = 'materials.import' order by run_at`,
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

/** Apify replayed: one invented item per actor run, a run that has ended by the time it is asked. */
function recordedApify(): ScrewfixApify & { asked: string[] } {
  const asked: string[] = [];
  const item = (id: string, name: string) => ({
    item_id: id,
    productTitle: name,
    price: 1.2,
    price_ex_vat: 1,
    currency: 'GBP',
  });
  return {
    asked,
    start: async (target) => {
      const key = 'categoryPath' in target ? target.categoryPath : target.keyword;
      asked.push(key);
      return { runId: key, datasetId: key };
    },
    run: async () => ({ state: 'succeeded', status: 'SUCCEEDED' }),
    items: async (datasetId, offset) =>
      offset > 0
        ? []
        : [
            datasetId === 'ptfe tape'
              ? item('1357E', 'Example PTFE Tape 12m')
              : item('2468W', 'Example Wall Plugs Pack of 100'),
          ],
  };
}

it('crawls slice by slice, each enqueuing the next, and puts the next run on the clock first', async () => {
  const apify = recordedApify();
  const runOn = '2026-10-22';
  const now = new Date(`${runOn}T03:00:00Z`);
  const first = await materialsImportRun(t.db, seeded.first, now, apify, undefined, {
    supplier: 'screwfix',
    runOn,
  });
  expect(first).toMatchObject({ outcome: 'ran', next: '2026-10-29' });
  const keys = (await queued(seeded.first.businessId)).map((row) => row.dedupe_key);
  expect(keys).toContain(MATERIALS_IMPORT_DEDUPE('2026-10-29'));
  // The rest of the crawl, slice by slice, as the queue would run what each slice enqueued.
  let slice = 0;
  let outcome = first;
  while (outcome.outcome === 'ran' && outcome.result.againInMs !== null) {
    slice += 1;
    expect((await queued(seeded.first.businessId)).map((row) => row.dedupe_key)).toContain(
      MATERIALS_IMPORT_DEDUPE(runOn, slice),
    );
    outcome = await materialsImportRun(t.db, seeded.first, now, apify, undefined, {
      supplier: 'screwfix',
      runOn,
      slice,
    });
    expect(outcome).toMatchObject({ outcome: 'ran', next: null });
  }
  expect(outcome).toMatchObject({ outcome: 'ran', result: { outcome: 'completed', added: 2 } });
  expect(apify.asked).toEqual(['screws-nails-fixings/wall-plugs/cat840026', 'ptfe tape']);
  const rows = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select({
        code: schema.skus.code,
        unitCostPence: schema.skus.unitCostPence,
        unitLabel: schema.skus.unitLabel,
      })
      .from(schema.skus)
      .where(and(eq(schema.skus.businessId, scope.businessId), like(schema.skus.code, 'SFX-%'))),
  );
  expect(rows.sort((a, b) => a.code.localeCompare(b.code))).toEqual([
    { code: 'SFX-1357E', unitCostPence: 100, unitLabel: null },
    { code: 'SFX-2468W', unitCostPence: 100, unitLabel: 'pack of 100' },
  ]);
});

it('commits no import or next run after losing its claim', async () => {
  const before = await queued(seeded.second.businessId);
  const importsBefore = await withBusiness(t.db, seeded.second, (scope) =>
    scope.tx.select().from(schema.materialImports),
  );
  await expect(
    materialsImportRun(t.db, seeded.second, new Date('2026-10-26T03:00:00Z'), recordedApify(), {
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

/**
 * The materials database: the Screwfix import through Apify (replayed from recorded answers, never a
 * live scrape), a merchant's trade price list, the run's record and its events, the settings, and
 * what the quote agent's `materials_catalogue` is shown. An embedded Postgres; no network.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq, like } from 'drizzle-orm';
import { materialsCatalogue } from '../agent-reads';
import { supplierSkuCode } from './catalogue-import';
import { importTradePriceList, nextMaterialsImportOn, runScrewfixImport } from './imports';
import {
  createScrewfixApifySearch,
  normaliseScrewfixItem,
  screwfixSearchFromEnv,
  ScrewfixSearchError,
  type ScrewfixSearch,
} from './screwfix-apify';
import {
  DEFAULT_MATERIALS_SETTINGS,
  DEFAULT_SEED_KEYWORDS,
  DEFAULT_SOURCING,
  loadMaterialsSettings,
  resolveMaterialsSettings,
  setMaterialsSetting,
} from './settings';
import { parseCsv, poundsToPence, readTradePriceList, TradePriceListError } from './trade-price-list';
import silicone from './fixtures/apify-screwfix-silicone-sealant.json' with { type: 'json' };
import tapCartridge from './fixtures/apify-screwfix-tap-cartridge.json' with { type: 'json' };

const TEST = systemActor('test');
const RECORDED: Record<string, unknown[]> = {
  [silicone.keyword]: silicone.response,
  [tapCartridge.keyword]: tapCartridge.response,
};

/** A search that answers from the recordings and notes what it was asked. */
function recordedSearch(answers = RECORDED): ScrewfixSearch & { asked: string[] } {
  const asked: string[] = [];
  const search = (keyword: string) => {
    asked.push(keyword);
    const found = answers[keyword];
    return found
      ? Promise.resolve(structuredClone(found))
      : Promise.reject(new ScrewfixSearchError('Apify answered 500'));
  };
  return Object.assign(search, { asked });
}

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setMaterialsSetting(
      scope,
      'seedKeywords',
      [
        { category: 'silicone_sealant', group: 'sealants', keyword: 'silicone sealant' },
        { category: 'plumbing_minor', group: 'small_plumbing', keyword: 'tap cartridge' },
        { category: 'fencing', group: 'timber', keyword: 'fence panel' },
      ],
      TEST,
    ),
  );
});
afterAll(() => t.close());

const importedSkus = (business: { businessId: string }) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.skus)
      .where(and(eq(schema.skus.businessId, scope.businessId), like(schema.skus.code, 'SFX-%'))),
  );

describe('the materials settings', () => {
  it('default to the captain’s split, weekly, hidden after 30 days', () => {
    expect(DEFAULT_MATERIALS_SETTINGS).toMatchObject({ repriceIntervalDays: 7, staleAfterDays: 30 });
    expect(DEFAULT_SOURCING).toMatchObject({
      timber: 'merchant',
      sheet: 'merchant',
      plasterboard: 'merchant',
      aggregates: 'merchant',
      bulk_paint: 'merchant',
      fixings: 'screwfix',
      fittings: 'screwfix',
      sealants: 'screwfix',
      small_electrical: 'screwfix',
      small_plumbing: 'screwfix',
    });
  });

  it('ignore a stored row that is not a valid value, and say so', () => {
    const { settings, ignored } = resolveMaterialsSettings({
      'materials.stale_after_days': 14,
      'materials.reprice_interval_days': 0,
      'materials.sourcing': { timber: 'screwfix' },
      'materials.unknown': true,
    });
    expect(settings.staleAfterDays).toBe(14);
    expect(settings.repriceIntervalDays).toBe(7);
    expect(settings.sourcing).toEqual(DEFAULT_SOURCING);
    expect(ignored).toEqual(['materials.reprice_interval_days', 'materials.sourcing', 'materials.unknown']);
  });

  it('ship a seed keyword list for every job category but other', () => {
    const categories = new Set(DEFAULT_SEED_KEYWORDS.map((k) => k.category));
    expect(categories.size).toBe(23);
    expect(categories.has('other')).toBe(false);
    expect(DEFAULT_SEED_KEYWORDS.some((k) => DEFAULT_SOURCING[k.group] === 'merchant')).toBe(true);
  });
});

describe('the Screwfix search through Apify', () => {
  it('posts the keyword to the actor with the token in the header, never the URL', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const search = createScrewfixApifySearch({
      token: 'apify_test_token',
      fetch: (url, init) => {
        calls.push({ url: String(url), init: init! });
        return Promise.resolve(Response.json(silicone.response));
      },
    });
    const items = await search('silicone sealant', 12);
    expect(items).toHaveLength(silicone.response.length);
    expect(calls[0]!.url).toBe(
      'https://api.apify.com/v2/acts/sian.agency~screwfix-product-scraper/run-sync-get-dataset-items',
    );
    expect(calls[0]!.url).not.toContain('apify_test_token');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer apify_test_token');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      keywords: ['silicone sealant'],
      scrapeMode: 'overview',
      maxResults: 12,
    });
  });

  it('fails a refused or unreadable answer without the token in the error', async () => {
    const refused = createScrewfixApifySearch({
      token: 'apify_test_token',
      fetch: () => Promise.resolve(new Response('no', { status: 401 })),
    });
    const error = await refused('x', 1).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(ScrewfixSearchError);
    expect(error?.message).toBe('Apify answered 401');
    const notAList = createScrewfixApifySearch({
      token: 't',
      fetch: () => Promise.resolve(Response.json({ error: 'x' })),
    });
    await expect(notAList('x', 1)).rejects.toThrow('no item list');
  });

  it('is off without APIFY_TOKEN', () => {
    expect(screwfixSearchFromEnv({})).toBeNull();
    expect(screwfixSearchFromEnv({ APIFY_TOKEN: '  ' })).toBeNull();
    expect(screwfixSearchFromEnv({ APIFY_TOKEN: 'apify_test_token' })).toBeTypeOf('function');
  });

  it('takes the trade cost ex VAT, and leaves out an item it cannot price', () => {
    const skipped = {};
    const seed = { category: 'silicone_sealant', group: 'sealants', keyword: 'silicone sealant' } as const;
    const products = silicone.response.map((raw) => normaliseScrewfixItem(raw, seed, skipped));
    expect(products[0]).toMatchObject({
      supplier: 'screwfix',
      supplierItemNumber: '1234A',
      unitCostPence: 499,
      priceIncVatPence: 599,
      category: 'silicone_sealant',
      group: 'sealants',
      supplierUrl: 'https://www.screwfix.com/p/example-1234a',
    });
    expect(products.filter(Boolean)).toHaveLength(3);
    expect(skipped).toEqual({ no_item_number: 1, no_trade_price: 1 });
  });
});

describe('the weekly Screwfix import', () => {
  const firstRun = new Date('2026-10-04T03:00:00Z');

  it('searches only the keywords routed to Screwfix and adds what comes back to the price list', async () => {
    const search = recordedSearch();
    const result = await runScrewfixImport(t.db, seeded.first, { search, now: firstRun });
    expect(search.asked).toEqual(['silicone sealant', 'tap cartridge']);
    expect(result).toMatchObject({
      outcome: 'completed',
      added: 4,
      priced: 0,
      keywords: 2,
      failedKeywords: 0,
    });
    // The sealant found again under the tap keyword is the same item: the first keyword's category wins.
    expect(result.skippedBy).toEqual({ no_item_number: 1, no_trade_price: 1, duplicate: 1 });

    const rows = await importedSkus(seeded.first);
    expect(rows.map((r) => r.code).sort()).toEqual(['SFX-1234A', 'SFX-1234B', 'SFX-2468D', 'SFX-5678C']);
    expect(rows.find((r) => r.code === 'SFX-1234A')).toMatchObject({
      kind: 'material',
      supplier: 'screwfix',
      supplierItemNumber: '1234A',
      category: 'silicone_sealant',
      materialGroup: 'sealants',
      unitCostPence: 499,
      priceIncVatPence: 599,
      priceCapturedAt: firstRun,
    });
  });

  it('records the run and every item’s price as events, ids and state only', async () => {
    const [run] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.materialImports)
        .where(
          and(
            eq(schema.materialImports.businessId, scope.businessId),
            eq(schema.materialImports.startedAt, firstRun),
          ),
        ),
    );
    expect(run).toMatchObject({ supplier: 'screwfix', source: 'apify', outcome: 'completed', added: 4 });
    const priced = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, 'sku.priced'))),
    );
    expect(priced).toHaveLength(4);
    expect(priced[0]!.payload).toMatchObject({
      importId: run!.id,
      supplier: 'screwfix',
      previousUnitCostPence: null,
    });
  });

  it('re-prices an item it sees again and keeps its code', async () => {
    const dearer = structuredClone(RECORDED);
    (dearer['silicone sealant']![0] as { price_ex_vat: number }).price_ex_vat = 5.49;
    const later = new Date('2026-10-11T03:00:00Z');
    const result = await runScrewfixImport(t.db, seeded.first, {
      search: recordedSearch(dearer),
      now: later,
    });
    expect(result).toMatchObject({ outcome: 'completed', added: 0, priced: 4 });
    const rows = await importedSkus(seeded.first);
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.code === 'SFX-1234A')).toMatchObject({
      unitCostPence: 549,
      priceCapturedAt: later,
    });
    const [event] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'sku.priced'),
            eq(schema.events.subjectId, rows.find((r) => r.code === 'SFX-1234A')!.id),
          ),
        )
        .orderBy(schema.events.occurredAt),
    ).then((events) => events.slice(-1));
    expect(event!.payload).toMatchObject({ unitCostPence: 549, previousUnitCostPence: 499 });
  });

  it('records a failed run and leaves the price list alone when every search fails', async () => {
    const before = await importedSkus(seeded.first);
    const result = await runScrewfixImport(t.db, seeded.first, {
      search: recordedSearch({}),
      now: new Date('2026-10-18T03:00:00Z'),
    });
    expect(result).toMatchObject({ outcome: 'failed', added: 0, priced: 0, failedKeywords: 2 });
    expect(await importedSkus(seeded.first)).toEqual(before);
  });

  it('writes nothing into another business', async () => {
    expect(await importedSkus(seeded.second)).toEqual([]);
  });
});

describe('what the quote agent is shown', () => {
  const fresh = new Date('2026-10-20T09:00:00Z');

  it('shows a fresh imported item and the typed price list, the category first', async () => {
    const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
      materialsCatalogue(scope, 'silicone_sealant', fresh),
    );
    expect(catalogue.find((c) => c.ref === 'sku:SFX-1234A')).toMatchObject({
      unitCostPence: 549,
      category: 'silicone_sealant',
    });
    expect(catalogue.findIndex((c) => c.category !== 'silicone_sealant')).toBeGreaterThan(
      catalogue.findIndex((c) => c.ref === 'sku:SFX-1234A'),
    );
    expect(catalogue.some((c) => c.ref === 'sku:MAT-PTFE')).toBe(true);
  });

  it('hides an imported price older than the stale setting; the typed price list never goes stale', async () => {
    const monthOn = new Date('2026-11-11T09:00:00Z');
    const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
      materialsCatalogue(scope, 'silicone_sealant', monthOn),
    );
    expect(catalogue.some((c) => c.ref.startsWith('sku:SFX-'))).toBe(false);
    expect(catalogue.some((c) => c.ref === 'sku:MAT-PTFE')).toBe(true);
  });

  it('hides an item whose group the sourcing routes to a merchant, and caps the list', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const { settings } = await loadMaterialsSettings(scope);
      await setMaterialsSetting(scope, 'sourcing', { ...settings.sourcing, sealants: 'merchant' }, TEST);
      await setMaterialsSetting(scope, 'catalogueLimit', 2, TEST);
    });
    const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
      materialsCatalogue(scope, 'plumbing_minor', fresh),
    );
    expect(catalogue).toHaveLength(2);
    expect(catalogue.some((c) => c.ref === 'sku:SFX-1234A')).toBe(false);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setMaterialsSetting(scope, 'sourcing', DEFAULT_SOURCING, TEST);
      await setMaterialsSetting(scope, 'catalogueLimit', 40, TEST);
    });
  });
});

describe('a merchant’s trade price list', () => {
  it('parses quoted fields, doubled quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n\r\n3,\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['3', ''],
    ]);
    expect(poundsToPence('£1,234.5')).toBe(123_450);
    expect(poundsToPence('12.345')).toBeNull();
    expect(poundsToPence('free')).toBeNull();
  });

  it('maps any merchant’s headings and takes a group for the whole file', () => {
    const read = readTradePriceList(
      [
        'Product Code,Description,Net Price,UOM',
        'TP100,Example sawn timber 47 x 100 4.8m,£9.80,length',
        ',No code,1.00,each',
      ].join('\n'),
      {
        supplier: 'travis_perkins',
        columns: { sku: 'Product Code', name: 'Description', trade_price: 'Net Price', unit: 'UOM' },
        category: 'carpentry',
        group: 'timber',
      },
    );
    expect(read.products).toEqual([
      expect.objectContaining({
        supplier: 'travis_perkins',
        supplierItemNumber: 'TP100',
        unitCostPence: 980,
        unitLabel: 'length',
        category: 'carpentry',
        group: 'timber',
      }),
    ]);
    expect(read.skipped).toEqual({ no_item_number: 1 });
    expect(() => readTradePriceList('Code,Description\n', { supplier: 'selco' })).toThrow(
      TradePriceListError,
    );
  });

  it('imports the merchant’s bulky groups and leaves its small items to Screwfix', async () => {
    const csv = [
      'sku,name,trade_price,unit,category,group',
      'S-1,Example plasterboard 12.5mm 2400 x 1200,8.75,sheet,plastering,plasterboard',
      'S-2,Example fence panel 1.8m,24.00,panel,fencing,timber',
      'S-3,Example wood screws box of 200,6.10,box,general_fixing,fixings',
      'S-4,Example unknown group,1.00,each,general_fixing,widgets',
    ].join('\n');
    const result = await importTradePriceList(t.db, seeded.first, {
      supplier: 'selco',
      csv,
      now: new Date('2026-10-20T10:00:00Z'),
      by: TEST,
    });
    expect(result).toMatchObject({ outcome: 'completed', added: 2, rows: 4 });
    expect(result.skippedBy).toEqual({ unknown_group: 1, routed_elsewhere: 1 });
    const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
      materialsCatalogue(scope, 'fencing', new Date('2026-10-21T09:00:00Z')),
    );
    expect(catalogue[0]).toMatchObject({
      ref: `sku:${supplierSkuCode('selco', 'S-2')}`,
      unit: 'panel',
      unitCostPence: 2400,
    });
  });
});

describe('the import’s schedule', () => {
  it('lands every worker on the same day in the interval', () => {
    const a = nextMaterialsImportOn(new Date('2026-10-16T10:00:00Z'), 7);
    const b = nextMaterialsImportOn(new Date('2026-10-21T23:00:00Z'), 7);
    expect(a).toBe('2026-10-22');
    expect(b).toBe(a);
    const next = nextMaterialsImportOn(new Date(`${a}T12:00:00Z`), 7);
    expect((Date.parse(next) - Date.parse(a)) / 86_400_000).toBe(7);
    expect(nextMaterialsImportOn(new Date('2026-10-20T10:00:00Z'), 1)).toBe('2026-10-21');
  });
});

it('stops searching at the run budget and records unsearched keywords', async () => {
  const clock = vi.spyOn(performance, 'now');
  clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(120_001);
  const search = vi.fn(async () => []);
  try {
    const result = await runScrewfixImport(t.db, seeded.first, {
      search,
      now: new Date('2026-10-25T03:00:00Z'),
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(result.unsearchedKeywords).toBe(1);
    const [run] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.select().from(schema.materialImports).where(eq(schema.materialImports.id, result.importId)),
    );
    expect(run!.detail).toMatchObject({ unsearchedKeywords: 1 });
  } finally {
    clock.mockRestore();
  }
});

it('leaves every stored field unchanged when a CSV snapshot is older', async () => {
  const input = {
    supplier: 'selco' as const,
    now: new Date('2026-10-26T10:00:00Z'),
    by: TEST,
    csv: 'sku,name,trade_price,unit,category,group\nOLDER-1,New timber,20.00,length,carpentry,timber',
  };
  await importTradePriceList(t.db, seeded.first, input);
  const readItem = () =>
    withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.skus)
        .where(
          and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.code, 'SEL-OLDER-1')),
        ),
    );
  const before = await readItem();
  expect(before).toHaveLength(1);
  const result = await importTradePriceList(t.db, seeded.first, {
    ...input,
    exportedAt: new Date('2026-10-10T10:00:00Z'),
    csv: 'sku,name,trade_price,unit,category,group\nOLDER-1,Old timber,1.00,each,fencing,timber',
  });
  expect(result).toMatchObject({ priced: 0, skippedBy: { older_snapshot: 1 } });
  expect(await readItem()).toEqual(before);
});

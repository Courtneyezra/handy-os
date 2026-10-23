/**
 * The materials database: the Screwfix crawl through Apify (replayed from recorded datasets, never a
 * live scrape), a merchant's trade price list, the run's record and its events, the settings, and
 * what the quote agent's `materials_catalogue` is shown. An embedded Postgres; no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq, like } from 'drizzle-orm';
import { materialsCatalogue } from '../agent-reads';
import { supplierSkuCode, type CrawlDetail } from './catalogue-import';
import {
  importTradePriceList,
  nextMaterialsImportOn,
  POLL_MS,
  runScrewfixImport,
  screwfixCrawlPlan,
  type ScrewfixImportSlice,
} from './imports';
import {
  createScrewfixApify,
  normaliseScrewfixItem,
  SCREWFIX_ACTOR_START_USD,
  SCREWFIX_OVERVIEW_ITEM_USD,
  ScrewfixApifyError,
  screwfixApifyFromEnv,
  type ScrewfixActorLimits,
  type ScrewfixApify,
} from './screwfix-apify';
import {
  DEFAULT_MATERIALS_SETTINGS,
  DEFAULT_SCREWFIX_CATEGORIES,
  DEFAULT_SEED_KEYWORDS,
  DEFAULT_SOURCING,
  loadMaterialsSettings,
  resolveMaterialsSettings,
  setMaterialsSetting,
} from './settings';
import { parseCsv, poundsToPence, readTradePriceList, TradePriceListError } from './trade-price-list';
import categoriesFile from '../../screwfix-categories.json' with { type: 'json' };
import sealants from './fixtures/apify-screwfix-category-sealants.json' with { type: 'json' };
import tapCartridge from './fixtures/apify-screwfix-keyword-tap-cartridge.json' with { type: 'json' };

const TEST = systemActor('test');
const SEALANTS = sealants.categoryPath;
const TAP = `keyword:${tapCartridge.keyword}`;
const RECORDED: Record<string, unknown[]> = { [SEALANTS]: sealants.items, [TAP]: tapCartridge.items };

/** What the recorded Apify was asked to run, and with what limits. */
type Started = { key: string; limits: ScrewfixActorLimits };

/**
 * Apify replayed from recorded datasets. Each actor run returns its dataset, cut at the run's
 * `maxItems` as Apify would; it reports running for `polls` asks, then its end. A key in `refuse`
 * cannot be started; one in `stop` ends FAILED.
 */
function recordedApify(
  datasets: Record<string, unknown[]> = RECORDED,
  options: { polls?: number; refuse?: string[]; stop?: string[] } = {},
): ScrewfixApify & { started: Started[] } {
  const runs = new Map<string, { items: unknown[]; polls: number; failed: boolean }>();
  const started: Started[] = [];
  return {
    started,
    start: async (target, limits) => {
      const key = 'categoryPath' in target ? target.categoryPath : `keyword:${target.keyword}`;
      started.push({ key, limits });
      if (options.refuse?.includes(key)) throw new ScrewfixApifyError('Apify answered 402');
      const id = `run-${started.length}`;
      runs.set(id, {
        items: structuredClone(datasets[key] ?? []).slice(0, limits.maxItems),
        polls: options.polls ?? 0,
        failed: options.stop?.includes(key) ?? false,
      });
      return { runId: id, datasetId: `ds-${id}` };
    },
    run: async (runId) => {
      const run = runs.get(runId)!;
      if (run.polls > 0) {
        run.polls -= 1;
        return { state: 'running', status: 'RUNNING' };
      }
      return run.failed
        ? { state: 'stopped', status: 'FAILED' }
        : { state: 'succeeded', status: 'SUCCEEDED' };
    },
    items: async (datasetId, offset, limit) =>
      runs.get(datasetId.replace(/^ds-/, ''))!.items.slice(offset, offset + limit),
  };
}

/**
 * Run a day's crawl to its end, a slice at a time, as the queue would. Each slice does one thing
 * (the budget is spent at once), so every step of the way is a slice that could have been killed.
 */
async function crawl(
  business: { businessId: string },
  apify: ScrewfixApify,
  runOn: string,
  options: { pageSize?: number; claim?: { assertCurrent(scope: BusinessScope): Promise<void> } } = {},
): Promise<{ last: ScrewfixImportSlice; slices: number; waits: number[] }> {
  const now = new Date(`${runOn}T03:00:00Z`);
  const readAt = new Date(`${runOn}T03:30:00Z`);
  const waits: number[] = [];
  for (let slices = 1; slices < 200; slices += 1) {
    const last = await runScrewfixImport(t.db, business, {
      apify,
      runOn,
      now,
      clock: () => readAt,
      budgetMs: 0,
      pageSize: options.pageSize ?? 500,
      ...(options.claim ? { claim: options.claim } : {}),
    });
    if (last.againInMs === null) return { last, slices, waits };
    waits.push(last.againInMs);
  }
  throw new Error('the crawl never ended');
}

const SETTINGS = async (scope: BusinessScope) => {
  await setMaterialsSetting(
    scope,
    'screwfixCategories',
    [{ path: SEALANTS, group: 'sealants', category: 'silicone_sealant' }],
    TEST,
  );
  await setMaterialsSetting(
    scope,
    'seedKeywords',
    [
      { category: 'plumbing_minor', group: 'small_plumbing', keyword: 'tap cartridge' },
      { category: 'fencing', group: 'timber', keyword: 'fence panel' },
    ],
    TEST,
  );
};

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, SETTINGS);
  await withBusiness(t.db, seeded.second, SETTINGS);
});
afterAll(() => t.close());

const importedSkus = (business: { businessId: string }) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.skus)
      .where(and(eq(schema.skus.businessId, scope.businessId), like(schema.skus.code, 'SFX-%'))),
  );

const importRun = (business: { businessId: string }, importId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(schema.materialImports)
      .where(
        and(eq(schema.materialImports.businessId, scope.businessId), eq(schema.materialImports.id, importId)),
      );
    return row!;
  });

const pricedEvents = (business: { businessId: string }, importId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.events)
      .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, 'sku.priced'))),
  ).then((events) => events.filter((e) => (e.payload as { importId: string }).importId === importId));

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

describe('the Screwfix allow list', () => {
  it('ships Screwfix category paths, every one routed to Screwfix, and no tools', () => {
    expect(DEFAULT_SCREWFIX_CATEGORIES.length).toBeGreaterThan(100);
    for (const c of DEFAULT_SCREWFIX_CATEGORIES) {
      expect(c.path).toMatch(/^[a-z-]+\/[a-z0-9-]+\/cat\d+$/);
      expect(DEFAULT_SOURCING[c.group], c.path).toBe('screwfix');
    }
    expect(DEFAULT_SCREWFIX_CATEGORIES.some((c) => c.path.startsWith('tools/'))).toBe(false);
    expect(DEFAULT_SCREWFIX_CATEGORIES.some((c) => c.path.startsWith('safety-workwear/footwear'))).toBe(
      false,
    );
  });

  it('keeps what it flags for the captain and what it excludes out of the crawl', () => {
    const allowed = new Set(DEFAULT_SCREWFIX_CATEGORIES.map((c) => c.path));
    expect(categoriesFile.flagged.length).toBeGreaterThan(0);
    for (const c of categoriesFile.flagged) expect(allowed.has(c.path), c.path).toBe(false);
    expect(categoriesFile.excluded.map((d) => d.department)).toContain('tools');
  });

  it('plans the categories, then the routed keywords; a merchant’s group is never crawled', () => {
    const plan = screwfixCrawlPlan({
      ...DEFAULT_MATERIALS_SETTINGS,
      screwfixCategories: [
        { path: SEALANTS, group: 'sealants', category: 'silicone_sealant' },
        { path: 'building-doors/plastering/cat850216', group: 'plasterboard', category: 'plastering' },
      ],
      seedKeywords: [
        { category: 'plumbing_minor', group: 'small_plumbing', keyword: 'tap cartridge' },
        { category: 'fencing', group: 'timber', keyword: 'fence panel' },
      ],
    });
    expect(plan).toEqual([
      { kind: 'category', path: SEALANTS, group: 'sealants', category: 'silicone_sealant' },
      {
        kind: 'keyword',
        keyword: 'tap cartridge',
        group: 'small_plumbing',
        category: 'plumbing_minor',
        maxItems: 12,
      },
    ]);
    expect(screwfixCrawlPlan(DEFAULT_MATERIALS_SETTINGS, false).every((s) => s.kind === 'keyword')).toBe(
      true,
    );
  });
});

describe('Apify for the Screwfix actor', () => {
  const answering = (calls: Array<{ url: string; init: RequestInit }>, body: unknown) =>
    createScrewfixApify({
      token: 'apify_test_token',
      fetch: (url, init) => {
        calls.push({ url: String(url), init: init! });
        return Promise.resolve(Response.json(body));
      },
    });

  it('starts one capped actor run per target, with the token in the header, never the URL', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const apify = answering(calls, { data: { id: 'run1', defaultDatasetId: 'ds1', status: 'READY' } });
    expect(await apify.start({ categoryPath: SEALANTS }, { maxItems: 4000, maxChargeUsd: 19.005 })).toEqual({
      runId: 'run1',
      datasetId: 'ds1',
    });
    await apify.start({ keyword: 'tap cartridge' }, { maxItems: 12, maxChargeUsd: 0.062 });
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://api.apify.com/v2/acts/sian.agency~screwfix-product-scraper/runs',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      maxItems: '4000',
      maxTotalChargeUsd: '19.0050',
      timeout: '3600',
    });
    expect(calls[0]!.url).not.toContain('apify_test_token');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer apify_test_token');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      categoryPaths: [SEALANTS],
      scrapeMode: 'overview',
      maxResults: 4000,
    });
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      keywords: ['tap cartridge'],
      scrapeMode: 'overview',
      maxResults: 12,
    });
  });

  it('reads a run’s state and its dataset a page at a time', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    for (const [status, state] of [
      ['RUNNING', 'running'],
      ['SUCCEEDED', 'succeeded'],
      ['TIMED-OUT', 'stopped'],
      ['ABORTED', 'stopped'],
    ] as const) {
      const apify = answering(calls, { data: { id: 'run1', defaultDatasetId: 'ds1', status } });
      expect(await apify.run('run1')).toEqual({ state, status });
    }
    expect(calls[0]!.url).toBe('https://api.apify.com/v2/actor-runs/run1');
    const page = answering(calls, sealants.items);
    expect(await page.items('ds1', 500, 250)).toHaveLength(sealants.items.length);
    expect(calls.at(-1)!.url).toBe(
      'https://api.apify.com/v2/datasets/ds1/items?offset=500&limit=250&clean=true&format=json',
    );
  });

  it('fails a refused or unreadable answer without the token in the error', async () => {
    const refused = createScrewfixApify({
      token: 'apify_test_token',
      fetch: () => Promise.resolve(new Response('no', { status: 401 })),
    });
    const error = await refused.run('run1').then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(ScrewfixApifyError);
    expect(error?.message).toBe('Apify answered 401');
    const notAList = createScrewfixApify({
      token: 't',
      fetch: () => Promise.resolve(Response.json({ error: 'x' })),
    });
    await expect(notAList.items('ds1', 0, 10)).rejects.toThrow('no item list');
    await expect(notAList.start({ keyword: 'x' }, { maxItems: 1, maxChargeUsd: 1 })).rejects.toThrow(
      'no run',
    );
  });

  it('is off without APIFY_TOKEN', () => {
    expect(screwfixApifyFromEnv({})).toBeNull();
    expect(screwfixApifyFromEnv({ APIFY_TOKEN: '  ' })).toBeNull();
    expect(screwfixApifyFromEnv({ APIFY_TOKEN: 'apify_test_token' })).toMatchObject({
      start: expect.any(Function),
    });
  });

  it('takes the trade cost ex VAT and Screwfix’s own shelf, and leaves out an item it cannot price', () => {
    const skipped = {};
    const place = { category: 'silicone_sealant', group: 'sealants' } as const;
    const readAt = new Date('2026-10-04T03:30:00Z');
    const products = sealants.items.map((raw) => normaliseScrewfixItem(raw, place, skipped, readAt));
    expect(products[0]).toMatchObject({
      supplier: 'screwfix',
      supplierItemNumber: '1234A',
      unitCostPence: 499,
      priceIncVatPence: 599,
      category: 'silicone_sealant',
      group: 'sealants',
      supplierCategory: 'Sealants & Adhesives > Sealants > Silicone Sealants',
      supplierUrl: 'https://www.screwfix.com/p/example-1234a',
      imageUrl: 'https://media.screwfix.com/is/image/example/1234A',
      unitLabel: null,
      capturedAt: new Date('2026-10-04T03:05:00Z'),
    });
    expect(products[3]).toMatchObject({
      supplierItemNumber: '7777F',
      unitLabel: 'pack of 10',
      imageUrl: 'https://media.screwfix.com/is/image/example/7777F',
    });
    expect(products.filter(Boolean)).toHaveLength(4);
    expect(skipped).toEqual({ no_item_number: 1, no_trade_price: 1 });
    // A fetch time after the page was read is not believed.
    const early = normaliseScrewfixItem(sealants.items[0], place, {}, new Date('2026-10-04T03:00:00Z'));
    expect(early?.capturedAt).toBeNull();
  });
});

describe('the Screwfix crawl', () => {
  it('crawls the categories, then the top-up keywords, and adds what comes back to the price list', async () => {
    const apify = recordedApify();
    const { last } = await crawl(seeded.first, apify, '2026-10-04');
    expect(apify.started.map((s) => s.key)).toEqual([SEALANTS, TAP]);
    expect(apify.started[0]!.limits.maxChargeUsd).toBeLessThanOrEqual(25);
    expect(apify.started[1]!.limits.maxItems).toBe(12);
    expect(last).toMatchObject({ outcome: 'completed', added: 5, priced: 0, skipped: 3, step: 2, steps: 2 });
    expect(last.spentUsd).toBeCloseTo(2 * SCREWFIX_ACTOR_START_USD + 8 * SCREWFIX_OVERVIEW_ITEM_USD, 6);

    const run = await importRun(seeded.first, last.importId);
    expect(run).toMatchObject({ supplier: 'screwfix', source: 'apify', runKey: 'screwfix:2026-10-04' });
    expect(run.finishedAt).not.toBeNull();
    // The sealant the keyword finds again is the same item: the category that found it first places it.
    expect((run.detail as CrawlDetail & { skipped: object }).skipped).toEqual({
      no_item_number: 1,
      no_trade_price: 1,
      duplicate: 1,
    });
    expect((run.detail as CrawlDetail).steps).toEqual([
      { items: 6, status: 'SUCCEEDED' },
      { items: 2, status: 'SUCCEEDED' },
    ]);

    const rows = await importedSkus(seeded.first);
    expect(rows.map((r) => r.code).sort()).toEqual([
      'SFX-1234A',
      'SFX-1234B',
      'SFX-2468D',
      'SFX-5678C',
      'SFX-7777F',
    ]);
    expect(rows.find((r) => r.code === 'SFX-1234A')).toMatchObject({
      kind: 'material',
      supplier: 'screwfix',
      supplierItemNumber: '1234A',
      category: 'silicone_sealant',
      materialGroup: 'sealants',
      unitCostPence: 499,
      priceIncVatPence: 599,
      supplierCategory: 'Sealants & Adhesives > Sealants > Silicone Sealants',
      imageUrl: 'https://media.screwfix.com/is/image/example/1234A',
      priceCapturedAt: new Date('2026-10-04T03:05:00Z'),
    });
    expect(rows.find((r) => r.code === 'SFX-2468D')).toMatchObject({
      category: 'plumbing_minor',
      materialGroup: 'small_plumbing',
      priceCapturedAt: new Date('2026-10-04T03:30:00Z'),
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
            eq(schema.materialImports.runKey, 'screwfix:2026-10-04'),
          ),
        ),
    );
    const priced = await pricedEvents(seeded.first, run!.id);
    expect(priced).toHaveLength(5);
    expect(priced[0]!.payload).toMatchObject({
      importId: run!.id,
      supplier: 'screwfix',
      previousUnitCostPence: null,
    });
    const lifecycle = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ type: schema.events.type, payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, run!.id))),
    );
    expect(lifecycle.filter((e) => e.type === 'material_import.started')).toEqual([
      {
        type: 'material_import.started',
        payload: { supplier: 'screwfix', source: 'apify', steps: 2, maxChargeUsd: 25 },
      },
    ]);
    expect(lifecycle.filter((e) => e.type === 'material_import.recorded')).toHaveLength(1);
    expect(lifecycle.filter((e) => e.type === 'material_import.progressed').length).toBeGreaterThan(2);
  });

  it('tops up by keyword only, until the category crawl is due again, and re-prices what it sees', async () => {
    const dearer = structuredClone(RECORDED);
    (dearer[TAP]![0] as { price_ex_vat: number }).price_ex_vat = 13.49;
    const apify = recordedApify(dearer);
    const { last } = await crawl(seeded.first, apify, '2026-10-11');
    expect(apify.started.map((s) => s.key)).toEqual([TAP]);
    expect(last).toMatchObject({ outcome: 'completed', added: 0, priced: 2 });
    const tap = (await importedSkus(seeded.first)).find((r) => r.code === 'SFX-2468D')!;
    expect(tap).toMatchObject({ unitCostPence: 1349, priceCapturedAt: new Date('2026-10-11T03:30:00Z') });
    const [event] = (await pricedEvents(seeded.first, last.importId)).filter((e) => e.subjectId === tap.id);
    expect(event!.payload).toMatchObject({ unitCostPence: 1349, previousUnitCostPence: 1249 });
  });

  it('writes nothing into another business', async () => {
    expect(await importedSkus(seeded.second)).toEqual([]);
  });

  it('carries on where an interrupted crawl stopped, pricing nothing twice', async () => {
    const apify = recordedApify();
    let fenced = 0;
    const dying = {
      assertCurrent: async () => {
        fenced += 1;
        // Open, start the first actor run, read the first page; the second page's slice dies.
        if (fenced === 4) throw new Error('lost claim');
      },
    };
    await expect(crawl(seeded.second, apify, '2026-10-04', { pageSize: 2, claim: dying })).rejects.toThrow(
      'lost claim',
    );
    expect((await importedSkus(seeded.second)).map((r) => r.code).sort()).toEqual(['SFX-1234A', 'SFX-1234B']);

    const { last } = await crawl(seeded.second, apify, '2026-10-04', { pageSize: 2 });
    expect(apify.started.map((s) => s.key)).toEqual([SEALANTS, TAP]);
    expect(last).toMatchObject({ outcome: 'completed', added: 5, skipped: 3 });
    expect(await pricedEvents(seeded.second, last.importId)).toHaveLength(5);
  });

  it('leaves the items a crawl did not reach as they were, and the next run closes it and crawls again', async () => {
    const before = await importedSkus(seeded.second);
    const dearer = structuredClone(RECORDED);
    for (const item of dearer[SEALANTS]! as Array<{ price_ex_vat?: number }>)
      if (item.price_ex_vat) item.price_ex_vat += 1;
    let fenced = 0;
    const dying = {
      assertCurrent: async () => {
        fenced += 1;
        if (fenced === 4) throw new Error('worker stopped');
      },
    };
    await expect(
      crawl(seeded.second, recordedApify(dearer), '2026-11-01', { pageSize: 2, claim: dying }),
    ).rejects.toThrow('worker stopped');
    const after = await importedSkus(seeded.second);
    const was = (code: string) => before.find((r) => r.code === code)!;
    const now = (code: string) => after.find((r) => r.code === code)!;
    expect(now('SFX-1234A').unitCostPence).toBe(599);
    expect(now('SFX-1234B').unitCostPence).toBe(599);
    for (const code of ['SFX-5678C', 'SFX-7777F', 'SFX-2468D']) expect(now(code)).toEqual(was(code));

    const apify = recordedApify(dearer);
    const { last } = await crawl(seeded.second, apify, '2026-11-08');
    // The cut-off crawl failed, so the categories are crawled again rather than waiting a month.
    expect(apify.started.map((s) => s.key)).toEqual([SEALANTS, TAP]);
    expect(last.outcome).toBe('completed');
    const [cutOff] = await withBusiness(t.db, seeded.second, (scope) =>
      scope.tx
        .select()
        .from(schema.materialImports)
        .where(
          and(
            eq(schema.materialImports.businessId, scope.businessId),
            eq(schema.materialImports.runKey, 'screwfix:2026-11-01'),
          ),
        ),
    );
    expect(cutOff).toMatchObject({
      outcome: 'failed',
      detail: { failure: 'interrupted: a later run began' },
    });
  });

  it('never spends more than the run’s cap, and stops the crawl when it is spent', async () => {
    await withBusiness(t.db, seeded.second, (scope) =>
      setMaterialsSetting(scope, 'apifyMaxChargeUsd', 0.02, TEST),
    );
    const apify = recordedApify();
    const { last } = await crawl(seeded.second, apify, '2026-12-06');
    expect(apify.started).toEqual([{ key: SEALANTS, limits: { maxItems: 3, maxChargeUsd: 0.01925 } }]);
    expect(last.outcome).toBe('completed');
    expect(last.spentUsd).toBeLessThanOrEqual(0.02);
    expect((await importRun(seeded.second, last.importId)).detail).toMatchObject({
      stoppedBy: 'spend_cap',
      stepsUnread: 1,
    });
    await withBusiness(t.db, seeded.second, (scope) =>
      setMaterialsSetting(scope, 'apifyMaxChargeUsd', 25, TEST),
    );
  });

  it('retries the categories the week after a spend-capped crawl', async () => {
    const apify = recordedApify();
    const { last } = await crawl(seeded.second, apify, '2026-12-13');
    expect(apify.started.map((s) => s.key)).toEqual([SEALANTS, TAP]);
    expect(last.outcome).toBe('completed');
  });

  it('records a failed run and leaves the price list alone when no actor run can start', async () => {
    const before = await importedSkus(seeded.second);
    const { last } = await crawl(seeded.second, recordedApify(RECORDED, { refuse: [TAP] }), '2026-12-14');
    expect(last).toMatchObject({ outcome: 'failed', added: 0, priced: 0 });
    expect((await importRun(seeded.second, last.importId)).detail).toMatchObject({
      failure: 'no actor run succeeded',
      steps: [{ items: 0, status: 'NOT-STARTED' }],
    });
    expect(await importedSkus(seeded.second)).toEqual(before);
  });

  it('keeps what an actor run that stopped short had pushed', async () => {
    const { last } = await crawl(seeded.second, recordedApify(RECORDED, { stop: [TAP] }), '2026-12-20');
    expect(last).toMatchObject({ priced: 2 });
    expect((await importRun(seeded.second, last.importId)).detail).toMatchObject({
      steps: [{ items: 2, status: 'FAILED' }],
    });
  });

  it('asks again after a minute while an actor run is still going with nothing new', async () => {
    const { last, waits } = await crawl(seeded.second, recordedApify(RECORDED, { polls: 3 }), '2026-12-27');
    expect(last.outcome).toBe('completed');
    // The first ask finds the page already pushed; the next two find nothing new and wait.
    expect(waits.filter((w) => w === POLL_MS)).toHaveLength(2);
  });

  it.each([
    { runOn: '2027-02-07', nextOn: '2027-02-14', options: { refuse: [SEALANTS] } },
    { runOn: '2027-04-04', nextOn: '2027-04-11', options: { stop: [SEALANTS] } },
  ])('retries an unsuccessful category step after $runOn', async ({ runOn, nextOn, options }) => {
    const partial = await crawl(seeded.second, recordedApify(RECORDED, options), runOn);
    expect(partial.last.outcome).toBe('completed');
    const apify = recordedApify();
    await crawl(seeded.second, apify, nextOn);
    expect(apify.started.map((s) => s.key)).toEqual([SEALANTS, TAP]);
  });
});

describe('what the quote agent is shown', () => {
  const fresh = new Date('2026-10-20T09:00:00Z');

  it('shows a fresh imported item and the typed price list, the category first', async () => {
    const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
      materialsCatalogue(scope, 'silicone_sealant', fresh),
    );
    expect(catalogue.find((c) => c.ref === 'sku:SFX-1234B')).toMatchObject({
      unitCostPence: 499,
      category: 'silicone_sealant',
    });
    expect(catalogue.findIndex((c) => c.category !== 'silicone_sealant')).toBeGreaterThan(
      catalogue.findIndex((c) => c.ref === 'sku:SFX-1234B'),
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
    expect(catalogue.some((c) => c.ref === 'sku:SFX-1234B')).toBe(false);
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
        .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.code, 'SEL-OLDER-1'))),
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

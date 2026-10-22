/**
 * The two ways a run of the materials import starts: the weekly Screwfix scrape on the worker's
 * queue, and a merchant's trade price list a person brings in. Each fetches or reads outside any
 * transaction, then writes the whole run in one (`recordMaterialImport`).
 */
import { systemActor, type Actor } from '@handy-os/contracts';
import { withBusiness, type Database, type BusinessScope } from '@handy-os/db';
import {
  recordMaterialImport,
  suppliesGroup,
  type ImportRunResult,
  type SkipCounts,
  type SupplierProduct,
} from './catalogue-import';
import { normaliseScrewfixItem, type ScrewfixSearch } from './screwfix-apify';
import { loadMaterialsSettings } from './settings';
import { readTradePriceList, type TradePriceListOptions } from './trade-price-list';

export const MATERIALS_IMPORT_ACTOR = systemActor('materials-import');

const DAY_MS = 24 * 60 * 60 * 1000;
/** The hour, UTC, a scheduled import runs: before the day's quotes. */
const RUN_HOUR_UTC = 3;

/**
 * The day the next scheduled import runs: the first day after `now` on the interval's grid, counted
 * from 1 Jan 1970. Every worker that asks in the same interval gets the same day, so the queue's
 * dedupe key keeps one run per day however many times it is asked.
 */
export function nextMaterialsImportOn(now: Date, intervalDays: number): string {
  let day = Math.floor(now.getTime() / DAY_MS) + 1;
  day += (intervalDays - (day % intervalDays)) % intervalDays;
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** When the run named for a day goes. */
export const materialsImportRunAt = (runOn: string): Date => new Date(`${runOn}T0${RUN_HOUR_UTC}:00:00Z`);

export interface ScrewfixImportResult extends ImportRunResult {
  keywords: number;
  failedKeywords: number;
  unsearchedKeywords: number;
}

/**
 * Search routed seed keywords within a two-minute budget and import the returned items. Failed
 * and unsearched keywords are counted separately; if every attempted search fails, the run is
 * recorded as failed without changing prices. A supplied claim fences the write transaction.
 */
export async function runScrewfixImport(
  db: Database,
  business: { businessId: string },
  deps: {
    search: ScrewfixSearch;
    now: Date;
    by?: Actor;
    claim?: { assertCurrent(scope: BusinessScope): Promise<void> };
  },
): Promise<ScrewfixImportResult> {
  const { settings } = await withBusiness(db, business, (scope) => loadMaterialsSettings(scope));
  const keywords = settings.seedKeywords.filter((seed) =>
    suppliesGroup(settings.sourcing, 'screwfix', seed.group),
  );
  const skipped: SkipCounts = {};
  const products: SupplierProduct[] = [];
  let failedKeywords = 0;
  let lastFailure = '';
  const deadline = performance.now() + 120_000;
  let unsearchedKeywords = keywords.length;
  for (const seed of keywords) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    unsearchedKeywords -= 1;
    let items: unknown[];
    try {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        items = await Promise.race([
          deps.search(seed.keyword, settings.maxResultsPerKeyword, controller.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error('search budget exhausted'));
            }, remaining);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      failedKeywords += 1;
      lastFailure = error instanceof Error ? error.message : 'search failed';
      continue;
    }
    for (const raw of items) {
      const product = normaliseScrewfixItem(raw, seed, skipped);
      if (product) products.push(product);
    }
  }
  const failure =
    keywords.length === 0
      ? 'no seed keyword is routed to Screwfix'
      : failedKeywords === keywords.length - unsearchedKeywords
        ? `every search failed: ${lastFailure}`
        : null;
  const result = await withBusiness(db, business, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    return recordMaterialImport(scope, {
      supplier: 'screwfix',
      source: 'apify',
      products,
      skipped,
      failure,
      detail: { keywords: keywords.length, failedKeywords, unsearchedKeywords },
      sourcing: settings.sourcing,
      startedAt: deps.now,
      capturedAt: deps.now,
      by: deps.by ?? MATERIALS_IMPORT_ACTOR,
    });
  });
  return { ...result, keywords: keywords.length, failedKeywords, unsearchedKeywords };
}

/** Bring a merchant's exported trade price list onto the price list, as the person who brought it. */
export async function importTradePriceList(
  db: Database,
  business: { businessId: string },
  input: TradePriceListOptions & {
    csv: string;
    /** When the merchant's prices were exported; the time of the import when not known. */
    exportedAt?: Date;
    now: Date;
    by: Actor;
  },
): Promise<ImportRunResult & { rows: number }> {
  const read = readTradePriceList(input.csv, input);
  return withBusiness(db, business, async (scope) => {
    const { settings } = await loadMaterialsSettings(scope);
    const result = await recordMaterialImport(scope, {
      supplier: input.supplier,
      source: 'csv',
      products: read.products,
      skipped: read.skipped,
      detail: { rows: read.rows },
      sourcing: settings.sourcing,
      startedAt: input.now,
      capturedAt: input.exportedAt ?? input.now,
      by: input.by,
    });
    return { ...result, rows: read.rows };
  });
}

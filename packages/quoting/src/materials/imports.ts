/**
 * The two ways a run of the materials import starts: the weekly Screwfix scrape on the worker's
 * queue, and a merchant's trade price list a person brings in. Each fetches or reads outside any
 * transaction, then writes the whole run in one (`recordMaterialImport`).
 */
import { systemActor, type Actor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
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
}

/**
 * Search every seed keyword the sourcing routes to Screwfix and bring what comes back onto the
 * price list. A keyword whose search fails is counted and the rest carry on; when every one fails
 * the run is recorded as failed and the price list is left as it was.
 */
export async function runScrewfixImport(
  db: Database,
  business: { businessId: string },
  deps: { search: ScrewfixSearch; now: Date; by?: Actor },
): Promise<ScrewfixImportResult> {
  const { settings } = await withBusiness(db, business, (scope) => loadMaterialsSettings(scope));
  const keywords = settings.seedKeywords.filter((seed) =>
    suppliesGroup(settings.sourcing, 'screwfix', seed.group),
  );
  const skipped: SkipCounts = {};
  const products: SupplierProduct[] = [];
  let failedKeywords = 0;
  let lastFailure = '';
  for (const seed of keywords) {
    let items: unknown[];
    try {
      items = await deps.search(seed.keyword, settings.maxResultsPerKeyword);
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
      : failedKeywords === keywords.length
        ? `every search failed: ${lastFailure}`
        : null;
  const result = await withBusiness(db, business, (scope) =>
    recordMaterialImport(scope, {
      supplier: 'screwfix',
      source: 'apify',
      products,
      skipped,
      failure,
      detail: { keywords: keywords.length, failedKeywords },
      sourcing: settings.sourcing,
      startedAt: deps.now,
      capturedAt: deps.now,
      by: deps.by ?? MATERIALS_IMPORT_ACTOR,
    }),
  );
  return { ...result, keywords: keywords.length, failedKeywords };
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

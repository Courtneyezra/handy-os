/**
 * Screwfix through Apify: the adapter the weekly import searches with. It runs the same actor the old
 * app's materials picker did (`sian.agency/screwfix-product-scraper`, overview mode; handyservices-app
 * server/materials-service.ts, read for the shape only), one keyword at a time, and normalises each
 * item to a `SupplierProduct`.
 *
 * The token comes from `APIFY_TOKEN` and goes in the Authorization header, so it is never in a URL,
 * a log line or an error. The quote agent never calls this: it reads the price list the import
 * keeps, so a slow or broken scrape costs a week's freshness, never a quote.
 */
import { z } from 'zod';
import type { SeedKeyword } from './settings';
import { countSkip, type SkipCounts, type SupplierProduct } from './catalogue-import';

/** The actor, with `~` between owner and name as Apify's run-sync URL wants it. */
export const SCREWFIX_ACTOR = 'sian.agency~screwfix-product-scraper';
const APIFY_BASE_URL = 'https://api.apify.com/v2';
const DEFAULT_TIMEOUT_MS = 60_000;

/** One item as the actor returns it; only the fields the import reads. */
const ScrewfixItemSchema = z.looseObject({
  item_id: z.string().trim().min(1).optional().nullable(),
  productTitle: z.string().trim().min(1).optional().nullable(),
  brand: z.string().optional().nullable(),
  /** £ with VAT. */
  price: z.number().optional().nullable(),
  /** £ without VAT: the trade cost. */
  price_ex_vat: z.number().optional().nullable(),
  currency: z.string().optional().nullable(),
  url: z.string().optional().nullable(),
  category_name: z.string().optional().nullable(),
});

export class ScrewfixSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScrewfixSearchError';
  }
}

/** Search Screwfix for a keyword; the raw items the actor returned. Throws on any failure. */
export type ScrewfixSearch = (
  keyword: string,
  maxResults: number,
  signal?: AbortSignal,
) => Promise<unknown[]>;

export interface ScrewfixApifyOptions {
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

export function createScrewfixApifySearch(options: ScrewfixApifyOptions): ScrewfixSearch {
  const doFetch = options.fetch ?? fetch;
  const url = `${options.baseUrl ?? APIFY_BASE_URL}/acts/${SCREWFIX_ACTOR}/run-sync-get-dataset-items`;
  return async (keyword, maxResults, signal) => {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.token}` },
        body: JSON.stringify({ keywords: [keyword], scrapeMode: 'overview', maxResults }),
        signal: AbortSignal.any([
          AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'error';
      throw new ScrewfixSearchError(`Apify did not answer (${name})`);
    }
    if (!res.ok) throw new ScrewfixSearchError(`Apify answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(body)) throw new ScrewfixSearchError('Apify answered with no item list');
    return body;
  };
}

/** The search Apify gives when `APIFY_TOKEN` is set; null when it is not, and the import is off. */
export function screwfixSearchFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl?: typeof fetch,
): ScrewfixSearch | null {
  const token = env.APIFY_TOKEN?.trim();
  if (!token) return null;
  return createScrewfixApifySearch({ token, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}

const pence = (pounds: number | null | undefined): number | null =>
  typeof pounds === 'number' && Number.isFinite(pounds) && pounds >= 0 ? Math.round(pounds * 100) : null;

const SCREWFIX_URL = /^https:\/\/(www\.)?screwfix\.com\//;

/**
 * One raw item as a price-list material, under the keyword's category and group. An item without
 * an item number, a name or a price without VAT is left out and counted: the trade cost is never
 * worked back from the counter price.
 */
export function normaliseScrewfixItem(
  raw: unknown,
  seed: SeedKeyword,
  skipped: SkipCounts,
): SupplierProduct | null {
  const parsed = ScrewfixItemSchema.safeParse(raw);
  if (!parsed.success) {
    countSkip(skipped, 'unreadable');
    return null;
  }
  const item = parsed.data;
  if (!item.item_id) return (countSkip(skipped, 'no_item_number'), null);
  if (!item.productTitle) return (countSkip(skipped, 'no_name'), null);
  if (item.currency && item.currency.toUpperCase() !== 'GBP') return (countSkip(skipped, 'not_gbp'), null);
  const unitCostPence = pence(item.price_ex_vat);
  if (unitCostPence === null) return (countSkip(skipped, 'no_trade_price'), null);
  return {
    supplier: 'screwfix',
    supplierItemNumber: item.item_id.toUpperCase(),
    name: item.productTitle.slice(0, 300),
    category: seed.category,
    group: seed.group,
    unitCostPence,
    priceIncVatPence: pence(item.price),
    brand: item.brand?.trim().slice(0, 160) || null,
    supplierCategory: item.category_name?.trim().slice(0, 160) || null,
    supplierUrl: item.url && SCREWFIX_URL.test(item.url) ? item.url : null,
  };
}

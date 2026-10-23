/**
 * Screwfix through Apify: the adapter the weekly import crawls with. It runs the actor the old app's
 * materials picker did (`sian.agency/screwfix-product-scraper`, overview mode; handyservices-app
 * server/materials-service.ts, read for the shape only), once per allowlisted category
 * (`categoryPaths`) and once per top-up keyword (`keywords`), and normalises each item to a
 * `SupplierProduct`.
 *
 * A run is started, not waited on: the import asks after it and reads its dataset a page at a time,
 * so a crawl of thousands of items never holds a request or a transaction open. Each run is capped
 * twice over: `maxResults` in its input, and Apify's own `maxTotalChargeUsd` and `maxItems` on the
 * run, so the platform stops it at the import's spend cap whatever the actor does.
 *
 * The token comes from `APIFY_TOKEN` and goes in the Authorization header, so it is never in a URL,
 * a log line or an error. The quote agent never calls this: it reads the price list the import
 * keeps, so a slow or broken scrape costs a week's freshness, never a quote.
 */
import { z } from 'zod';
import type { JobCategory, MaterialGroup } from '@handy-os/contracts';
import { countSkip, type SkipCounts, type SupplierProduct } from './catalogue-import';

/** The actor, with `~` between owner and name as Apify's URLs want it. */
export const SCREWFIX_ACTOR = 'sian.agency~screwfix-product-scraper';
/**
 * The actor's published prices on Apify's paid plans (Starter and up), in US dollars, read from the
 * store on 23 Oct 2026: one actor start, and one product in overview mode. The free plan is three
 * times dearer and capped at 25 products a run, so it cannot run the crawl.
 */
export const SCREWFIX_ACTOR_START_USD = 0.005;
export const SCREWFIX_OVERVIEW_ITEM_USD = 0.00475;

const APIFY_BASE_URL = 'https://api.apify.com/v2';
const DEFAULT_TIMEOUT_MS = 60_000;
/** How long Apify lets one actor run go before it stops it: one category is minutes, not hours. */
const RUN_TIMEOUT_SECS = 60 * 60;

/** What one actor run is asked: a category to sweep, or a keyword to search. */
export type ScrewfixActorTarget = { categoryPath: string } | { keyword: string };

export interface ScrewfixActorLimits {
  /** The most products the run may return. */
  maxItems: number;
  /** The most the run may cost. */
  maxChargeUsd: number;
}

/** Where an actor run stands: still going, done, or stopped short (failed, aborted, timed out). */
export type ScrewfixRunState = 'running' | 'succeeded' | 'stopped';

export interface ScrewfixApify {
  start(
    target: ScrewfixActorTarget,
    limits: ScrewfixActorLimits,
    signal?: AbortSignal,
  ): Promise<{ runId: string; datasetId: string }>;
  /** The run's state, and Apify's own status word for the record. */
  run(runId: string, signal?: AbortSignal): Promise<{ state: ScrewfixRunState; status: string }>;
  /** Up to `limit` of the dataset's items from `offset`, in the order the actor pushed them. */
  items(datasetId: string, offset: number, limit: number, signal?: AbortSignal): Promise<unknown[]>;
}

export class ScrewfixApifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScrewfixApifyError';
  }
}

export interface ScrewfixApifyOptions {
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

/** The input the actor is given for one target, overview mode, capped at `maxItems`. */
export function screwfixActorInput(target: ScrewfixActorTarget, maxItems: number) {
  return {
    ...('categoryPath' in target ? { categoryPaths: [target.categoryPath] } : { keywords: [target.keyword] }),
    scrapeMode: 'overview',
    maxResults: maxItems,
  };
}

const RunSchema = z.looseObject({
  data: z.looseObject({ id: z.string().min(1), defaultDatasetId: z.string().min(1), status: z.string() }),
});

const SUCCEEDED = new Set(['SUCCEEDED']);
const STOPPED = new Set(['FAILED', 'ABORTED', 'TIMED-OUT']);

export function createScrewfixApify(options: ScrewfixApifyOptions): ScrewfixApify {
  const doFetch = options.fetch ?? fetch;
  const base = options.baseUrl ?? APIFY_BASE_URL;
  const call = async (url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> => {
    let res: Response;
    try {
      res = await doFetch(url, {
        ...init,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.token}` },
        signal: AbortSignal.any([
          AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'error';
      throw new ScrewfixApifyError(`Apify did not answer (${name})`);
    }
    if (!res.ok) throw new ScrewfixApifyError(`Apify answered ${res.status}`);
    const body = (await res.json().catch(() => undefined)) as unknown;
    if (body === undefined) throw new ScrewfixApifyError('Apify answered with no JSON');
    return body;
  };
  const readRun = (body: unknown) => {
    const parsed = RunSchema.safeParse(body);
    if (!parsed.success) throw new ScrewfixApifyError('Apify answered with no run');
    return parsed.data.data;
  };
  return {
    async start(target, limits, signal) {
      const query = new URLSearchParams({
        maxItems: String(limits.maxItems),
        maxTotalChargeUsd: limits.maxChargeUsd.toFixed(4),
        timeout: String(RUN_TIMEOUT_SECS),
      });
      const run = readRun(
        await call(
          `${base}/acts/${SCREWFIX_ACTOR}/runs?${query}`,
          { method: 'POST', body: JSON.stringify(screwfixActorInput(target, limits.maxItems)) },
          signal,
        ),
      );
      return { runId: run.id, datasetId: run.defaultDatasetId };
    },
    async run(runId, signal) {
      const { status } = readRun(
        await call(`${base}/actor-runs/${encodeURIComponent(runId)}`, { method: 'GET' }, signal),
      );
      const state = SUCCEEDED.has(status) ? 'succeeded' : STOPPED.has(status) ? 'stopped' : 'running';
      return { state, status };
    },
    async items(datasetId, offset, limit, signal) {
      const query = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
        clean: 'true',
        format: 'json',
      });
      const body = await call(
        `${base}/datasets/${encodeURIComponent(datasetId)}/items?${query}`,
        { method: 'GET' },
        signal,
      );
      if (!Array.isArray(body)) throw new ScrewfixApifyError('Apify answered with no item list');
      return body;
    },
  };
}

/** The client Apify gives when `APIFY_TOKEN` is set; null when it is not, and the import is off. */
export function screwfixApifyFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl?: typeof fetch,
): ScrewfixApify | null {
  const token = env.APIFY_TOKEN?.trim();
  if (!token) return null;
  return createScrewfixApify({ token, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}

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
  thumbnail: z.string().optional().nullable(),
  images: z.array(z.unknown()).optional().nullable(),
  category_name: z.string().optional().nullable(),
  product_type: z.string().optional().nullable(),
  breadcrumbs: z.array(z.unknown()).optional().nullable(),
  scrapingDate: z.string().optional().nullable(),
});

const pence = (pounds: number | null | undefined): number | null =>
  typeof pounds === 'number' && Number.isFinite(pounds) && pounds >= 0 ? Math.round(pounds * 100) : null;

const SCREWFIX_URL = /^https:\/\/(www\.)?screwfix\.com\//;
const SCREWFIX_IMAGE = /^https:\/\/media\.screwfix\.com\//;
const PACK = /\bpack of (\d{1,5})\b|\b(\d{1,5})[ -]?pack\b/i;

/** Screwfix's own shelf for the item: its breadcrumb trail when it gives one, else its category. */
function supplierCategoryOf(item: z.infer<typeof ScrewfixItemSchema>): string | null {
  const trail = (item.breadcrumbs ?? [])
    .filter((crumb): crumb is string => typeof crumb === 'string' && crumb.trim() !== '')
    .map((crumb) => crumb.trim());
  const text = trail.length ? trail.join(' > ') : (item.category_name ?? item.product_type)?.trim();
  return text ? text.slice(0, 300) : null;
}

/** When Apify fetched the item, if it says so and the time is not after the page was read. */
function capturedAtOf(item: z.infer<typeof ScrewfixItemSchema>, readAt: Date): Date | null {
  if (!item.scrapingDate) return null;
  const at = new Date(item.scrapingDate);
  return Number.isNaN(at.getTime()) || at.getTime() > readAt.getTime() ? null : at;
}

/**
 * One raw item as a price-list material, under the category and group of the step that found it. An
 * item without an item number, a name or a price without VAT is left out and counted: the trade cost
 * is never worked back from the counter price.
 */
export function normaliseScrewfixItem(
  raw: unknown,
  place: { category: JobCategory; group: MaterialGroup },
  skipped: SkipCounts,
  readAt: Date = new Date(),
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
  const pack = PACK.exec(item.productTitle);
  const image = [item.thumbnail, ...(item.images ?? [])].find(
    (url): url is string => typeof url === 'string' && SCREWFIX_IMAGE.test(url),
  );
  return {
    supplier: 'screwfix',
    supplierItemNumber: item.item_id.toUpperCase(),
    name: item.productTitle.slice(0, 300),
    category: place.category,
    group: place.group,
    unitCostPence,
    priceIncVatPence: pence(item.price),
    unitLabel: pack ? `pack of ${pack[1] ?? pack[2]}` : null,
    brand: item.brand?.trim().slice(0, 160) || null,
    supplierCategory: supplierCategoryOf(item),
    supplierUrl: item.url && SCREWFIX_URL.test(item.url) ? item.url : null,
    imageUrl: image ?? null,
    capturedAt: capturedAtOf(item, readAt),
  };
}

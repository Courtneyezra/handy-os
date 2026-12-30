/**
 * Google Search Console's figures for the growth skill (HAO-1300, part growth-search-console). A weekly
 * job reads the live website's search queries and pages for the last 28 days with a read-only key and
 * keeps, for each website page and query, clicks, impressions and average position. Nothing in a row
 * names a person: a query that reads as a phone number, an email address, a postcode or a long
 * number is dropped before it is kept, and a page is kept only as one of the website's own pages
 * (`websitePageKey`), never with a visitor's query string.
 *
 * Pure: the client that asks Google is @handy-os/orchestration's `search-console.ts`.
 */
import { z } from 'zod';
import { websitePageKey } from './website-pages';

/** How many days one read covers. */
export const SEARCH_CONSOLE_DAYS = 28;
/** Search Console's figures settle after about two days; a window ends this many days before the read. */
export const SEARCH_CONSOLE_LAG_DAYS = 3;
/** The most page-and-query rows one read keeps, most impressions first. */
export const SEARCH_CONSOLE_MAX_ROWS = 500;

export const SEARCH_CONSOLE_STATES = ['read', 'refused'] as const;
export type SearchConsoleState = (typeof SEARCH_CONSOLE_STATES)[number];

/** One page and query as Search Console counted them over the window. */
export const SearchConsoleRow = z.strictObject({
  /** One of the website's own pages, as `websitePageKey` names it. */
  page: z.string().min(1).max(200),
  query: z.string().min(1).max(200),
  clicks: z.number().int().min(0),
  impressions: z.number().int().min(0),
  /** Average position, 1 being the top of the results. */
  position: z.number().min(0).max(1000),
});
export type SearchConsoleRow = z.infer<typeof SearchConsoleRow>;

export const SearchConsoleFigures = z.array(SearchConsoleRow).max(SEARCH_CONSOLE_MAX_ROWS);

/** What `read_growth` returns of the latest read. */
export const GrowthSearchConsole = z.strictObject({
  windowStart: z.iso.date(),
  windowEnd: z.iso.date(),
  rows: SearchConsoleFigures,
});
export type GrowthSearchConsole = z.infer<typeof GrowthSearchConsole>;

/**
 * Whether a query could identify a person: it holds an at sign, a run of seven or more digits (a
 * phone number, a reference), or a full UK postcode. Google already drops queries few people made;
 * this keeps the rest of what is kept free of a person's own details.
 */
export function queryIsPersonal(query: string): boolean {
  const compact = query.replace(/[\s().-]/g, '');
  return (
    query.includes('@') || /\d{7,}/.test(compact) || /\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/i.test(query)
  );
}

const ApiRow = z.looseObject({
  keys: z.array(z.string()).length(2),
  clicks: z.number(),
  impressions: z.number(),
  position: z.number(),
});
const ApiAnswer = z.looseObject({ rows: z.array(z.unknown()).optional() });

/**
 * Search Console's `searchAnalytics.query` answer (dimensions `page`, `query`) as the figures kept: the
 * website's own pages only, no personal query, each pair once, most impressions first, at most
 * `SEARCH_CONSOLE_MAX_ROWS`. A row the answer holds in a shape it does not promise is skipped, an
 * answer that is not the shape at all throws.
 */
export function parseSearchAnalytics(answer: unknown): SearchConsoleRow[] {
  const { rows = [] } = ApiAnswer.parse(answer);
  const kept = new Map<string, SearchConsoleRow>();
  for (const raw of rows) {
    const parsed = ApiRow.safeParse(raw);
    if (!parsed.success) continue;
    const [url, rawQuery] = parsed.data.keys as [string, string];
    const query = rawQuery.trim().toLowerCase().replace(/\s+/g, ' ');
    let path: string;
    try {
      path = new URL(url).pathname;
    } catch {
      continue;
    }
    const page = websitePageKey(path === '/' ? '/' : path.replace(/\/+$/, ''));
    if (page === null || !query || query.length > 200 || queryIsPersonal(query)) continue;
    const { clicks, impressions, position } = parsed.data;
    if (![clicks, impressions, position].every(Number.isFinite) || clicks < 0 || impressions < 0) continue;
    const row = {
      page,
      query,
      clicks: Math.round(clicks),
      impressions: Math.round(impressions),
      position: Math.round(position * 10) / 10,
    };
    const key = `${page}\u0000${query}`;
    const earlier = kept.get(key);
    // Two addresses of one page (with and without a trailing slash) merge, position weighted by impressions.
    kept.set(
      key,
      earlier
        ? {
            ...row,
            clicks: earlier.clicks + row.clicks,
            impressions: earlier.impressions + row.impressions,
            position:
              Math.round(
                ((earlier.position * earlier.impressions + row.position * row.impressions) /
                  Math.max(1, earlier.impressions + row.impressions)) *
                  10,
              ) / 10,
          }
        : row,
    );
  }
  return [...kept.values()]
    .sort(
      (a, b) =>
        b.impressions - a.impressions || a.page.localeCompare(b.page) || a.query.localeCompare(b.query),
    )
    .slice(0, SEARCH_CONSOLE_MAX_ROWS);
}

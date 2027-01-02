/**
 * Which of the website's listed pages Google has (HAO-725's weekly indexing check, part of the growth skill).
 * The Sunday Search Console read asks Google's URL Inspection API about each page of the website's
 * sitemap and its www twin, and fetches each sitemap page itself to find the site's own faults. A row
 * keeps figures and the sitemap's own addresses only: Google's coverage state, last crawl and the site fault
 * found. Google's canonical addresses are never stored. Nothing in it names a person.
 *
 * Pure: the client that asks Google and the website is @handy-os/orchestration's `page-indexing.ts`.
 */
import { z } from 'zod';

/** The most addresses one run inspects (Google allows 2,000 a day). */
export const PAGE_INDEXING_MAX_INSPECTIONS = 300;

/** `site` is the address the sitemap lists; `www` is its old twin, which Google may still hold. */
export const PAGE_INDEXING_HOSTS = ['site', 'www'] as const;
export type PageIndexingHost = (typeof PAGE_INDEXING_HOSTS)[number];

/** What the page itself answered when the worker fetched it. Most serious first. */
export const SITE_FAULTS = ['not_200', 'redirect', 'noindex', 'canonical_elsewhere'] as const;
export type SiteFault = (typeof SITE_FAULTS)[number];

/** Why a page is not in Google, as a code; the words are `pageIndexReasonWords`. */
export const PAGE_INDEX_REASONS = [
  'site_not_200',
  'site_redirect',
  'site_noindex',
  'site_canonical_elsewhere',
  'not_fetched',
  'crawled_not_indexed',
  'unknown_to_google',
  'other_copy_chosen',
  'google_redirect',
  'google_not_found',
  'google_noindex',
  'blocked_by_robots',
  'server_error',
  'access_denied',
  'soft_404',
  'other',
] as const;
export type PageIndexReason = (typeof PAGE_INDEX_REASONS)[number];

/** Whether the site or Google holds a page out. */
export const pageIndexCause = (reason: PageIndexReason): 'site' | 'google' =>
  reason.startsWith('site_') ? 'site' : 'google';

const GOOGLE_REASONS: readonly [RegExp, PageIndexReason][] = [
  [/discovered/i, 'not_fetched'],
  [/crawled/i, 'crawled_not_indexed'],
  [/unknown to google/i, 'unknown_to_google'],
  [/duplicate|alternative page/i, 'other_copy_chosen'],
  [/redirect/i, 'google_redirect'],
  [/soft 404/i, 'soft_404'],
  [/not found|404/i, 'google_not_found'],
  [/server error|5xx/i, 'server_error'],
  [/forbidden|403|unauthori[sz]ed|401/i, 'access_denied'],
  [/noindex/i, 'google_noindex'],
  [/robots/i, 'blocked_by_robots'],
];

/**
 * The reason a page is out of Google, or null when it is in. The site's own fault comes first: it is the
 * one the business can fix, and Google's state then only repeats it.
 */
export function pageIndexReason(page: {
  inGoogle: boolean;
  coverageState: string | null;
  siteFault: SiteFault | null;
}): PageIndexReason | null {
  if (page.inGoogle) return null;
  if (page.siteFault) return `site_${page.siteFault}`;
  const hit = GOOGLE_REASONS.find(([pattern]) => pattern.test(page.coverageState ?? ''));
  return hit ? hit[1] : 'other';
}

/**
 * A reason's identity for comparing two weeks: a state Google words in a way this code has no code for is
 * still told apart by its own words, so a change from one unnamed state to another is a new reason.
 */
export const pageIndexReasonKey = (page: {
  inGoogle: boolean;
  coverageState: string | null;
  siteFault: SiteFault | null;
}): string | null => {
  const reason = pageIndexReason(page);
  return reason === 'other' ? `other:${page.coverageState ?? ''}` : reason;
};

const REASON_WORDS: Record<PageIndexReason, string> = {
  site_not_200: 'the page itself does not answer as a normal page',
  site_redirect: 'the page itself sends visitors on to another address',
  site_noindex: 'the page itself tells Google not to list it',
  site_canonical_elsewhere: 'the page itself names another address as the real one',
  not_fetched: 'Google has found it but has not fetched it yet',
  crawled_not_indexed: 'Google fetched it and chose not to list it',
  unknown_to_google: 'Google does not know the page yet',
  other_copy_chosen: 'Google is listing another copy of it',
  google_redirect: 'Google sees a redirect for it',
  google_not_found: 'Google sees it as not found',
  google_noindex: 'Google saw a do-not-list tag on it',
  blocked_by_robots: 'Google is blocked from fetching it',
  server_error: 'Google got a server error when it fetched the page',
  access_denied: 'Google was refused access when it fetched the page',
  soft_404: 'Google treats the page as an empty not-found page',
  other: 'the page is not listed, and its state is not one Handy OS has a name for yet',
};
export const pageIndexReasonWords = (reason: PageIndexReason): string => REASON_WORDS[reason];

/** One page at one host, as the week's read kept it. */
export const PageIndexingRow = z.strictObject({
  host: z.enum(PAGE_INDEXING_HOSTS),
  /** The page's path on the website, such as `/nottingham/fencing`. */
  path: z.string().min(1).max(200),
  inGoogle: z.boolean(),
  coverageState: z.string().max(200).nullable(),
  lastCrawlAt: z.iso.datetime().nullable(),
  siteFault: z.enum(SITE_FAULTS).nullable(),
});
export type PageIndexingRow = z.infer<typeof PageIndexingRow>;

const InspectionAnswer = z.looseObject({
  inspectionResult: z.looseObject({
    indexStatusResult: z.looseObject({
      verdict: z.string(),
      coverageState: z.string().optional(),
      lastCrawlTime: z.string().optional(),
    }),
  }),
});

/** A canonical or any address, without its query string or fragment; null when it is not an address at all. */
export function keptAddress(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}

/**
 * URL Inspection's answer for one address. A page is in Google when Google's verdict is PASS. An answer
 * without an index status throws: the page is then skipped, never guessed.
 */
export function parseInspection(answer: unknown): Omit<PageIndexingRow, 'host' | 'path' | 'siteFault'> {
  const { indexStatusResult: status } = InspectionAnswer.parse(answer).inspectionResult;
  const crawl = status.lastCrawlTime ? new Date(status.lastCrawlTime) : null;
  return {
    inGoogle: status.verdict === 'PASS',
    coverageState: status.coverageState?.slice(0, 200) ?? null,
    lastCrawlAt: crawl && !Number.isNaN(crawl.getTime()) ? crawl.toISOString() : null,
  };
}

/**
 * A sitemap location as a page of `host`: the same host over http or https, with a query or fragment
 * dropped and a trailing slash stripped. The sitemap is the site's own list of its public pages.
 */
export function sitemapPagePath(location: string, host: string): string | null {
  try {
    const url = new URL(location);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.host !== host) return null;
    const path = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '');
    return path.length <= 200 ? path : null;
  } catch {
    return null;
  }
}

/** The pages of the sitemap's `<loc>` lines, in order, each once. */
export function sitemapLocations(xml: string): string[] {
  const found = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'));
  return [...new Set(found)];
}

/**
 * What the page itself says, from its answer: a status other than 200 or a redirect, a noindex in the
 * header or the page, or a canonical to another address than its own. `null` when it is sound.
 */
export function siteFaultOf(
  answer: { status: number; robotsHeader: string | null; html: string },
  own: string,
): SiteFault | null {
  if (answer.status >= 300 && answer.status < 400) return 'redirect';
  if (answer.status !== 200) return 'not_200';
  const robots = [...answer.html.matchAll(/<meta\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => /name\s*=\s*["']?(robots|googlebot)["']?/i.test(tag))
    .map((tag) => /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '');
  if ([answer.robotsHeader ?? '', ...robots].some((value) => /\bnoindex\b|\bnone\b/i.test(value)))
    return 'noindex';
  const link = [...answer.html.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => m[0])
    .find((tag) => /rel\s*=\s*["']?canonical["']?/i.test(tag));
  const rawHref = /href\s*=\s*["']([^"']*)["']/i.exec(link ?? '')?.[1];
  // A relative canonical means the page at that path on the fetched page's own host.
  let resolved: string | undefined;
  try {
    resolved = rawHref ? new URL(rawHref, own).href : undefined;
  } catch {
    resolved = undefined;
  }
  const href = keptAddress(resolved);
  const trim = (value: string) => value.replace(/\/+$/, '');
  return href && trim(href) !== trim(keptAddress(own) ?? own) ? 'canonical_elsewhere' : null;
}

// ---------------------------------------------------------------- what is told and what is read

export const PAGE_INDEX_CHANGES = ['left_index', 'new_reason'] as const;

/** What changed since the last week, kept with the read until the founder's panel has told it. */
export const PageIndexingNews = z.strictObject({
  /** The pages the sitemap lists that were inspected. */
  listed: z.number().int().min(0),
  /** How many of them Google has. */
  inGoogle: z.number().int().min(0),
  pages: z.array(
    z.strictObject({
      path: z.string().min(1).max(200),
      change: z.enum(PAGE_INDEX_CHANGES),
      reason: z.enum(PAGE_INDEX_REASONS),
    }),
  ),
});
export type PageIndexingNews = z.infer<typeof PageIndexingNews>;

/** One listed page as `read_growth` returns it: its state in Google at the latest weekly check. Report only. */
export const GrowthIndexedPage = z.strictObject({
  host: z.enum(PAGE_INDEXING_HOSTS),
  path: z.string(),
  inGoogle: z.boolean(),
  reason: z.enum(PAGE_INDEX_REASONS).nullable(),
  lastCrawlAt: z.iso.datetime().nullable(),
});
export type GrowthIndexedPage = z.infer<typeof GrowthIndexedPage>;

export const GrowthPageIndexing = z.strictObject({
  runOn: z.iso.date(),
  pages: z.array(GrowthIndexedPage),
});
export type GrowthPageIndexing = z.infer<typeof GrowthPageIndexing>;

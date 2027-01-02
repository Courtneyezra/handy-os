/**
 * PostHog's visit figures for the growth skill (HAO-2145, part growth-posthog-read). A weekly job calls the
 * saved PostHog Endpoint `handy_growth_visits` with a read-only key and keeps, for each landing page,
 * campaign (utm source, medium and campaign) and page-test version, how many visitors and visits arrived.
 * Button taps are not read: pageviews carry none. Figures only: a row carries no visitor id, no address, no
 * query string and no word a person typed. A page is kept only as one of the website's own pages
 * (`websitePageKey`), a campaign tag only as the short tag the website's links carry, and a version only as a
 * page test's token.
 *
 * Pure: the client that asks PostHog is @handy-os/orchestration's `posthog.ts`.
 */
import { z } from 'zod';
import { WEBSITE_PUBLISHED_SERVICES, websiteCampaignKey, websitePageKey } from './website-pages';
import { parseWebsiteVersionToken } from './website-tests';

/** The saved Endpoint the worker runs: a SQL endpoint over the last 28 days, no variables. */
export const POSTHOG_ENDPOINT = 'handy_growth_visits';
/** How many days one read covers, ending the day before the read. */
export const POSTHOG_DAYS = 28;
/** The most rows one read keeps, most visits first. */
export const POSTHOG_MAX_ROWS = 500;

export const POSTHOG_STATES = ['read', 'refused'] as const;
export type PostHogState = (typeof POSTHOG_STATES)[number];

const tag = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);

/**
 * The campaign sources and mediums the website's own links carry. A `utm_source` or `utm_medium` is free text a
 * visitor's address can hold anything in (a name, a number, an email), so only these names are kept; any other
 * value is dropped to null. The campaign is kept only as `websiteCampaignKey` names it.
 */
export const POSTHOG_SOURCES: readonly string[] = [
  'google',
  'seo',
  'meta',
  'bing',
  'facebook',
  'instagram',
  'tiktok',
  'linkedin',
  'nextdoor',
  'whatsapp',
  'email',
  'newsletter',
  'yell',
  'checkatrade',
  'flyer',
  'qr',
];
export const POSTHOG_MEDIUMS: readonly string[] = [
  'cpc',
  'ppc',
  'paid',
  'organic',
  'social',
  'email',
  'referral',
  'display',
  'qr',
  'print',
  'paid-social',
  'paid-search',
];
const count = z.number().int().min(0);

/** One landing page, campaign and version as PostHog counted them over the window. */
export const PostHogRow = z.strictObject({
  /** One of the website's own pages, as `websitePageKey` names it; null when the visit had no page of ours. */
  page: z.string().min(1).max(200).nullable(),
  source: tag.nullable(),
  medium: tag.nullable(),
  campaign: tag.nullable(),
  /** A page test's version token, such as `home-standard`. */
  version: z.string().min(1).max(80).nullable(),
  visitors: count,
  visits: count,
});
export type PostHogRow = z.infer<typeof PostHogRow>;

export const PostHogFigures = z.array(PostHogRow).max(POSTHOG_MAX_ROWS);

/** One key's visits beside the record's enquiries and paid jobs on the same key. */
export const GrowthVisitGroup = z.strictObject({
  group: z.string().min(1).max(200),
  visitors: count,
  visits: count,
  /** Always null: the Endpoint reads pageviews, which carry no button taps, so taps are unavailable, never zero. */
  taps: z.null(),
  enquiries: count,
  paid: count,
  /** Paid jobs for every hundred visits, to one decimal; null while the key has no visits. */
  paidPer100Visits: z.number().min(0).nullable(),
});
export type GrowthVisitGroup = z.infer<typeof GrowthVisitGroup>;

/** What `read_growth` returns of the latest PostHog read. */
export const GrowthVisits = z.strictObject({
  /** The Monday the read was made for: only that week's read changes what the week drafts. */
  runOn: z.iso.date(),
  windowStart: z.iso.date(),
  windowEnd: z.iso.date(),
  byPage: z.array(GrowthVisitGroup),
  byCampaign: z.array(GrowthVisitGroup),
  /** By a page test's version token, with the test it belongs to. */
  byVersion: z.array(GrowthVisitGroup.extend({ test: z.string() })),
});
export type GrowthVisits = z.infer<typeof GrowthVisits>;

/**
 * A page as the growth read keys it, on both sides: the visits' landing page and a job's first-touch page. A
 * page record the business has published (`published`, paths as `page_records` holds them) keeps its path as its
 * key; otherwise a page the website serves (`websitePageKey`) and, beneath a launched city, a service that city
 * publishes. A visit and a job on the same page meet on one key and a page the website does not publish has none.
 */
export function postHogPageKey(
  path: string | null,
  published: ReadonlySet<string> = new Set(),
): string | null {
  if (path !== null && published.has(path)) return path.slice(1);
  const key = websitePageKey(path);
  if (key === null) return null;
  const [city, service] = key.split('/');
  if (service === undefined || !Object.hasOwn(WEBSITE_PUBLISHED_SERVICES, city!)) return key;
  return WEBSITE_PUBLISHED_SERVICES[city!]!.includes(service) ? key : null;
}

/**
 * The three campaign tags as the growth read keeps them, on both sides: source and medium only from the
 * website's own names, the campaign only as `websiteCampaignKey` names it. Free text a visitor's address
 * could carry is dropped, so a visit and a job from one campaign meet on one key.
 */
export function postHogCampaignTags(raw: { source?: unknown; medium?: unknown; campaign?: unknown }): {
  source: string | null;
  medium: string | null;
  campaign: string | null;
} {
  return {
    source: cleanTag(raw.source, POSTHOG_SOURCES),
    medium: cleanTag(raw.medium, POSTHOG_MEDIUMS),
    campaign: typeof raw.campaign === 'string' ? websiteCampaignKey(raw.campaign.trim().toLowerCase()) : null,
  };
}

/** The campaign a row's three tags name: `source/medium/campaign`, any missing part `-`; null with none. */
export function postHogCampaignKey(row: Pick<PostHogRow, 'source' | 'medium' | 'campaign'>): string | null {
  if (!row.source && !row.medium && !row.campaign) return null;
  return `${row.source ?? '-'}/${row.medium ?? '-'}/${row.campaign ?? '-'}`;
}

/** Paid jobs for every hundred visits, to one decimal; null when there were no visits. */
export function paidPer100Visits(paid: number, visits: number): number | null {
  return visits > 0 ? Math.round((paid / visits) * 1000) / 10 : null;
}

const Answer = z.looseObject({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
});

const cleanTag = (value: unknown, allowed: readonly string[]): string | null => {
  if (typeof value !== 'string') return null;
  const lowered = value.trim().toLowerCase();
  return allowed.includes(lowered) ? lowered : null;
};
const cleanCount = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

/** Every column the saved Endpoint must return; an answer without one is not the Endpoint's, and nothing is kept of it. */
export const POSTHOG_COLUMNS = [
  'page_path',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'page_test_version',
  'visitors',
  'visits',
] as const;

/**
 * The Endpoint's answer (`columns` and rows of values, read by column name so their order may change) as
 * the figures kept. It must hold every column of `POSTHOG_COLUMNS`; any other column, a visitor id among them,
 * is never read. A visit to a page the website does not serve is kept with no page, so the campaign and
 * version totals stay whole; a source, medium or campaign the website's links do not carry, or a version
 * that is not a page test's, becomes null. Rows that end up with one key are added together. Figures that
 * would be clipped or skipped are never kept: a count that is not a number, or more than
 * `POSTHOG_MAX_ROWS` keys, throws, because a rate over part of the visits is wrong. An answer that is
 * not that shape throws.
 */
export function parsePostHogEndpoint(
  answer: unknown,
  options: { published?: ReadonlySet<string> } = {},
): PostHogRow[] {
  const { columns, results } = Answer.parse(answer);
  for (const required of POSTHOG_COLUMNS)
    if (!columns.includes(required))
      throw new Error(`the PostHog endpoint's answer has no ${required} column`);
  const at = (name: string) => columns.indexOf(name);
  const kept = new Map<string, PostHogRow>();
  for (const values of results) {
    const get = (name: string) => values[at(name)];
    const rawPath = get('page_path');
    let path: string | null = null;
    if (typeof rawPath === 'string') {
      const bare = rawPath.split(/[?#]/)[0]!.toLowerCase();
      path = bare === '/' ? '/' : bare.replace(/\/+$/, '');
    }
    const counts = ['visitors', 'visits'].map((name) => cleanCount(get(name)));
    if (counts.some((n) => n === null))
      throw new Error('the PostHog endpoint answered a count that is not a number');
    const [visitors, visits] = counts as number[];
    const version =
      typeof get('page_test_version') === 'string' ? (get('page_test_version') as string) : null;
    const row: PostHogRow = {
      page: postHogPageKey(path, options.published),
      ...postHogCampaignTags({
        source: get('utm_source'),
        medium: get('utm_medium'),
        campaign: get('utm_campaign'),
      }),
      version: version && parseWebsiteVersionToken(version) ? version : null,
      visitors: visitors!,
      visits: visits!,
    };
    const key = [row.page, row.source, row.medium, row.campaign, row.version].join('\u0000');
    const earlier = kept.get(key);
    kept.set(
      key,
      earlier
        ? {
            ...row,
            visitors: earlier.visitors + row.visitors,
            visits: earlier.visits + row.visits,
          }
        : row,
    );
  }
  if (kept.size > POSTHOG_MAX_ROWS) throw new Error('the PostHog endpoint answered more rows than are kept');
  return [...kept.values()].sort(
    (a, b) =>
      b.visits - a.visits ||
      (a.page ?? '').localeCompare(b.page ?? '') ||
      (a.version ?? '').localeCompare(b.version ?? ''),
  );
}

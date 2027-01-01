/**
 * PostHog's visit figures for the growth skill (HAO-2145, part growth-posthog-read). A weekly job calls the
 * saved PostHog Endpoint `handy_growth_visits` with a read-only key and keeps, for each landing page,
 * campaign (utm source, medium and campaign) and page-test version, how many visitors and visits arrived and
 * how many button taps of each kind followed. Figures only: a row carries no visitor id, no address, no
 * query string and no word a person typed. A page is kept only as one of the website's own pages
 * (`websitePageKey`), a campaign tag only as the short tag the website's links carry, and a version only as a
 * page test's token.
 *
 * Pure: the client that asks PostHog is @handy-os/orchestration's `posthog.ts`.
 */
import { z } from 'zod';
import { websiteCampaignKey, websitePageKey } from './website-pages';
import { parseWebsiteVersionToken } from './website-tests';

/** The saved Endpoint the worker runs: a SQL endpoint over the last 28 days, no variables. */
export const POSTHOG_ENDPOINT = 'handy_growth_visits';
/** How many days one read covers, ending the day before the read. */
export const POSTHOG_DAYS = 28;
/** The most rows one read keeps, most visits first. */
export const POSTHOG_MAX_ROWS = 500;

export const POSTHOG_STATES = ['read', 'refused'] as const;
export type PostHogState = (typeof POSTHOG_STATES)[number];

/** The kinds of button tap the Endpoint counts: a WhatsApp link, a phone link, the enquiry form's button. */
export const POSTHOG_TAP_KINDS = ['whatsapp', 'call', 'form'] as const;
export type PostHogTapKind = (typeof POSTHOG_TAP_KINDS)[number];

const tag = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);

/**
 * The campaign sources and mediums the website's own links carry. A `utm_source` or `utm_medium` is free text a
 * visitor's address can hold anything in (a name, a number, an email), so only these names are kept; any other
 * value is dropped to null. The campaign is kept only as `websiteCampaignKey` names it.
 */
export const POSTHOG_SOURCES: readonly string[] = [
  'google',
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
  taps: z.strictObject({ whatsapp: count, call: count, form: count }),
});
export type PostHogRow = z.infer<typeof PostHogRow>;

export const PostHogFigures = z.array(PostHogRow).max(POSTHOG_MAX_ROWS);

/** One key's visits beside the record's enquiries and paid jobs on the same key. */
export const GrowthVisitGroup = z.strictObject({
  group: z.string().min(1).max(200),
  visitors: count,
  visits: count,
  taps: count,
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
  'taps_whatsapp',
  'taps_call',
  'taps_form',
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
export function parsePostHogEndpoint(answer: unknown): PostHogRow[] {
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
    const counts = ['visitors', 'visits', 'taps_whatsapp', 'taps_call', 'taps_form'].map((name) =>
      cleanCount(get(name)),
    );
    if (counts.some((n) => n === null))
      throw new Error('the PostHog endpoint answered a count that is not a number');
    const [visitors, visits, whatsapp, call, form] = counts as number[];
    const version =
      typeof get('page_test_version') === 'string' ? (get('page_test_version') as string) : null;
    const campaign =
      typeof get('utm_campaign') === 'string'
        ? websiteCampaignKey((get('utm_campaign') as string).trim().toLowerCase())
        : null;
    const row: PostHogRow = {
      page: websitePageKey(path),
      source: cleanTag(get('utm_source'), POSTHOG_SOURCES),
      medium: cleanTag(get('utm_medium'), POSTHOG_MEDIUMS),
      campaign,
      version: version && parseWebsiteVersionToken(version) ? version : null,
      visitors: visitors!,
      visits: visits!,
      taps: { whatsapp: whatsapp!, call: call!, form: form! },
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
            taps: {
              whatsapp: earlier.taps.whatsapp + row.taps.whatsapp,
              call: earlier.taps.call + row.taps.call,
              form: earlier.taps.form + row.taps.form,
            },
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

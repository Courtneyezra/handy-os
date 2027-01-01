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
import { websitePageKey } from './website-pages';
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

const cleanTag = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const lowered = value.trim().toLowerCase();
  return tag.safeParse(lowered).success ? lowered : null;
};
const cleanCount = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

/**
 * The Endpoint's answer (`columns` and rows of values, read by column name so their order may change) as
 * the figures kept. Columns it reads: `page_path`, `utm_source`, `utm_medium`, `utm_campaign`,
 * `page_test_version`, `visitors`, `visits`, `taps_whatsapp`, `taps_call`, `taps_form`; any other column,
 * a visitor id among them, is never read. A row whose page is not one the website serves, or whose counts are
 * not numbers, is skipped; a tag that is not a short tag or a version that is not a page test's is dropped to
 * null. Rows that end up with one key are added together. An answer that is not that shape throws.
 */
export function parsePostHogEndpoint(answer: unknown): PostHogRow[] {
  const { columns, results } = Answer.parse(answer);
  const at = (name: string) => columns.indexOf(name);
  for (const required of ['page_path', 'visitors', 'visits'])
    if (at(required) < 0) throw new Error(`the PostHog endpoint's answer has no ${required} column`);
  const kept = new Map<string, PostHogRow>();
  for (const values of results) {
    const get = (name: string) => (at(name) < 0 ? undefined : values[at(name)]);
    const rawPath = get('page_path');
    let path: string | null = null;
    if (typeof rawPath === 'string') {
      const bare = rawPath.split(/[?#]/)[0]!.toLowerCase();
      path = bare === '/' ? '/' : bare.replace(/\/+$/, '');
    }
    const page = websitePageKey(path);
    const visitors = cleanCount(get('visitors'));
    const visits = cleanCount(get('visits'));
    if (page === null || visitors === null || visits === null) continue;
    const version =
      typeof get('page_test_version') === 'string' ? (get('page_test_version') as string) : null;
    const row: PostHogRow = {
      page,
      source: cleanTag(get('utm_source')),
      medium: cleanTag(get('utm_medium')),
      campaign: cleanTag(get('utm_campaign')),
      version: version && parseWebsiteVersionToken(version) ? version : null,
      visitors,
      visits,
      taps: {
        whatsapp: cleanCount(get('taps_whatsapp')) ?? 0,
        call: cleanCount(get('taps_call')) ?? 0,
        form: cleanCount(get('taps_form')) ?? 0,
      },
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
  return [...kept.values()]
    .sort(
      (a, b) =>
        b.visits - a.visits ||
        (a.page ?? '').localeCompare(b.page ?? '') ||
        (a.version ?? '').localeCompare(b.version ?? ''),
    )
    .slice(0, POSTHOG_MAX_ROWS);
}

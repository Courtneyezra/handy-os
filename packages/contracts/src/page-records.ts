/**
 * Page records (HAO-1300, part growth-page-records): an approved page draft becomes a record the web
 * service draws with the website's own renderer, so a page goes live within a minute of approval with
 * no code edit. A record holds the fields of a code-built service page for one of two kinds, a trade in
 * a city or a trade in one suburb; any other kind of page stays code.
 *
 * Pure: the service that publishes and unpublishes records is in @handy-os/orchestration
 * (`page-records.ts`), the public read in the API, and the renderer in `apps/website`.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { PageDraftFields } from './growth-drafts';

/**
 * `published` is the page at its path. `held` is a revision approved while a page is published there:
 * version B, shown only to visitors a running page test places in it, so it starts only from the
 * who-books screen. `unpublished` is down.
 */
export const PAGE_RECORD_STATES = ['published', 'held', 'unpublished'] as const;
export type PageRecordState = (typeof PAGE_RECORD_STATES)[number];

/**
 * The address segment of a trade whose code page uses another word than the trade's name, so a record
 * for that trade lands on the code page's path and replaces it. A trade not listed is its own name with
 * hyphens.
 */
export const PAGE_TRADE_SLUGS: Readonly<Record<string, string>> = {
  painting: 'painter-decorator',
  guttering: 'gutter-cleaning',
  plastering: 'plasterer',
  carpentry: 'carpenter',
  tiling: 'tiler',
  garden_maintenance: 'landscaping',
  pressure_washing: 'pressure-washing',
};

const slugOf = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const pageTradeSlug = (trade: string): string => PAGE_TRADE_SLUGS[trade] ?? slugOf(trade);

/** The address a record is served at: `/nottingham/gutter-cleaning` or `/nottingham/gutter-cleaning/beeston`. */
export function pageRecordPath(fields: Pick<PageDraftFields, 'city' | 'trade' | 'suburb'>): string {
  const parts = [slugOf(fields.city), pageTradeSlug(fields.trade)];
  if (fields.suburb !== null) parts.push(slugOf(fields.suburb));
  return `/${parts.join('/')}`;
}

/** Whether a page test can place a visitor on this path: the service test covers a trade in a city. */
export const pageRecordTestable = (fields: Pick<PageDraftFields, 'pageKind'>): boolean =>
  fields.pageKind === 'trade_city';

/** The tokens a page's words may carry beside the names: the code fills each from the business's facts. */
export const PAGE_TOKENS = ['insuredAmount', 'guarantee', 'service', 'place', 'city', 'brand'] as const;

// ---------------------------------------------------------------- the public read

export const PUBLIC_PAGE_RECORDS_PATH = '/public/v1/website-pages';
export const publicPageRecordsPath = (businessId: string): string =>
  `${PUBLIC_PAGE_RECORDS_PATH}/${encodeURIComponent(businessId)}`;
export const publicPagePreviewPath = (businessId: string, token: string): string =>
  `${publicPageRecordsPath(businessId)}/preview/${encodeURIComponent(token)}`;
export const PUBLIC_PAGE_RECORDS_CACHE_SECONDS = 60;
/** The prefix of a preview link on the website's own address. */
export const PAGE_PREVIEW_URL_PREFIX = '/_preview/';
/** How long a preview link works. */
export const PAGE_PREVIEW_TTL_HOURS = 48;

/** One page as the web service draws it. Carries no personal data and nothing the founder wrote to the agent. */
export const PublicPageRecord = z.strictObject({
  path: z.string().regex(/^\/[a-z0-9-]+\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/),
  fields: PageDraftFields,
});
export type PublicPageRecord = z.infer<typeof PublicPageRecord>;

export const PublicPageRecordsView = z.strictObject({
  /** The page at each path. */
  published: z.array(PublicPageRecord),
  /** A revision of a published page, shown only as version B of a running page test. */
  revisions: z.array(PublicPageRecord),
});
export type PublicPageRecordsView = z.infer<typeof PublicPageRecordsView>;

export const PublicPagePreviewView = z.strictObject({
  fields: PageDraftFields,
  path: PublicPageRecord.shape.path,
});
export type PublicPagePreviewView = z.infer<typeof PublicPagePreviewView>;

// ---------------------------------------------------------------- the founder's screen

const id = z.uuid();

export const PageRecordView = z.strictObject({
  id,
  path: PublicPageRecord.shape.path,
  title: z.string(),
  state: z.enum(PAGE_RECORD_STATES),
  publishedAt: z.iso.datetime(),
});
export type PageRecordView = z.infer<typeof PageRecordView>;

export const PageRecordsView = z.strictObject({ live: z.array(PageRecordView) });
export type PageRecordsView = z.infer<typeof PageRecordsView>;

export const PageRecordUnpublished = z.strictObject({ id, state: z.literal('unpublished') });
export type PageRecordUnpublished = z.infer<typeof PageRecordUnpublished>;

export const PagePreviewRequest = z.strictObject({});
/** The link to a waiting draft's page: signed, expiring, and noindex. `url` is a path when the website's address is not known. */
export const PagePreviewLink = z.strictObject({ url: z.string(), expiresAt: z.iso.datetime() });
export type PagePreviewLink = z.infer<typeof PagePreviewLink>;

export const PAGE_RECORD_REFUSALS = ['not_found', 'not_live', 'preview_unavailable'] as const;
export type PageRecordRefusal = (typeof PAGE_RECORD_REFUSALS)[number];

export const PAGE_RECORD_ROUTES = {
  pageRecords: { path: '/v1/growth/pages', anyOf: ['growth.approve'], response: PageRecordsView },
  pageRecordUnpublish: {
    path: '/v1/growth/pages/:id/unpublish',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: z.strictObject({}),
    response: PageRecordUnpublished,
  },
  growthDraftPreview: {
    path: '/v1/growth/drafts/:id/preview',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: PagePreviewRequest,
    response: PagePreviewLink,
  },
} as const satisfies Record<string, ApiRoute>;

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
import { GrowthDraftInput, PageDraftFields } from './growth-drafts';
import { PAGE_RECORD_PATH } from './page-path';
import { WEBSITE_PAGE_VERSIONS } from './website-tests';

/**
 * `published` is the page at its path. `held` is a revision approved while a page is published there:
 * version B, shown only to visitors a running page test places in it, so it starts only from the
 * who-books screen. `unpublished` is down.
 */
export const PAGE_RECORD_STATES = ['published', 'held', 'unpublished'] as const;
export type PageRecordState = (typeof PAGE_RECORD_STATES)[number];

/** The tokens a page's words may carry beside the names: the code fills each from the business's facts. */
export const PAGE_TOKENS = ['insuredAmount', 'guarantee', 'service', 'place', 'city', 'brand'] as const;

// ---------------------------------------------------------------- the website's private read

/**
 * What the web service reads over the private network. It is not under `/public`, so the app host's proxy
 * never forwards it: a held revision's words and a draft's preview reach no one but the service.
 */
export const PAGE_RECORDS_FEED_PATH = '/internal/v1/website-pages';
export const pageRecordsFeedPath = (businessId: string): string =>
  `${PAGE_RECORDS_FEED_PATH}/${encodeURIComponent(businessId)}`;
export const pagePreviewFeedPath = (businessId: string, token: string): string =>
  `${pageRecordsFeedPath(businessId)}/preview/${encodeURIComponent(token)}`;
/** The prefix of a preview link on the website's own address. */
export const PAGE_PREVIEW_URL_PREFIX = '/_preview/';
/** How long a preview link works. */
export const PAGE_PREVIEW_TTL_HOURS = 48;

/** One page as the web service draws it. Carries no personal data and nothing the founder wrote to the agent. */
export const PublicPageRecord = z.strictObject({
  /** The record's own id, so a verdict seen by the service can never be undone by an older read. */
  id: z.uuid(),
  path: z.string().regex(PAGE_RECORD_PATH),
  fields: PageDraftFields,
});
export type PublicPageRecord = z.infer<typeof PublicPageRecord>;

export const PublicPageRecordsView = z.strictObject({
  /** The page at each path. */
  published: z.array(PublicPageRecord),
  /** A revision of a published page, shown only as version B of a running page test. */
  revisions: z.array(PublicPageRecord.extend({ approvedAt: z.iso.datetime() })),
  /**
   * When the page test now running or locked was started from the who-books screen; null while it is off.
   * A revision approved after that was not part of the start, so it is not shown.
   */
  serviceTestStartedAt: z.iso.datetime().nullable(),
  /**
   * The service page test as it stands in this same read, null while it is off. A page is placed by this and
   * a revision chosen by the start above, so the two always describe one stored test.
   */
  serviceTest: z
    .strictObject({
      state: z.enum(['running', 'locked']),
      share: z.number().int().min(0).max(100),
      lockedTo: z.enum(WEBSITE_PAGE_VERSIONS),
    })
    .nullable(),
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

/** With `draft`, the preview shows the founder's unsaved edit, which meets the checks a saved edit does. */
export const PagePreviewRequest = z.strictObject({ draft: GrowthDraftInput.optional() });
/** The link to a waiting draft's page: signed, expiring, and noindex. `url` is a path when the website's address is not known. */
export const PagePreviewLink = z.strictObject({ url: z.string(), expiresAt: z.iso.datetime() });
export type PagePreviewLink = z.infer<typeof PagePreviewLink>;

export const PAGE_RECORD_REFUSALS = [
  'not_found',
  'not_live',
  'preview_unavailable',
  'page_test_running',
] as const;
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

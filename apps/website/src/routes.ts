/**
 * How the web service treats a request for the website's address. It is written beside the pages
 * (`_routes.json`) so the service reads one list and the pages' own code owns it.
 *
 * Old customer links were sent on both the bare address and `www.`, so each old path is passed to
 * the old app, with its method and query kept. The old app stays on `www.` until it is turned off.
 */
import {
  PAGE_PREVIEW_URL_PREFIX,
  PUBLIC_OFFER_PATH,
  pageRecordsFeedPath,
  publicWebsiteTestsPath,
  type WebsitePageTest,
} from '@handy-os/contracts';
import { site } from './config';

export interface SiteRoutes {
  /** The old app's origin: where an old customer link is passed. */
  legacyOrigin: string;
  /** A path and everything under it that the old app still answers. */
  passthrough: string[];
  /**
   * A path forwarded inside the website; `prefix` also takes everything under it. `keepQuery` carries the
   * query to the new address, for an address ads and search results still send visitors to with campaign tags.
   */
  redirects: { from: string; to: string; prefix?: boolean; keepQuery?: boolean }[];
  /** What the web service sends on to the API: only the forms and the public read. */
  api: string[];
  /**
   * The pages with a test: each tested page's path and the test it belongs to, the API address the service
   * reads for which tests run, and the folder the built price-first versions are under (`variants`, never
   * served by its own address).
   */
  pageTests: { read: string; variants: string; pages: Record<string, WebsitePageTest> };
  /**
   * Present only when the build wrote an offer into its pages: the offer's advertised close, the pages
   * that carry it and the folder (under `pageTests.variants`) holding each page again with no offer, as
   * `<folder>/standard/…` and `<folder>/price-first/…`. The service sends those once the close has passed.
   */
  offerClose?: { endsAt: string; folder: string; pages: string[] };
  /**
   * The page records the service draws (HAO-1300): the server bundle that draws one (a file under the web
   * root that is never served), the API address of the published records, and the website path of a
   * founder's preview link. A build from before page records has none.
   */
  records?: { renderer: string; read: string; previewPrefix: string };
}

/** The folder of the server bundle: built beside the pages and never served. */
export const SERVER_FOLDER = '_server';
/** The page renderer the web service loads. */
export const RECORD_RENDERER = `${SERVER_FOLDER}/records.mjs`;

export const PASSTHROUGH = [
  '/quote',
  '/quote-link',
  '/q',
  '/invoice',
  '/pay',
  '/plan',
  '/plan-preview',
  '/survey',
  '/review',
  '/visit',
  '/visit-link',
  '/client',
  '/confirm-slot',
  '/booking-confirmed',
  '/contractor-job',
  '/dispatch-link',
  '/my-week',
  '/admin',
  '/contractor',
  '/partner/login',
  '/auth/callback',
  '/api',
  // The old shop, kept for a redesign as a shop in the customer portal.
  '/v2',
  '/basket',
  '/booking/date',
  '/booking/address',
  '/booking/review',
] as const;

/** The folder of the built versions: the service picks a file from it, no visitor asks for it by address. */
export const VARIANTS_FOLDER = '_v';

/** The folder, under {@link VARIANTS_FOLDER}, of the pages written again without the offer they were built with. */
export const NO_OFFER_FOLDER = 'no-offer';

export function siteRoutes(
  testedPages: Record<string, WebsitePageTest> = {},
  offerClose?: SiteRoutes['offerClose'],
): SiteRoutes {
  const env = process.env.WEBSITE_LEGACY_ORIGIN?.trim();
  return {
    legacyOrigin: (env || `https://www.${site().host}`).replace(/\/+$/, ''),
    passthrough: [...PASSTHROUGH],
    redirects: [
      { from: '/landing', to: '/nottingham' },
      { from: '/for-landlords', to: '/nottingham' },
      { from: '/landlord', to: '/nottingham', prefix: true },
      { from: '/empty-days', to: '/contractors' },
      { from: '/crews', to: '/contractors' },
      // Earlier addresses of live pages: a second copy or a 404 holds a search engine on the old address.
      { from: '/property-managers', to: '/landlords', keepQuery: true },
      { from: '/video-instant', to: '/video-quote', keepQuery: true },
      // Left behind: the old app's experiments, training, prize wheel, instant price, profiles, pitches.
      ...['/l', '/labs', '/handy', '/pitch'].map((from) => ({ from, to: '/', prefix: true })),
      ...['/dispatch-preview', '/training', '/rewards-terms', '/instant-price'].map((from) => ({
        from,
        to: '/',
      })),
    ],
    api: ['/v1/forms/', '/public/v1/showcase/', '/public/v1/landlord-offer/', `${PUBLIC_OFFER_PATH}/`],
    pageTests: {
      read: publicWebsiteTestsPath(site().businessId),
      variants: VARIANTS_FOLDER,
      pages: testedPages,
    },
    ...(offerClose ? { offerClose } : {}),
    records: {
      renderer: RECORD_RENDERER,
      read: pageRecordsFeedPath(site().businessId),
      previewPrefix: PAGE_PREVIEW_URL_PREFIX,
    },
  };
}

/**
 * A homeowner's page in Handy Home (`myPortal…` in `API_ROUTES`): Home, Jobs, Your home and Account.
 * Handy Home has its own front door, apart from the landlords' Your homes: its own address
 * (`/handy-home`), its own private-link session and cookie, and routes under `/v1/handy-home`, the only
 * path that cookie reaches. The customer is read from who is signed in, never from the address.
 *
 * Spread into `API_ROUTES` (./api). Imports only zod.
 */
import { z } from 'zod';

const id = z.uuid();
const typedPhone = z.string().trim().min(1).max(40);
const at = z.iso.datetime();
const day = z.iso.date();
const pence = z.number().int();

/** The characters of a Handy Home link's token: the business it belongs to and a random part. */
export const HANDY_HOME_LINK_PATTERN = /^[A-Za-z0-9_-]{44}$/;

/** The address of Handy Home's own page, which the texted link and the cookie open. */
export const HANDY_HOME_PATH = '/handy-home';

/** The page of the app a homeowner's private link opens. */
export const handyHomeLinkPath = (token: string): string => `${HANDY_HOME_PATH}/${token}`;

/** The token in a Handy Home link's path, or null when the path is not one. */
export function handyHomeTokenOf(pathname: string): string | null {
  const match = /^\/handy-home\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return match && HANDY_HOME_LINK_PATTERN.test(match[1]!) ? match[1]! : null;
}

/**
 * The homeowner's private link, with no sign-in. `POST` a link's token here to swap it for a session
 * cookie that opens only Handy Home's own routes (`/v1/handy-home…`) with the customer role's rights,
 * until the link runs out or is replaced; `DELETE` forgets the cookie. It never opens a landlord's page.
 */
export const HANDY_HOME_SESSION_API_PATH = '/public/v1/handy-home-session';
export const HandyHomeSessionRequest = z.strictObject({ token: z.string().regex(HANDY_HOME_LINK_PATTERN) });
export type HandyHomeSessionRequest = z.infer<typeof HandyHomeSessionRequest>;
export const HandyHomeSessionView = z.object({ ok: z.literal(true) });

/** `POST` a mobile here to have a fresh private link sent to it, if a homeowner kept a job with it. */
export const HANDY_HOME_SEND_LINK_API_PATH = '/public/v1/handy-home-link';
export const HandyHomeSendLinkRequest = z.strictObject({ mobile: typedPhone });
export type HandyHomeSendLinkRequest = z.infer<typeof HandyHomeSendLinkRequest>;
/** The same answer whatever the number, so it cannot be used to find who has an account. */
export const HandyHomeSendLinkAccepted = z.object({ ok: z.literal(true) });

export const PORTAL_JOB_STATES = ['with_handy', 'booked', 'done', 'cancelled'] as const;
export type PortalJobState = (typeof PORTAL_JOB_STATES)[number];

export const PortalJob = z.object({
  jobId: id,
  title: z.string(),
  address: z.string().nullable(),
  state: z.enum(PORTAL_JOB_STATES),
  /** The first day of the visit, once there is one. */
  day: day.nullable(),
  /** The handyman's first name, once there is one. */
  handyman: z.string().nullable(),
  paidPence: pence,
  /** Each job opens on its own quote link, as it always has. */
  quotePath: z.string().nullable(),
  invoice: z.object({ number: z.number().int(), totalPence: pence, url: z.string().nullable() }).nullable(),
  /** How many finished-work photos there are; each job's own read serves them (`myPortalPhotos`). */
  photoCount: z.number().int().nonnegative(),
  /**
   * Book again, on a finished paid job: what the tap fills in. `handyman` is who the new job offers its
   * day to first where he fits, and `started` says a new job from this one is already open.
   */
  bookAgain: z
    .object({
      /** The home it is at: its getting-in words are read from the homes list, so a save there shows here. */
      propertyId: id,
      handyman: z.string().nullable(),
      started: z.boolean(),
      accessNotes: z.string().nullable(),
      parkingNotes: z.string().nullable(),
    })
    .nullable(),
  createdAt: at,
});
export type PortalJob = z.infer<typeof PortalJob>;

export const PortalHome = z.object({
  propertyId: id,
  address: z.string(),
  accessNotes: z.string().nullable(),
  parkingNotes: z.string().nullable(),
  /** The words are this customer's to change; where Handy wrote them they are Handy's. */
  editable: z.boolean(),
  /**
   * What they left for a visit on a booked page, where it differs from the words kept for the home: it
   * is used for that visit only, until they confirm it here for every visit.
   */
  fromBooking: z
    .object({ accessNotes: z.string().nullable(), parkingNotes: z.string().nullable() })
    .nullable(),
});
export type PortalHome = z.infer<typeof PortalHome>;

export const MyPortalView = z.object({
  name: z.string(),
  /** The business's WhatsApp number, for Message Handy. Null where it has none. */
  whatsapp: z.string().nullable(),
  /** The next visit and who is coming: the soonest booked job that is not done. */
  next: z
    .object({ jobId: id, title: z.string(), day: day.nullable(), handyman: z.string().nullable() })
    .nullable(),
  jobs: z.array(PortalJob),
  homes: z.array(PortalHome),
  /** What the account gives, as shown on Home. */
  perks: z.object({
    /**
     * Seasonal maintenance reminders: `off` without their yes to offers and news (a STOP withdraws it);
     * `waiting` with it while no approved reminder can go yet (none approved by the founder, or the
     * message template not yet set up); `on` when they can. They are never turned on from here.
     */
    reminders: z.enum(['on', 'waiting', 'off']),
  }),
});
export type MyPortalView = z.infer<typeof MyPortalView>;

export const PortalPhotos = z.object({ photos: z.array(z.object({ url: z.string() })) });
export type PortalPhotos = z.infer<typeof PortalPhotos>;

export const PortalDoneView = z.object({ ok: z.literal(true) });

/** The most characters a note on a Book again may hold. */
export const BOOK_AGAIN_NOTE_MAX = 500;

/** Book again in one tap: nothing to type, and a note only when this time differs. */
export const PortalBookAgainRequest = z.strictObject({
  note: z.string().trim().max(BOOK_AGAIN_NOTE_MAX).optional(),
});
export type PortalBookAgainRequest = z.infer<typeof PortalBookAgainRequest>;

/** The new job the tap opened, or the one a first tap already opened. */
export const PortalBookedAgain = z.object({ jobId: id, created: z.boolean() });
export type PortalBookedAgain = z.infer<typeof PortalBookedAgain>;

/** What the quote page of one job offers the signed-in account: the tap, or nothing. */
export const PortalBookAgainOffer = z.object({
  offer: z.object({ jobId: id, handyman: z.string().nullable(), started: z.boolean() }).nullable(),
});
export type PortalBookAgainOffer = z.infer<typeof PortalBookAgainOffer>;

/** The most characters a customer's own getting-in or parking note may hold. */
export const QUOTE_ACCESS_NOTE_MAX = 500;

/** How to get in and where to park, as the customer types them. Both are written as given: a blank one clears. */
export const QuoteAccessRequest = z.strictObject({
  accessNotes: z.string().trim().max(QUOTE_ACCESS_NOTE_MAX),
  parkingNotes: z.string().trim().max(QUOTE_ACCESS_NOTE_MAX),
});
export type QuoteAccessRequest = z.infer<typeof QuoteAccessRequest>;

export const PORTAL_ROUTES = {
  myPortal: { path: '/v1/handy-home/portal', anyOf: ['portal.use_own'], response: MyPortalView },
  myPortalPhotos: {
    path: '/v1/handy-home/portal/jobs/:jobId/photos',
    anyOf: ['portal.use_own'],
    response: PortalPhotos,
  },
  myPortalAccess: {
    path: '/v1/handy-home/portal/homes/:propertyId/access',
    method: 'POST',
    anyOf: ['portal.use_own'],
    body: QuoteAccessRequest,
    response: PortalHome,
  },
  myPortalBookAgainOffer: {
    path: '/v1/handy-home/portal/quotes/:token/book-again',
    anyOf: ['portal.use_own'],
    response: PortalBookAgainOffer,
  },
  myPortalBookAgain: {
    path: '/v1/handy-home/portal/jobs/:jobId/book-again',
    method: 'POST',
    anyOf: ['portal.use_own'],
    body: PortalBookAgainRequest,
    response: PortalBookedAgain,
  },
  myPortalLeave: {
    path: '/v1/handy-home/portal/leave',
    method: 'POST',
    anyOf: ['portal.use_own'],
    response: PortalDoneView,
  },
} as const;

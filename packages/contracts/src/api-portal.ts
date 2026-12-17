/**
 * A homeowner's page in Your homes (`myPortal…` in `API_ROUTES`): Home, Jobs, Your home and Account.
 * It opens on the landlords' private-link session and reads the customer from who is signed in, never
 * from the address. The routes sit under `/v1/landlord`, the only path that session's cookie reaches.
 *
 * Spread into `API_ROUTES` (./api). Imports only zod.
 */
import { z } from 'zod';

const id = z.uuid();
const at = z.iso.datetime();
const day = z.iso.date();
const pence = z.number().int();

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
});
export type MyPortalView = z.infer<typeof MyPortalView>;

export const PortalPhotos = z.object({ photos: z.array(z.object({ url: z.string() })) });
export type PortalPhotos = z.infer<typeof PortalPhotos>;

export const PortalDoneView = z.object({ ok: z.literal(true) });

/** The most characters a customer's own getting-in or parking note may hold. */
export const QUOTE_ACCESS_NOTE_MAX = 500;

/** How to get in and where to park, as the customer types them. Both are written as given: a blank one clears. */
export const QuoteAccessRequest = z.strictObject({
  accessNotes: z.string().trim().max(QUOTE_ACCESS_NOTE_MAX),
  parkingNotes: z.string().trim().max(QUOTE_ACCESS_NOTE_MAX),
});
export type QuoteAccessRequest = z.infer<typeof QuoteAccessRequest>;

export const PORTAL_ROUTES = {
  myPortal: { path: '/v1/landlord/portal', anyOf: ['portal.use_own'], response: MyPortalView },
  myPortalPhotos: {
    path: '/v1/landlord/portal/jobs/:jobId/photos',
    anyOf: ['portal.use_own'],
    response: PortalPhotos,
  },
  myPortalAccess: {
    path: '/v1/landlord/portal/homes/:propertyId/access',
    method: 'POST',
    anyOf: ['portal.use_own'],
    body: QuoteAccessRequest,
    response: PortalHome,
  },
  myPortalLeave: {
    path: '/v1/landlord/portal/leave',
    method: 'POST',
    anyOf: ['portal.use_own'],
    response: PortalDoneView,
  },
} as const;

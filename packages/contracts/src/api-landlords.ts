/**
 * Landlords, their homes and their tenants: Ben's Landlords page (`desk…Landlord…` in `API_ROUTES`),
 * and the private link that opens a landlord's own page with no sign-in (`LANDLORD_SESSION_API_PATH`).
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary, ./api-handymen, ./api-home-file, ./api-home-visits and zod.
 */
import { z } from 'zod';
import { HomeFileView } from './api-home-file';
import { DeskHomeVisits } from './api-home-visits';
import { HANDYMAN_LOGIN_STATES } from './api-handymen';
import { HOME_PAPER_KINDS, JOB_STAGES, LANDLORD_KINDS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const name = z.string().trim().min(1).max(120);
/** A phone number as it was typed. The API keeps its one spelling (E.164) or refuses it. */
const typedPhone = z.string().trim().min(1).max(40);

/**
 * Why a landlord, home or tenant was not saved (422):
 *
 *   phone_invalid             not a phone number
 *   not_allowed_in_staging    staging holds only its testers' numbers
 *   already_a_landlord        that number is a landlord already
 *   address_unread            no full postcode, or no street and town before it
 *   home_held_by_another      another landlord holds that home
 *   tenant_is_the_landlord    the tenant's number is the landlord's own
 *   name_missing              a tenant, landlord or owner with no name
 *   already_signed_in         the landlord signs in already, so there is nobody to invite
 *   held_by_team              a handyman or staff member holds that number, so the offer form takes no landlord
 *   paper_not_uploaded        the paper's file did not arrive as it was named
 *   not_on_plan               the home is not on the landlord plan, which the rental-database pack is part of
 */
export const LANDLORD_REFUSALS = [
  'phone_invalid',
  'not_allowed_in_staging',
  'already_a_landlord',
  'address_unread',
  'home_held_by_another',
  'tenant_is_the_landlord',
  'name_missing',
  'already_signed_in',
  'held_by_team',
  'paper_not_uploaded',
  'not_on_plan',
] as const;
export type LandlordRefusal = (typeof LANDLORD_REFUSALS)[number];

export const AddLandlordRequest = z.strictObject({ name, mobile: typedPhone, kind: z.enum(LANDLORD_KINDS) });
export type AddLandlordRequest = z.infer<typeof AddLandlordRequest>;

export const LandlordAddedView = z.object({ landlordId: id });
export type LandlordAddedView = z.infer<typeof LandlordAddedView>;

export const NewTenant = z.strictObject({ name, mobile: typedPhone });
export type NewTenant = z.infer<typeof NewTenant>;

export const AddHomeRequest = z.strictObject({
  /** In one box, "14 Test Road, Nottingham, NG1 1AA". */
  address: z.string().trim().min(1).max(300),
  /** Whose home it is, when a manager looks after it for them. Ignored for a landlord. */
  ownerName: z.string().trim().max(120).nullable(),
  /** Empty for a home with nobody in it yet. */
  tenants: z.array(NewTenant).max(8),
});
export type AddHomeRequest = z.infer<typeof AddHomeRequest>;

export const HomeAddedView = z.object({ propertyId: id });
export type HomeAddedView = z.infer<typeof HomeAddedView>;

/** A pasted list, one home on each line (`parseHomeList` in @handy-os/domain). */
export const AddHomeListRequest = z.strictObject({ text: z.string().trim().min(1).max(20_000) });
export type AddHomeListRequest = z.infer<typeof AddHomeListRequest>;

/** Why a pasted line was not saved: it could not be read, or its home was refused. */
export const HOME_LIST_REFUSALS = ['address', 'tenant_name', 'tenant_phone', ...LANDLORD_REFUSALS] as const;
export type HomeListRefusal = (typeof HOME_LIST_REFUSALS)[number];

/** Each line is saved or refused by itself; pasting a saved line again adds nothing. */
export const HomeListView = z.object({
  saved: z.number().int().nonnegative(),
  refused: z.array(
    z.object({ line: z.number().int().positive(), text: z.string(), why: z.enum(HOME_LIST_REFUSALS) }),
  ),
});
export type HomeListView = z.infer<typeof HomeListView>;

export const LandlordNoteRequest = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  /** It records that Ben spoke to them: "who to ring next" counts from it. */
  spoke: z.boolean(),
});
export type LandlordNoteRequest = z.infer<typeof LandlordNoteRequest>;

export const LandlordLinkRequest = z.strictObject({
  /** Text it to the landlord as well as showing it to Ben. */
  send: z.boolean(),
});
export type LandlordLinkRequest = z.infer<typeof LandlordLinkRequest>;

/** A new private link for the landlord; any link before it no longer opens. */
export const LandlordLinkView = z.object({
  url: z.string().min(1),
  expiresAt: at,
  /** Null when no text was asked for. */
  sent: z.boolean().nullable(),
});
export type LandlordLinkView = z.infer<typeof LandlordLinkView>;

export const LandlordDoneView = z.object({ ok: z.literal(true) });
export type LandlordDoneView = z.infer<typeof LandlordDoneView>;

export const LANDLORD_CALL_WHYS = ['unanswered_price', 'joined', 'first_repair', 'quarterly'] as const;

export const LandlordRing = z.object({
  why: z.enum(LANDLORD_CALL_WHYS),
  dueAt: at,
  /** Whether it has fallen due. */
  due: z.boolean(),
});
export type LandlordRing = z.infer<typeof LandlordRing>;

export const LandlordRow = z.object({
  landlordId: id,
  name: z.string(),
  kind: z.enum(LANDLORD_KINDS),
  homes: z.number().int().nonnegative(),
  openRepairs: z.number().int().nonnegative(),
  lastSpokeAt: at.nullable(),
  ring: LandlordRing,
});
export type LandlordRow = z.infer<typeof LandlordRow>;

/** A row of Ben's list, with where the landlord stands on the way to a paid month. */
export const LandlordListRow = LandlordRow.extend({
  /** The `from` tag of the landlord page address they first sent the form from; null without one. */
  from: z.string().nullable(),
  /** They sent the landlord page's form. */
  sent: z.boolean(),
  /** They sent the form and their number is proven theirs. */
  confirmed: z.boolean(),
  /** They have had a plan that started. */
  joined: z.boolean(),
  /** A month of their plan is paid and not given back. */
  paidMonth: z.boolean(),
  /** Their homes counted in the founding offer. */
  foundingHomes: z.number().int().nonnegative(),
  /** Those of them that a paid month has charged for. */
  foundingPaying: z.number().int().nonnegative(),
});
export type LandlordListRow = z.infer<typeof LandlordListRow>;

/** Those to ring now first, the longest waiting at the top. */
export const LandlordsView = z.object({ landlords: z.array(LandlordListRow) });
export type LandlordsView = z.infer<typeof LandlordsView>;

export const LandlordHome = z.object({
  propertyId: id,
  address: z.string(),
  ownerName: z.string().nullable(),
  tenants: z.array(
    z.object({
      tenancyId: id,
      name: z.string(),
      mobile: z.string().nullable(),
      /** When the welcome message left; null while it has not. */
      welcomedAt: at.nullable(),
    }),
  ),
  movedOut: z.array(z.object({ tenancyId: id, name: z.string(), endedAt: at })),
  visits: DeskHomeVisits,
  /** Every paper kept for the home, newest first. */
  papers: z.array(z.object({ paperId: id, kind: z.enum(HOME_PAPER_KINDS), dueOn: z.iso.date() })),
  file: HomeFileView,
});
export type LandlordHome = z.infer<typeof LandlordHome>;

export const LandlordRepair = z.object({
  jobId: id,
  title: z.string(),
  address: z.string(),
  stage: z.enum(JOB_STAGES),
  open: z.boolean(),
  reportedAt: at,
});
export type LandlordRepair = z.infer<typeof LandlordRepair>;

export const LandlordView = LandlordRow.extend({
  homes: z.array(LandlordHome),
  mobile: z.string().nullable(),
  joinedAt: at,
  /** When the live link to their form stops opening; null when there is none. */
  linkExpiresAt: at.nullable(),
  /** Where their sign-in stands, and when a waiting invitation runs out. */
  signIn: z.object({ state: z.enum(HANDYMAN_LOGIN_STATES), expiresAt: at.nullable() }),
  /** Whether the tenant welcome message can be sent: its WhatsApp wording is approved and set up. */
  welcomeReady: z.boolean(),
  repairs: z.array(LandlordRepair),
  notes: z.array(z.object({ noteId: id, text: z.string(), spoke: z.boolean(), at })),
});
export type LandlordView = z.infer<typeof LandlordView>;

/** The characters of a link's token: the business it belongs to and a random part, as an invitation's. */
export const LANDLORD_LINK_PATTERN = /^[A-Za-z0-9_-]{44}$/;

/** The page of the app a landlord's link opens. */
export const landlordFormPath = (token: string): string => `/landlord/${token}`;

/** The tabs of a landlord's own page the desk can send them to; `papers` is a home's own page. */
export const LANDLORD_PAGE_TABS = ['home', 'repairs', 'visits', 'plan', 'papers'] as const;
export type LandlordPageTab = (typeof LANDLORD_PAGE_TABS)[number];

const MY_HOMES_PAGE = /^\/my-homes(\/homes(\/[0-9a-f-]{36})?|\/visits|\/plan|\/repairs)?$/;

/** The query on a private link naming the page it opens on. */
export const LANDLORD_LINK_PAGE_PARAM = 'to';

export function landlordPagePath(tab: LandlordPageTab, propertyId: string | null): string {
  if (tab === 'home') return '/my-homes';
  if (tab === 'papers') return propertyId ? `/my-homes/homes/${propertyId}` : '/my-homes/homes';
  return `/my-homes/${tab}`;
}

/** The page a link's query names, or their first page when it names none of theirs. */
export function landlordPageOf(search: string): string {
  const to = new URLSearchParams(search).get(LANDLORD_LINK_PAGE_PARAM);
  return to && MY_HOMES_PAGE.test(to) ? to : '/my-homes';
}

/** The token in a landlord link's path, or null when the path is not one. */
export function landlordTokenOf(pathname: string): string | null {
  const match = /^\/landlord\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return match && LANDLORD_LINK_PATTERN.test(match[1]!) ? match[1]! : null;
}

/**
 * The landlord's private link, with no sign-in. `POST` a link's token here to swap it for a session
 * cookie, which opens that landlord's own routes (`/v1/landlord…`) with the landlord role's rights
 * until the link runs out or is replaced; `DELETE` forgets the cookie.
 */
export const LANDLORD_SESSION_API_PATH = '/public/v1/landlord-session';
export const LandlordSessionRequest = z.strictObject({
  token: z.string().regex(LANDLORD_LINK_PATTERN),
});
export type LandlordSessionRequest = z.infer<typeof LandlordSessionRequest>;
export const LandlordSessionView = z.object({ ok: z.literal(true) });

/** `POST` a mobile here to have a fresh private link sent to it, if it is a landlord's. */
export const LANDLORD_SEND_LINK_API_PATH = '/public/v1/landlord-link';
export const LandlordSendLinkRequest = z.strictObject({ mobile: typedPhone });
export type LandlordSendLinkRequest = z.infer<typeof LandlordSendLinkRequest>;
/** The same answer whatever the number, so it cannot be used to find who is a landlord. */
export const LandlordSendLinkAccepted = z.object({ ok: z.literal(true) });

/** Ben's Landlords page, as routes. */
export const LANDLORD_ROUTES = {
  deskLandlords: { path: '/v1/desk/landlords', anyOf: ['desk.view_all'], response: LandlordsView },
  deskLandlord: { path: '/v1/desk/landlords/:landlordId', anyOf: ['desk.view_all'], response: LandlordView },
  deskAddLandlord: {
    path: '/v1/desk/landlords',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: AddLandlordRequest,
    response: LandlordAddedView,
  },
  deskAddHome: {
    path: '/v1/desk/landlords/:landlordId/homes',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: AddHomeRequest,
    response: HomeAddedView,
  },
  deskAddHomeList: {
    path: '/v1/desk/landlords/:landlordId/home-list',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: AddHomeListRequest,
    response: HomeListView,
  },
  deskAddTenant: {
    path: '/v1/desk/landlords/:landlordId/homes/:propertyId/tenants',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: NewTenant,
    response: LandlordDoneView,
  },
  deskMoveOut: {
    path: '/v1/desk/tenancies/:tenancyId/move-out',
    method: 'POST',
    anyOf: ['landlords.manage'],
    response: LandlordDoneView,
  },
  deskLandlordNote: {
    path: '/v1/desk/landlords/:landlordId/notes',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: LandlordNoteRequest,
    response: LandlordDoneView,
  },
  deskLandlordLink: {
    path: '/v1/desk/landlords/:landlordId/link',
    method: 'POST',
    anyOf: ['landlords.manage'],
    body: LandlordLinkRequest,
    response: LandlordLinkView,
  },
} as const;

/**
 * The landlord offer on the public website: how many of the founding homes are left, and a form that
 * makes a landlord from a name and a mobile. The business is in the address, as for the enquiry form.
 */
export const LANDLORD_OFFER_API_PATH = '/public/v1/landlord-offer';
export const landlordOfferPath = (businessId: string): string =>
  `${LANDLORD_OFFER_API_PATH}/${encodeURIComponent(businessId)}`;

export const LandlordOfferView = z.object({
  foundingTotal: z.number().int().positive(),
  /** Homes already given their free month, each counted once. */
  foundingTaken: z.number().int().nonnegative(),
  foundingLeft: z.number().int().nonnegative(),
});
export type LandlordOfferView = z.infer<typeof LandlordOfferView>;

/**
 * The `from` tag of a link to the landlord page (`/landlords?from=ben`): a short word saying where the
 * link was shared. It starts with a letter, so a phone number is never kept as one.
 */
export const LANDLORD_TAG_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;

/** The tag as it is kept, or null when there is none worth keeping. */
export function landlordTag(raw: string | null | undefined): string | null {
  const tag = raw?.trim().toLowerCase() ?? '';
  return LANDLORD_TAG_PATTERN.test(tag) ? tag : null;
}

export const LandlordOfferRequest = z.strictObject({
  submissionId: id,
  name,
  mobile: typedPhone,
  kind: z.enum(LANDLORD_KINDS),
  homes: z.number().int().min(1).max(500),
  /** Ben rings before anything is sent: no link is texted. */
  callFirst: z.boolean(),
  /** The landlord ticked the unticked box that asks for offers and news from Handy Services. */
  marketingConsent: z.literal(true).optional(),
  /** The page address's `from` tag. Read by `landlordTag`: a bad one is dropped, never refused. */
  from: z.string().max(200).optional(),
  /** The hidden field a person never sees. */
  honeypot: z.string().max(200).optional(),
  /** How long the form was open before it was sent, in milliseconds. */
  elapsedMs: z.number().int().min(0).optional(),
});
export type LandlordOfferRequest = z.infer<typeof LandlordOfferRequest>;

/** The same answer for a new landlord and a known number, so the form cannot be used to find who is one. */
export const LandlordOfferAccepted = z.object({
  ok: z.literal(true),
  callFirst: z.boolean(),
  /**
   * How the landlord confirms their number on WhatsApp: absent when Ben rings first, and where the
   * business has no WhatsApp number, so the link was texted instead.
   */
  confirm: z
    .object({
      /** The browser's secret for this attempt: once confirmed, it opens their page as a private link does. */
      token: z.string().regex(LANDLORD_LINK_PATTERN),
      message: z.string(),
      /** WhatsApp to Handy's number with the message typed. */
      url: z.url(),
    })
    .optional(),
});
export type LandlordOfferAccepted = z.infer<typeof LandlordOfferAccepted>;

/** How long a code sent to WhatsApp confirms a number. */
export const LANDLORD_JOIN_MINUTES = 30;

export const landlordJoinMessage = (code: string): string => `Join Handy ${code}`;

/** The code in a message that is a join message and nothing else, or null. */
export const landlordJoinCodeOf = (body: string): string | null =>
  /^\s*join\s+handy\s+(\d{4})\s*[.!]?\s*$/i.exec(body)?.[1] ?? null;

/** `POST` the browser's token here to ask whether the number is confirmed, so the token is in no address. */
export const landlordConfirmationPath = (businessId: string): string =>
  `${landlordOfferPath(businessId)}/confirmation`;
/** `POST` the browser's token here to have the link texted instead. */
export const landlordTextLinkPath = (businessId: string): string =>
  `${landlordOfferPath(businessId)}/text-link`;

export const LandlordConfirmationRequest = z.strictObject({
  token: z.string().regex(LANDLORD_LINK_PATTERN),
});
export const LandlordConfirmationView = z.object({ state: z.enum(['waiting', 'confirmed', 'expired']) });
export type LandlordConfirmationView = z.infer<typeof LandlordConfirmationView>;

/**
 * Ben's handymen: adding one, changing his details, sending his sign-in invitation, and stopping or
 * restarting his work. The routes are in `API_ROUTES` (`deskAddHandyman` and the ones after it); the
 * invitation's claim is apart from them, because the person claiming it is nobody here yet.
 */
import { z } from 'zod';
import { HANDYMAN_SKILLS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();

/** How his invitation goes to his phone: by text, or by WhatsApp. */
export const HANDYMAN_INVITE_CHANNELS = ['sms', 'whatsapp'] as const;
export type HandymanInviteChannel = (typeof HANDYMAN_INVITE_CHANNELS)[number];

/**
 * Where his sign-in stands: `none` never invited (or every invitation withdrawn), `invited` an
 * invitation he can still accept, `expired` the last one ran out unaccepted, `signed_in` he has
 * accepted one and his login is live.
 */
export const HANDYMAN_LOGIN_STATES = ['none', 'invited', 'expired', 'signed_in'] as const;
export type HandymanLoginState = (typeof HANDYMAN_LOGIN_STATES)[number];

/** His own rates: what his quotes are priced at. Absent, the business's rates price them. */
export const HandymanRates = z.object({
  hourlyPence: z.number().int().positive().max(100_000),
  minimumChargePence: z.number().int().min(0).max(1_000_000),
  /** His markup on price-list materials, in basis points (1500 is 15%). */
  materialsMarkupBps: z.number().int().min(0).max(20_000),
});
export type HandymanRates = z.infer<typeof HandymanRates>;

const point = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

/** Who he is, what he does and where, as Ben enters it. */
export const HandymanDetails = z.object({
  name: z.string().trim().min(1).max(120),
  /** His own mobile, as Ben typed it. The API keeps its one spelling (E.164) or refuses it. */
  mobile: z.string().trim().min(1).max(40),
  /** Optional: an empty one is none. On an edit an email once held is changed, not removed: empty keeps it. */
  email: z.string().trim().max(254).nullable(),
  /** The trades he is matched on (`HANDYMAN_SKILLS`). */
  skills: z
    .array(z.string().refine((skill) => HANDYMAN_SKILLS.includes(skill), 'not a trade Handy matches on'))
    .min(1)
    .max(HANDYMAN_SKILLS.length),
  /** Where he sets out from. Kept for Ben; the matcher reads the point it stands for. */
  basePostcode: z.string().trim().min(2).max(10),
  /**
   * The point his base is at, when its district is not one Handy can place (`POSTCODE_DISTRICT_POINTS`).
   * Absent or null, the district's middle is used.
   */
  basePoint: point.nullable().optional(),
  /** How far from his base he takes work, in miles. */
  radiusMiles: z.number().positive().max(100),
  /**
   * His own rates; null prices his quotes at the business's. On an edit rates once set are changed,
   * not removed: null keeps them.
   */
  rates: HandymanRates.nullable(),
});
export type HandymanDetails = z.infer<typeof HandymanDetails>;

export const AddHandymanRequest = HandymanDetails.extend({
  /** Send his sign-in invitation now, this way; null sends nothing yet. */
  invite: z.enum(HANDYMAN_INVITE_CHANNELS).nullable(),
});
export type AddHandymanRequest = z.infer<typeof AddHandymanRequest>;

/**
 * Why a handyman's details were not saved (422): a mobile or email that is not one, a number or
 * address someone else in the business already holds, or a base Handy cannot place without a point.
 */
export const HANDYMAN_REFUSALS = [
  'mobile_invalid',
  'mobile_taken',
  'email_invalid',
  'email_taken',
  'base_unplaced',
  'not_allowed_in_staging',
] as const;
export type HandymanRefusal = (typeof HANDYMAN_REFUSALS)[number];

export const HandymanInviteRequest = z.object({ channel: z.enum(HANDYMAN_INVITE_CHANNELS) });
export type HandymanInviteRequest = z.infer<typeof HandymanInviteRequest>;

/**
 * An invitation made and sent. The invitation stands whether or not the message left: `sent` false
 * says the gate refused it or the provider failed (`reason`), and Ben can send it again.
 */
export const HandymanInvitationView = z.object({
  partyId: id,
  channel: z.enum(HANDYMAN_INVITE_CHANNELS),
  expiresAt: at,
  sent: z.boolean(),
  reason: z.string().nullable(),
});
export type HandymanInvitationView = z.infer<typeof HandymanInvitationView>;

export const HandymanSavedView = z.object({
  partyId: id,
  /** The invitation sent with the add; null when none was asked for, and always on an edit. */
  invitation: HandymanInvitationView.nullable(),
});
export type HandymanSavedView = z.infer<typeof HandymanSavedView>;

export const HandymanActiveRequest = z.object({ active: z.boolean() });
export type HandymanActiveRequest = z.infer<typeof HandymanActiveRequest>;

export const HandymanActiveView = z.object({
  partyId: id,
  active: z.boolean(),
  /** The jobs still with him: once he is stopped, Ben gives each to someone else. */
  liveJobs: z.number().int().nonnegative(),
});
export type HandymanActiveView = z.infer<typeof HandymanActiveView>;

/** An invitation's token: the business it belongs to and a random part (`newInvitationToken`). */
export const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{44}$/;

/** The page of the app his invitation link opens. */
export const joinPath = (token: string): string => `/join/${token}`;

/** The token in a join link's path, or null when the path is not one. */
export function joinTokenOf(pathname: string): string | null {
  const match = /^\/join\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return match && INVITATION_TOKEN_PATTERN.test(match[1]!) ? match[1]! : null;
}

/**
 * Where a signed-in login claims the invitation it was sent. Apart from the routes: the login is
 * nobody here until the claim, so it names no business and has no capability. The token says which
 * business, and the provider's session says which login.
 */
export const INVITATION_CLAIM_PATH = '/v1/invitations/claim';

export const InvitationClaimRequest = z.object({ token: z.string().regex(INVITATION_TOKEN_PATTERN) });
export type InvitationClaimRequest = z.infer<typeof InvitationClaimRequest>;

/** The business the login now belongs to, for the app to act in from now on. */
export const InvitationClaimView = z.object({ businessId: id });
export type InvitationClaimView = z.infer<typeof InvitationClaimView>;

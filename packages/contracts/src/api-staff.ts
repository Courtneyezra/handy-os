/**
 * The founder's staff screen: inviting a person to run the business with one of the staff roles,
 * who holds which, and taking a role or every login away. The routes are in `API_ROUTES`
 * (`founderStaff` and the two after it). Handymen are Ben's to add on the desk; landlords and
 * tenants come in by their own flows, so none of those roles can be given here.
 */
import { z } from 'zod';
import { HANDYMAN_LOGIN_STATES } from './api-handymen';
import { STAFF_ROLES } from './roles';

const id = z.uuid();
const at = z.iso.datetime();

export const StaffRoleName = z.enum(STAFF_ROLES);

/** The words of a staff invitation, by text or email: `{{1}}` first name, `{{2}}` link. */
export const STAFF_INVITATION_WORDS =
  'Hi {{1}}, you have been invited to help run Handy Services. Sign in with this link: {{2}}\nThe link works for 7 days.';

/**
 * A person to invite with the one role they will hold once they sign in: a new person by name and
 * one email address or phone number, or someone already listed as staff, by their record.
 */
export const StaffInviteRequest = z.union([
  z
    .object({
      partyId: id,
      role: StaffRoleName,
      /** For someone with no login to sign in with: where to send it. */
      email: z.string().trim().max(254).optional(),
      phone: z.string().trim().max(40).optional(),
    })
    .refine((v) => !(v.email && v.phone), { message: 'give an email address or a phone number, not both' }),
  z
    .object({
      name: z.string().trim().min(1).max(120),
      email: z.string().trim().max(254).optional(),
      phone: z.string().trim().max(40).optional(),
      role: StaffRoleName,
    })
    .refine((v) => Boolean(v.email) !== Boolean(v.phone), {
      message: 'give an email address or a phone number, not both',
    }),
]);
export type StaffInviteRequest = z.infer<typeof StaffInviteRequest>;

export const StaffInviteView = z.object({
  partyId: id,
  role: StaffRoleName,
  /** Whether the invitation went out to their email address or phone. */
  sent: z.boolean(),
  /** The link to hand over, only when it could not be sent: no email, phone or app address to send to. */
  joinPath: z.string().nullable(),
  expiresAt: at,
});
export type StaffInviteView = z.infer<typeof StaffInviteView>;

export const StaffMemberView = z.object({
  partyId: id,
  name: z.string(),
  /** The email address or phone number they were invited by, when one is on record. */
  contact: z.string().nullable(),
  /** The staff roles they hold now. */
  roles: z.array(StaffRoleName),
  /** The role a live, unclaimed invitation will give them. */
  invitedAs: StaffRoleName.nullable(),
  /** The live invitation `invitedAs` describes, to name it when cancelling. */
  invitationId: id.nullable(),
  login: z.enum(HANDYMAN_LOGIN_STATES),
  inviteExpiresAt: at.nullable(),
});
export type StaffMemberView = z.infer<typeof StaffMemberView>;

export const StaffView = z.object({ members: z.array(StaffMemberView) });
export type StaffView = z.infer<typeof StaffView>;

/** Take one role from a person, cancel their live invitation, or withdraw every login of theirs. */
/** A revocation is done when it answers; the page reads the list again. */
export const StaffRevokedView = z.object({ partyId: id });
export type StaffRevokedView = z.infer<typeof StaffRevokedView>;

export const StaffRevokeRequest = z.discriminatedUnion('what', [
  z.object({ what: z.literal('role'), role: StaffRoleName }),
  z.object({ what: z.literal('logins') }),
  /** Cancel the live invitation the page shows, leaving every role they hold and every login. */
  z.object({ what: z.literal('invitation'), invitationId: id }),
]);
export type StaffRevokeRequest = z.infer<typeof StaffRevokeRequest>;

export const STAFF_REFUSALS = [
  'contact_invalid',
  'contact_needed',
  'contact_taken',
  'not_allowed_in_staging',
  'last_owner',
  'not_staff',
] as const;
export type StaffRefusal = (typeof STAFF_REFUSALS)[number];

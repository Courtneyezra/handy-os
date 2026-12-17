import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  INVITATION_TOKEN_PATTERN,
  isUuid,
  LOGIN_PROVIDERS,
  type Actor,
  type HandymanLoginState,
  type LoginProvider,
  type StaffRole,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, gt, inArray, lte, ne, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { assignRole } from './roles';

const { loginIdentities, parties, roleAssignments } = schema;

/** How long an invitation can be claimed for, unless the inviter says otherwise. */
export const INVITE_LIFETIME_DAYS = 7;

/** The characters of a token that name its business: a uuid's sixteen bytes, base64url. */
const BUSINESS_CHARS = 22;
/** The bytes of a token's random part: 128 bits. */
const SECRET_BYTES = 16;

/**
 * A new invitation link's token: the business it belongs to, so a claim can be put in that
 * business's scope before anything is read, and a random part that cannot be guessed. Only its
 * hash is kept (`invite_token_hash`).
 */
export function newInvitationToken(businessId: string): string {
  if (!isUuid(businessId))
    throw new TypeError('an invitation belongs to a business: businessId must be a uuid');
  const business = Buffer.from(businessId.replaceAll('-', ''), 'hex').toString('base64url');
  return business + randomBytes(SECRET_BYTES).toString('base64url');
}

/** The business a token says it belongs to, or null when it is not a token at all. Proves nothing by itself. */
export function businessOfInvitationToken(token: unknown): string | null {
  if (typeof token !== 'string' || !INVITATION_TOKEN_PATTERN.test(token)) return null;
  const hex = Buffer.from(token.slice(0, BUSINESS_CHARS), 'base64url').toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isUuid(id) ? id : null;
}

/**
 * What an invitation keeps of the contact it was sent to: a digest bound to the business and the
 * invitation, so the address itself is not held in login history and a claim can still be checked.
 */
export const contactDigest = (businessId: string, loginId: string, contact: string): string =>
  createHash('sha256').update(`${businessId}:${loginId}:${contact.trim().toLowerCase()}`).digest('hex');

/** What is kept of a link's token: its hash, never the token. */
export const hashLinkToken = (token: string): string => createHash('sha256').update(token).digest('hex');

const isProvider = (value: unknown): value is LoginProvider =>
  (LOGIN_PROVIDERS as readonly unknown[]).includes(value);

function checkProvider(provider: LoginProvider): void {
  if (!isProvider(provider)) throw new TypeError(`${JSON.stringify(provider)} is not a login provider`);
}

function checkSubject(subject: string): void {
  if (typeof subject !== 'string' || !subject.trim())
    throw new TypeError('a login is named by the id its provider gave it: subject must not be empty');
}

/** A login belongs to a person the business holds: not an organisation, not a merged-away record. */
async function requirePerson(scope: BusinessScope, partyId: string): Promise<void> {
  if (!isUuid(partyId)) throw new TypeError('a login is for a party: partyId must be a uuid');
  const [party] = await scope.tx
    .select({ kind: parties.kind, mergedInto: parties.mergedIntoPartyId })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  if (!party) throw new TypeError(`party ${partyId} is not held by this business`);
  if (party.kind !== 'person') throw new TypeError('only a person signs in: the party is an organisation');
  if (party.mergedInto) throw new TypeError(`party ${partyId} was merged into another`);
}

const liveLogin = (scope: BusinessScope, provider: LoginProvider, subject: string) =>
  and(
    eq(loginIdentities.businessId, scope.businessId),
    eq(loginIdentities.provider, provider),
    eq(loginIdentities.subject, subject),
    isNull(loginIdentities.revokedAt),
  );

export interface LoginInvitation {
  partyId: string;
  provider: LoginProvider;
  /** Who is inviting. */
  by: Actor;
  /** When the invitation stops being claimable; seven days from now when not given. */
  expiresAt?: Date;
  /** The staff role claiming the invitation gives the person. Nothing is given before it is claimed. */
  role?: StaffRole;
  /** With a role: the one email address or phone number (stored form) the invitation was sent to. */
  contact?: string;
}

/**
 * Invite a person to sign in: the only way a new login comes to mean anyone here. It records an
 * unclaimed login identity for the party. It is claimed one of two ways, once: the id it returns
 * goes out with the provider's own invitation (`clerkInvitationMetadata`) and comes back when the
 * invited person signs up (`claimLogin`), or the token it returns goes out as a link to their phone
 * and is presented when they sign in with it (`claimInvitation`).
 *
 * It grants nothing by itself: what the person may do once signed in is their role assignments. A
 * staff invitation (`role`) assigns that role when it is claimed, and only then.
 */
export async function inviteLogin(
  scope: BusinessScope,
  invitation: LoginInvitation,
  now: Date = new Date(),
): Promise<{ loginId: string; expiresAt: Date; token: string }> {
  checkProvider(invitation.provider);
  await requirePerson(scope, invitation.partyId);
  const expiresAt = invitation.expiresAt ?? new Date(now.getTime() + INVITE_LIFETIME_DAYS * 86_400_000);
  if (!(expiresAt.getTime() > now.getTime())) throw new TypeError('an invitation must expire in the future');

  const loginId = randomUUID();
  const token = newInvitationToken(scope.businessId);
  await scope.tx.insert(loginIdentities).values({
    id: loginId,
    businessId: scope.businessId,
    partyId: invitation.partyId,
    provider: invitation.provider,
    invitedBy: invitation.by,
    invitedAt: now,
    inviteExpiresAt: expiresAt,
    inviteTokenHash: hashLinkToken(token),
    ...(invitation.role ? { inviteRole: invitation.role } : {}),
    ...(invitation.contact
      ? { inviteContact: contactDigest(scope.businessId, loginId, invitation.contact) }
      : {}),
  });
  await appendEvent(scope, {
    type: 'login.invited',
    actor: invitation.by,
    subjectId: loginId,
    payload: { partyId: invitation.partyId, provider: invitation.provider },
    idempotencyKey: `login.invited:${loginId}`,
    partyId: invitation.partyId,
  });
  return { loginId, expiresAt, token };
}

/**
 * Take the business's staff lock for the rest of the transaction. Issuing, claiming and revoking a
 * staff grant, and the last-owner rule, all read and write what another could change at once.
 */
export async function lockStaff(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'staff:' + scope.businessId}))`);
}

const STAFF_ROLE_VALUES: StaffRole[] = ['owner', 'admin', 'operator'];

/**
 * Whether a login may take an invitation. A staff invitation is taken by the login the person
 * already signs in with, or, when they have none, by one whose provider verified the contact the
 * invitation was sent to. An ordinary invitation (a handyman's, a landlord's) never restores
 * sign-in to someone who holds a staff role: that takes a staff invitation.
 */
async function mayClaim(
  scope: BusinessScope,
  invitation: { id: string; partyId: string; role: string | null; contact: string | null },
  claim: { provider: LoginProvider; subject: string; verifiedContacts?: readonly string[] | undefined },
): Promise<boolean> {
  if (invitation.role) {
    // What proves the claimant was fixed when the invitation was issued: no contact means it went to
    // someone who already signed in, so only that login takes it; a contact means it went to someone
    // who had no login, so only a login that verified that contact does, however they sign in since.
    if (invitation.contact === null) {
      const linked = await scope.tx
        .select({ provider: loginIdentities.provider, subject: loginIdentities.subject })
        .from(loginIdentities)
        .where(
          and(
            eq(loginIdentities.businessId, scope.businessId),
            eq(loginIdentities.partyId, invitation.partyId),
            isNull(loginIdentities.revokedAt),
            isNotNull(loginIdentities.linkedAt),
          ),
        );
      return linked.some((login) => login.provider === claim.provider && login.subject === claim.subject);
    }
    const verified = new Set((claim.verifiedContacts ?? []).map((c) => c.trim().toLowerCase()));
    return [...verified].some(
      (contact) => contactDigest(scope.businessId, invitation.id, contact) === invitation.contact,
    );
  }
  const holds = await scope.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.partyId, invitation.partyId),
        isNull(roleAssignments.revokedAt),
        inArray(roleAssignments.role, STAFF_ROLE_VALUES),
      ),
    );
  // Staff access comes back only through a staff invitation, never through a handyman's or landlord's link.
  return holds.length === 0;
}

export interface LoginClaim {
  loginId: string;
  provider: LoginProvider;
  /** The provider's id for the login that accepted the invitation. */
  subject: string;
  /** Who is recording the claim (the provider's webhook). */
  by: Actor;
  /**
   * The email addresses and phone numbers the provider has verified for this login. A staff
   * invitation to a person with no login yet is claimed only by a login that verified the contact
   * it was sent to.
   */
  verifiedContacts?: readonly string[];
}

/**
 * `linked`: the invitation is now this login's. `already_linked`: it already was, and nothing
 * changed, or a fresh invitation was withdrawn for the same party. `refused`: there is no such invitation here, or it has expired, been revoked or been
 * claimed by a different login, or this login is already someone else in this business.
 */
export type ClaimOutcome = 'linked' | 'already_linked' | 'refused';

/**
 * Bind an invitation to the login that accepted it. An invitation is claimed once: a second login
 * presenting the same invitation is refused, and so is one presenting it after it expired.
 */
export async function claimLogin(
  scope: BusinessScope,
  claim: LoginClaim,
  now: Date = new Date(),
): Promise<ClaimOutcome> {
  checkProvider(claim.provider);
  checkSubject(claim.subject);
  if (!isUuid(claim.loginId)) return 'refused';

  // Staff grants are issued, claimed and revoked one at a time per business.
  await lockStaff(scope);
  const [pending] = await scope.tx
    .select({
      id: loginIdentities.id,
      partyId: loginIdentities.partyId,
      role: loginIdentities.inviteRole,
      contact: loginIdentities.inviteContact,
      subject: loginIdentities.subject,
    })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.id, claim.loginId),
        isNull(loginIdentities.revokedAt),
      ),
    );
  if (pending && pending.subject !== claim.subject && !(await mayClaim(scope, pending, claim)))
    return 'refused';

  const [held] = await scope.tx
    .select({ id: loginIdentities.id, partyId: loginIdentities.partyId })
    .from(loginIdentities)
    .where(liveLogin(scope, claim.provider, claim.subject));
  if (held) {
    if (held.id === claim.loginId) return 'already_linked';
    const [invitation] = await scope.tx
      .select({ id: loginIdentities.id, role: loginIdentities.inviteRole })
      .from(loginIdentities)
      .where(
        and(
          eq(loginIdentities.businessId, scope.businessId),
          eq(loginIdentities.id, claim.loginId),
          eq(loginIdentities.partyId, held.partyId),
          eq(loginIdentities.provider, claim.provider),
          isNull(loginIdentities.subject),
          isNull(loginIdentities.revokedAt),
          gt(loginIdentities.inviteExpiresAt, now),
        ),
      );
    if (!invitation) return 'refused';
    // The role follows only an invitation this claim has just spent: a withdrawn one gives nothing.
    const spent = await revokeLogin(scope, { loginId: invitation.id, by: claim.by }, now);
    if (!spent.revoked) return 'refused';
    if (invitation.role)
      await assignRole(scope, { partyId: held.partyId, role: invitation.role, by: claim.by });
    return 'already_linked';
  }

  const [row] = await scope.tx
    .update(loginIdentities)
    .set({ subject: claim.subject, linkedAt: now, inviteContact: null })
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.id, claim.loginId),
        eq(loginIdentities.provider, claim.provider),
        isNull(loginIdentities.subject),
        isNull(loginIdentities.revokedAt),
        gt(loginIdentities.inviteExpiresAt, now),
      ),
    )
    .returning({ partyId: loginIdentities.partyId, role: loginIdentities.inviteRole });
  if (!row) return 'refused';
  await appendEvent(scope, {
    type: 'login.linked',
    actor: claim.by,
    subjectId: claim.loginId,
    payload: { partyId: row.partyId, provider: claim.provider },
    idempotencyKey: `login.linked:${claim.loginId}`,
    partyId: row.partyId,
  });
  if (row.role) await assignRole(scope, { partyId: row.partyId, role: row.role, by: claim.by });
  return 'linked';
}

export interface InvitationClaim {
  /** The token from the invitation's link. */
  token: string;
  provider: LoginProvider;
  /** The provider's id for the login that signed in with the link. */
  subject: string;
  by: Actor;
  /** As `LoginClaim.verifiedContacts`. */
  verifiedContacts?: readonly string[];
}

/**
 * Bind the invitation a link was sent with to the login that signed in with it: the same claim as
 * `claimLogin`, found by the link's token instead of the provider's pointer. A token that is not
 * this business's, or names no invitation here, is refused like any other bad claim.
 */
export async function claimInvitation(
  scope: BusinessScope,
  claim: InvitationClaim,
  now: Date = new Date(),
): Promise<ClaimOutcome> {
  checkProvider(claim.provider);
  checkSubject(claim.subject);
  if (businessOfInvitationToken(claim.token) !== scope.businessId) return 'refused';
  const [row] = await scope.tx
    .select({ id: loginIdentities.id })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.inviteTokenHash, hashLinkToken(claim.token)),
      ),
    );
  if (!row) return 'refused';
  return claimLogin(
    scope,
    {
      loginId: row.id,
      provider: claim.provider,
      subject: claim.subject,
      by: claim.by,
      ...(claim.verifiedContacts ? { verifiedContacts: claim.verifiedContacts } : {}),
    },
    now,
  );
}

export interface LoginLink {
  partyId: string;
  provider: LoginProvider;
  /** The provider's id for a login that already exists there. */
  subject: string;
  /** Who is linking it. */
  by: Actor;
}

/**
 * Link a login that already exists at the provider to a person, with no invitation to claim: for
 * someone who already signs in to another business. Linking a login to the party it is already
 * linked to changes nothing; a login that is already someone else in this business is refused.
 */
export async function linkLogin(
  scope: BusinessScope,
  link: LoginLink,
  now: Date = new Date(),
): Promise<{ loginId: string; linked: boolean }> {
  checkProvider(link.provider);
  checkSubject(link.subject);
  await requirePerson(scope, link.partyId);

  const [held] = await scope.tx
    .select({ id: loginIdentities.id, partyId: loginIdentities.partyId })
    .from(loginIdentities)
    .where(liveLogin(scope, link.provider, link.subject));
  if (held) {
    if (held.partyId === link.partyId) return { loginId: held.id, linked: false };
    throw new TypeError('that login is already linked to another party in this business');
  }

  const loginId = randomUUID();
  await scope.tx.insert(loginIdentities).values({
    id: loginId,
    businessId: scope.businessId,
    partyId: link.partyId,
    provider: link.provider,
    subject: link.subject,
    invitedBy: link.by,
    invitedAt: now,
    linkedAt: now,
  });
  await appendEvent(scope, {
    type: 'login.linked',
    actor: link.by,
    subjectId: loginId,
    payload: { partyId: link.partyId, provider: link.provider },
    idempotencyKey: `login.linked:${loginId}`,
    partyId: link.partyId,
  });
  return { loginId, linked: true };
}

/**
 * Withdraw an invitation or cut a linked login off, at once. The row stays as history, marked with
 * who revoked it and when.
 */
export async function revokeLogin(
  scope: BusinessScope,
  change: { loginId: string; by: Actor },
  now: Date = new Date(),
): Promise<{ revoked: boolean }> {
  if (!isUuid(change.loginId)) return { revoked: false };
  const [row] = await scope.tx
    .update(loginIdentities)
    .set({ revokedAt: now, revokedBy: change.by, inviteContact: null })
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.id, change.loginId),
        isNull(loginIdentities.revokedAt),
      ),
    )
    .returning({ partyId: loginIdentities.partyId, provider: loginIdentities.provider });
  if (!row) return { revoked: false };
  await appendEvent(scope, {
    type: 'login.revoked',
    actor: change.by,
    subjectId: change.loginId,
    payload: { partyId: row.partyId, provider: row.provider },
    idempotencyKey: `login.revoked:${change.loginId}`,
    partyId: row.partyId,
  });
  return { revoked: true };
}

/**
 * What `inviteContact` holds once an expired invitation's verifier is dropped. It matches no digest,
 * so a claim that still arrives (on a clock read before the lock) is refused, never read as an
 * invitation that asked for no proof.
 */
export const PROOF_DISCARDED = 'discarded';

/** How long past its end an invitation waits before its proof goes, so a claim on a slightly slow clock still meets it. */
const PROOF_GRACE_MS = 60 * 60 * 1000;

/**
 * Drop the contact verifier (leaving a marker that fails every claim) of every unclaimed invitation whose window ended: nothing can claim it
 * any more. The invitation stays as it was (not withdrawn, so it still reads as expired), and each
 * row is changed only while it is still unclaimed, under the staff lock a claim also takes.
 * Answers how many.
 */
export async function discardExpiredInvitationProofs(
  scope: BusinessScope,
  by: Actor,
  now: Date,
  limit = 200,
): Promise<number> {
  await lockStaff(scope);
  const cutoff = new Date(now.getTime() - PROOF_GRACE_MS);
  const stale = await scope.tx
    .select({ id: loginIdentities.id })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        isNotNull(loginIdentities.inviteContact),
        ne(loginIdentities.inviteContact, PROOF_DISCARDED),
        isNull(loginIdentities.subject),
        isNull(loginIdentities.revokedAt),
        lte(loginIdentities.inviteExpiresAt, cutoff),
      ),
    )
    .orderBy(loginIdentities.id)
    .limit(limit);
  let cleared = 0;
  for (const { id } of stale) {
    const [row] = await scope.tx
      .update(loginIdentities)
      .set({ inviteContact: PROOF_DISCARDED })
      .where(
        and(
          eq(loginIdentities.businessId, scope.businessId),
          eq(loginIdentities.id, id),
          isNotNull(loginIdentities.inviteContact),
          ne(loginIdentities.inviteContact, PROOF_DISCARDED),
          isNull(loginIdentities.subject),
          isNull(loginIdentities.revokedAt),
          lte(loginIdentities.inviteExpiresAt, cutoff),
        ),
      )
      .returning({ partyId: loginIdentities.partyId, provider: loginIdentities.provider });
    if (!row) continue;
    await appendEvent(scope, {
      type: 'login.proof_discarded',
      actor: by,
      subjectId: id,
      payload: { partyId: row.partyId, provider: row.provider },
      idempotencyKey: `login.proof_discarded:${id}`,
      partyId: row.partyId,
    });
    cleared += 1;
  }
  return cleared;
}

/**
 * Withdraw a person's logins: every invitation not yet accepted, and with `linked` every login they
 * sign in with too. Each is `revokeLogin`, so each is its own event. Answers how many went.
 */
export async function revokeLoginsOf(
  scope: BusinessScope,
  change: {
    partyId: string;
    by: Actor;
    linked: boolean;
    /**
     * Which unclaimed invitations go: `staff` ones (they carry a role), `ordinary` ones (a
     * handyman's, a landlord's), `keep-staff-invitations` (everything but those), or all when absent. A resend withdraws only its own kind.
     */
    purpose?: 'staff' | 'ordinary' | 'keep-staff-invitations';
  },
  now: Date = new Date(),
): Promise<number> {
  if (!isUuid(change.partyId)) return 0;
  const live = await scope.tx
    .select({ id: loginIdentities.id })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.partyId, change.partyId),
        isNull(loginIdentities.revokedAt),
        ...(change.linked ? [] : [isNull(loginIdentities.subject)]),
        ...(change.purpose === 'staff' ? [isNotNull(loginIdentities.inviteRole)] : []),
        ...(change.purpose === 'ordinary' ? [isNull(loginIdentities.inviteRole)] : []),
        ...(change.purpose === 'keep-staff-invitations'
          ? [or(isNotNull(loginIdentities.subject), isNull(loginIdentities.inviteRole))!]
          : []),
      ),
    )
    .orderBy(loginIdentities.id);
  let revoked = 0;
  for (const { id } of live)
    if ((await revokeLogin(scope, { loginId: id, by: change.by }, now)).revoked) revoked += 1;
  return revoked;
}

/**
 * Where each person's sign-in stands (`HANDYMAN_LOGIN_STATES`): a live linked login is `signed_in`;
 * else their newest unwithdrawn invitation is `invited` until it runs out, then `expired`; else `none`.
 * `expiresAt` is the live invitation's end, null otherwise.
 */
export async function loginStates(
  scope: BusinessScope,
  partyIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, { state: HandymanLoginState; expiresAt: Date | null }>> {
  const states = new Map<string, { state: HandymanLoginState; expiresAt: Date | null }>();
  for (const partyId of partyIds) states.set(partyId, { state: 'none', expiresAt: null });
  if (!partyIds.length) return states;
  const rows = await scope.tx
    .select({
      partyId: loginIdentities.partyId,
      linkedAt: loginIdentities.linkedAt,
      inviteExpiresAt: loginIdentities.inviteExpiresAt,
    })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        inArray(loginIdentities.partyId, [...partyIds]),
        isNull(loginIdentities.revokedAt),
      ),
    )
    .orderBy(desc(loginIdentities.invitedAt), desc(loginIdentities.id));
  for (const row of rows) {
    const held = states.get(row.partyId)!;
    if (held.state === 'signed_in') continue;
    if (row.linkedAt) {
      states.set(row.partyId, { state: 'signed_in', expiresAt: null });
      continue;
    }
    if (held.state !== 'none' || !row.inviteExpiresAt) continue;
    states.set(
      row.partyId,
      row.inviteExpiresAt.getTime() > now.getTime()
        ? { state: 'invited', expiresAt: row.inviteExpiresAt }
        : { state: 'expired', expiresAt: null },
    );
  }
  return states;
}

/**
 * The party a login is in this business, or null: null for a login nobody linked here, an
 * invitation not yet claimed, and a login that was revoked. There is no fallback and nothing is
 * created: an unknown login is nobody.
 */
export async function resolveLogin(
  scope: BusinessScope,
  login: { provider: LoginProvider; subject: string },
): Promise<string | null> {
  if (!isProvider(login.provider) || typeof login.subject !== 'string' || !login.subject) return null;
  const [row] = await scope.tx
    .select({ partyId: loginIdentities.partyId })
    .from(loginIdentities)
    .where(and(liveLogin(scope, login.provider, login.subject), isNotNull(loginIdentities.linkedAt)));
  return row?.partyId ?? null;
}

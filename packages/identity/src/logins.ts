import { randomUUID } from 'node:crypto';
import { isUuid, LOGIN_PROVIDERS, type Actor, type LoginProvider } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';

const { loginIdentities, parties } = schema;

/** How long an invitation can be claimed for, unless the inviter says otherwise. */
export const INVITE_LIFETIME_DAYS = 7;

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
}

/**
 * Invite a person to sign in: the only way a new login comes to mean anyone here. It records an
 * unclaimed login identity for the party; the id it returns goes out with the provider's invitation
 * (`clerkInvitationMetadata`) and comes back when the invited person signs up (`claimLogin`).
 *
 * It grants nothing by itself: what the person may do once signed in is their role assignments.
 */
export async function inviteLogin(
  scope: BusinessScope,
  invitation: LoginInvitation,
  now: Date = new Date(),
): Promise<{ loginId: string; expiresAt: Date }> {
  checkProvider(invitation.provider);
  await requirePerson(scope, invitation.partyId);
  const expiresAt = invitation.expiresAt ?? new Date(now.getTime() + INVITE_LIFETIME_DAYS * 86_400_000);
  if (!(expiresAt.getTime() > now.getTime())) throw new TypeError('an invitation must expire in the future');

  const loginId = randomUUID();
  await scope.tx.insert(loginIdentities).values({
    id: loginId,
    businessId: scope.businessId,
    partyId: invitation.partyId,
    provider: invitation.provider,
    invitedBy: invitation.by,
    invitedAt: now,
    inviteExpiresAt: expiresAt,
  });
  await appendEvent(scope, {
    type: 'login.invited',
    actor: invitation.by,
    subjectId: loginId,
    payload: { partyId: invitation.partyId, provider: invitation.provider },
    idempotencyKey: `login.invited:${loginId}`,
    partyId: invitation.partyId,
  });
  return { loginId, expiresAt };
}

export interface LoginClaim {
  loginId: string;
  provider: LoginProvider;
  /** The provider's id for the login that accepted the invitation. */
  subject: string;
  /** Who is recording the claim (the provider's webhook). */
  by: Actor;
}

/**
 * `linked`: the invitation is now this login's. `already_linked`: it already was, and nothing
 * changed. `refused`: there is no such invitation here, or it has expired, been revoked or been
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

  const [held] = await scope.tx
    .select({ id: loginIdentities.id })
    .from(loginIdentities)
    .where(liveLogin(scope, claim.provider, claim.subject));
  if (held) return held.id === claim.loginId ? 'already_linked' : 'refused';

  const [row] = await scope.tx
    .update(loginIdentities)
    .set({ subject: claim.subject, linkedAt: now })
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
    .returning({ partyId: loginIdentities.partyId });
  if (!row) return 'refused';
  await appendEvent(scope, {
    type: 'login.linked',
    actor: claim.by,
    subjectId: claim.loginId,
    payload: { partyId: row.partyId, provider: claim.provider },
    idempotencyKey: `login.linked:${claim.loginId}`,
    partyId: row.partyId,
  });
  return 'linked';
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
    .set({ revokedAt: now, revokedBy: change.by })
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

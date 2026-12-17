/**
 * The people who run the business: inviting one with a staff role, listing who holds which, and
 * taking a role or every login away. It is `inviteLogin`, `assignRole`, `revokeRole` and
 * `revokeLoginsOf` put together, with the one rule they do not hold alone: the business keeps an
 * owner who can sign in.
 *
 * An invitation gives nothing until it is claimed; claiming it assigns the role (`claimLogin`).
 * Who may do any of this is the caller's `can(principal, 'roles.manage')`, never a role's name.
 * Every write takes the business's staff lock first (`lockStaff`), so two at once are done one
 * after the other and the last-owner rule reads what the first left.
 */
import {
  STAFF_ROLES,
  type Actor,
  type HandymanLoginState,
  type StaffRefusal,
  type StaffRole,
  type StagingAllowlist,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { parseEmail, parsePhone } from './addresses';
import { contactDigest, inviteLogin, loginStates, lockStaff, revokeLogin, revokeLoginsOf } from './logins';
import { addressesOfParties, createParty, findPartyByAddress } from './parties';
import { revokeRole } from './roles';

const { loginIdentities, parties, roleAssignments } = schema;

export class StaffRefusedError extends Error {
  constructor(readonly refusal: StaffRefusal) {
    super(refusal);
    this.name = 'StaffRefusedError';
  }
}

const isStaffRole = (value: string): value is StaffRole => (STAFF_ROLES as readonly string[]).includes(value);

export type StaffInvitation = {
  role: StaffRole;
  by: Actor;
  email?: string | undefined;
  phone?: string | undefined;
  /** Staging only: the testers who may be added. */
  allow?: StagingAllowlist | undefined;
} & ({ partyId: string } | { name: string });

/**
 * Invite a person to hold a staff role: someone already listed as staff, by their record, or a new
 * person (one already on record under that address is that person, so someone who is a handyman too
 * keeps one party). The invitation names the one email address or phone number it goes to, and only
 * a login that provider-verified exactly that contact can first claim it. Someone who already signs
 * in needs no contact: only that login can take it. Someone listed as staff who has none must be
 * given a destination, else the invitation is refused rather than issued unusable. Their earlier
 * staff invitation is withdrawn, so one is live at a time; a handyman's or landlord's is left alone.
 */
export async function inviteStaff(
  scope: BusinessScope,
  invitation: StaffInvitation,
  now: Date = new Date(),
): Promise<{
  partyId: string;
  loginId: string;
  token: string;
  expiresAt: Date;
  /** Where it is sent: the contact it names, or null for someone who already signs in. */
  to: { kind: 'email' | 'phone_e164'; value: string } | null;
}> {
  await lockStaff(scope);
  const typed = invitation.email || invitation.phone;
  const address = typed
    ? invitation.email
      ? ({ kind: 'email', value: parseEmail(invitation.email) } as const)
      : ({ kind: 'phone_e164', value: parsePhone(invitation.phone ?? '') } as const)
    : null;
  if (typed && !address?.value) throw new StaffRefusedError('contact_invalid');
  const to = address?.value ? { kind: address.kind, value: address.value } : null;
  const { allow } = invitation;
  if (to && allow && !(to.kind === 'email' ? allow.emails : allow.phones).includes(to.value))
    throw new StaffRefusedError('not_allowed_in_staging');

  let partyId: string;
  if ('partyId' in invitation) {
    partyId = invitation.partyId;
    if (!(await listStaff(scope, now, partyId)).length) throw new StaffRefusedError('not_staff');
    if (to) {
      const holder = await findPartyByAddress(scope, to);
      if (holder && holder.partyId !== partyId) throw new StaffRefusedError('contact_taken');
      // An unsaved address another record is already invited at stays that record's.
      const pending = await partyInvitedAt(scope, to.value, now);
      if (pending && pending !== partyId) throw new StaffRefusedError('contact_taken');
    }
  } else {
    if (!to) throw new StaffRefusedError('contact_invalid');
    const held = await findPartyByAddress(scope, to);
    // An unsaved address names no party, so a repeated invitation to it finds its earlier one by the
    // proof it was issued with. Reusing that record lets the replacement withdraw the earlier grant.
    const pending = await partyInvitedAt(scope, to.value, now);
    // The address was saved on one record after another was invited at it: neither may take it over.
    if (held && pending && held.partyId !== pending) throw new StaffRefusedError('contact_taken');
    partyId =
      held?.partyId ??
      pending ??
      (await createParty(scope, { displayName: invitation.name, createdFrom: 'staff', by: invitation.by }));
  }
  // Who proves a claim follows the party as it stands now, whichever form named them.
  const [linked] = await scope.tx
    .select({ id: loginIdentities.id })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        eq(loginIdentities.partyId, partyId),
        isNull(loginIdentities.revokedAt),
        isNotNull(loginIdentities.linkedAt),
      ),
    );
  const signsIn = Boolean(linked);
  if (!signsIn && !to) throw new StaffRefusedError('contact_needed');
  await revokeLoginsOf(scope, { partyId, by: invitation.by, linked: false, purpose: 'staff' }, now);
  const made = await inviteLogin(
    scope,
    {
      partyId,
      provider: 'clerk',
      by: invitation.by,
      role: invitation.role,
      ...(to && !signsIn ? { contact: to.value } : {}),
    },
    now,
  );
  return { partyId, ...made, to };
}

async function partyInvitedAt(scope: BusinessScope, contact: string, now: Date): Promise<string | null> {
  const rows = await scope.tx
    .select({
      id: loginIdentities.id,
      partyId: loginIdentities.partyId,
      proof: loginIdentities.inviteContact,
    })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        isNull(loginIdentities.revokedAt),
        isNull(loginIdentities.subject),
        isNotNull(loginIdentities.inviteRole),
        isNotNull(loginIdentities.inviteContact),
        gt(loginIdentities.inviteExpiresAt, now),
      ),
    );
  return rows.find((r) => r.proof === contactDigest(scope.businessId, r.id, contact))?.partyId ?? null;
}

export interface StaffMember {
  partyId: string;
  name: string;
  contact: string | null;
  roles: StaffRole[];
  /** The role a live, unclaimed staff invitation will give them, whatever else their sign-in is. */
  invitedAs: StaffRole | null;
  /** The live invitation `invitedAs` and `inviteExpiresAt` describe. */
  invitationId: string | null;
  login: HandymanLoginState;
  inviteExpiresAt: Date | null;
}

/**
 * Everyone who holds a staff role or has a staff invitation not yet accepted, by name; or, given
 * `only`, that one person when they are one.
 */
export async function listStaff(
  scope: BusinessScope,
  now: Date = new Date(),
  only?: string,
): Promise<StaffMember[]> {
  const onlyRoles = only ? [eq(roleAssignments.partyId, only)] : [];
  const onlyLogins = only ? [eq(loginIdentities.partyId, only)] : [];
  const held = await scope.tx
    .select({ partyId: roleAssignments.partyId, role: roleAssignments.role })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        isNull(roleAssignments.revokedAt),
        inArray(roleAssignments.role, [...STAFF_ROLES]),
        ...onlyRoles,
      ),
    );
  const invites = await scope.tx
    .select({
      id: loginIdentities.id,
      partyId: loginIdentities.partyId,
      role: loginIdentities.inviteRole,
      expiresAt: loginIdentities.inviteExpiresAt,
    })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        isNull(loginIdentities.revokedAt),
        isNull(loginIdentities.subject),
        isNotNull(loginIdentities.inviteRole),
        ...onlyLogins,
      ),
    )
    .orderBy(desc(loginIdentities.invitedAt), desc(loginIdentities.id));
  const live = invites.filter((i) => i.expiresAt && i.expiresAt.getTime() > now.getTime());
  const ids = [...new Set([...held.map((r) => r.partyId), ...invites.map((r) => r.partyId)])];
  if (!ids.length) return [];
  const people = await scope.tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)));
  const states = await loginStates(scope, ids, now);
  const addresses = await addressesOfParties(scope, ids);
  const members = people.map((person): StaffMember => {
    const roles = held
      .filter((r) => r.partyId === person.id && isStaffRole(r.role))
      .map((r) => r.role as StaffRole);
    const pending = live.find((r) => r.partyId === person.id);
    return {
      partyId: person.id,
      name: person.name,
      contact: addresses.get(person.id)?.[0]?.value ?? null,
      roles: STAFF_ROLES.filter((r) => roles.includes(r)),
      invitedAs: pending?.role && isStaffRole(pending.role) ? pending.role : null,
      invitationId: pending?.id ?? null,
      login: states.get(person.id)!.state,
      inviteExpiresAt: pending?.expiresAt ?? null,
    };
  });
  // A person whose only trace is an invitation that has run out is not listed as staff.
  return members
    .filter((m) => m.roles.length || m.invitedAs || m.login === 'expired')
    .sort((a, b) => a.name.localeCompare(b.name) || a.partyId.localeCompare(b.partyId));
}

/** Whether another owner holds the role and can sign in: the business is never left without one. */
async function otherOwnerCanSignIn(scope: BusinessScope, partyId: string): Promise<boolean> {
  const owners = await scope.tx
    .select({ partyId: roleAssignments.partyId })
    .from(roleAssignments)
    .innerJoin(
      loginIdentities,
      and(
        eq(loginIdentities.businessId, roleAssignments.businessId),
        eq(loginIdentities.partyId, roleAssignments.partyId),
      ),
    )
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.role, 'owner'),
        isNull(roleAssignments.revokedAt),
        isNull(loginIdentities.revokedAt),
        isNotNull(loginIdentities.linkedAt),
      ),
    );
  return owners.some((o) => o.partyId !== partyId);
}

export type StaffRevocation = { partyId: string; by: Actor } & (
  { what: 'role'; role: StaffRole } | { what: 'logins' } | { what: 'invitation'; invitationId: string }
);

/**
 * Take one staff role from a person, cancel only their live staff invitation, or withdraw every login of theirs, invitations included, so
 * their next request is refused. Taking a role also withdraws a staff invitation to that role, so
 * a link already sent cannot give it back. Refused for someone who is not staff, and for the last
 * owner who can sign in: neither removing nor demoting them is allowed.
 */
export async function revokeStaff(
  scope: BusinessScope,
  change: StaffRevocation,
  now: Date = new Date(),
): Promise<void> {
  await lockStaff(scope);
  const [standing] = await listStaff(scope, now, change.partyId);
  if (!standing) throw new StaffRefusedError('not_staff');
  if (change.what === 'role' && !standing.roles.includes(change.role))
    throw new StaffRefusedError('not_staff');
  // A request made about an invitation that has since been replaced or withdrawn touches nothing.
  if (change.what === 'invitation' && standing.invitationId !== change.invitationId)
    throw new StaffRefusedError('not_staff');
  const losesOwner = change.what === 'logins' || (change.what === 'role' && change.role === 'owner');
  if (losesOwner && standing.roles.includes('owner') && !(await otherOwnerCanSignIn(scope, change.partyId)))
    throw new StaffRefusedError('last_owner');
  if (change.what === 'invitation') {
    await revokeLoginsOf(
      scope,
      { partyId: change.partyId, by: change.by, linked: false, purpose: 'staff' },
      now,
    );
  } else if (change.what === 'role') {
    await revokeRole(scope, { partyId: change.partyId, role: change.role, by: change.by });
    const pending = await scope.tx
      .select({ id: loginIdentities.id })
      .from(loginIdentities)
      .where(
        and(
          eq(loginIdentities.businessId, scope.businessId),
          eq(loginIdentities.partyId, change.partyId),
          eq(loginIdentities.inviteRole, change.role),
          isNull(loginIdentities.subject),
          isNull(loginIdentities.revokedAt),
        ),
      );
    for (const { id } of pending) await revokeLogin(scope, { loginId: id, by: change.by }, now);
  } else await revokeLoginsOf(scope, { partyId: change.partyId, by: change.by, linked: true }, now);
}

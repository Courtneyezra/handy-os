/**
 * The people who run the business: inviting one with a staff role, listing who holds which, and
 * taking a role or every login away. It is `inviteLogin`, `assignRole`, `revokeRole` and
 * `revokeLoginsOf` put together, with the one rule they do not hold alone: the business keeps an
 * owner who can sign in.
 *
 * An invitation gives nothing until it is claimed; claiming it assigns the role (`claimLogin`).
 * Who may do any of this is the caller's `can(principal, 'roles.manage')`, never a role's name.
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
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { parseEmail, parsePhone } from './addresses';
import { inviteLogin, loginStates, revokeLoginsOf } from './logins';
import { addIdentifier, addressesOfParties, createParty, findPartyByAddress } from './parties';
import { revokeRole } from './roles';

const { loginIdentities, parties, roleAssignments } = schema;

export class StaffRefusedError extends Error {
  constructor(readonly refusal: StaffRefusal) {
    super(refusal);
    this.name = 'StaffRefusedError';
  }
}

const isStaffRole = (value: string): value is StaffRole => (STAFF_ROLES as readonly string[]).includes(value);

export interface StaffInvitation {
  name: string;
  email?: string | undefined;
  phone?: string | undefined;
  role: StaffRole;
  by: Actor;
  /** Staging only: the testers who may be added. */
  allow?: StagingAllowlist | undefined;
}

/**
 * Invite a person to hold a staff role. A person already on record under that email or phone is
 * invited as they are, so someone who is a handyman too keeps one party. An invitation they have
 * not accepted is withdrawn, so one is live at a time.
 */
export async function inviteStaff(
  scope: BusinessScope,
  invitation: StaffInvitation,
  now: Date = new Date(),
): Promise<{ partyId: string; token: string; expiresAt: Date }> {
  const address = invitation.email
    ? ({ kind: 'email', value: parseEmail(invitation.email) } as const)
    : ({ kind: 'phone_e164', value: parsePhone(invitation.phone ?? '') } as const);
  if (!address.value) throw new StaffRefusedError('contact_invalid');
  const typed = { kind: address.kind, value: address.value };
  const { allow } = invitation;
  if (allow && !(address.kind === 'email' ? allow.emails : allow.phones).includes(address.value))
    throw new StaffRefusedError('not_allowed_in_staging');

  const held = await findPartyByAddress(scope, typed);
  let partyId = held?.partyId;
  if (!partyId) {
    partyId = await createParty(scope, {
      displayName: invitation.name,
      createdFrom: 'staff',
      by: invitation.by,
    });
    await addIdentifier(scope, { partyId, address: typed, source: 'staff', by: invitation.by });
  }
  await revokeLoginsOf(scope, { partyId, by: invitation.by, linked: false }, now);
  const { token, expiresAt } = await inviteLogin(
    scope,
    { partyId, provider: 'clerk', by: invitation.by, role: invitation.role },
    now,
  );
  return { partyId, token, expiresAt };
}

export interface StaffMember {
  partyId: string;
  name: string;
  contact: string | null;
  roles: StaffRole[];
  invitedAs: StaffRole | null;
  login: HandymanLoginState;
  inviteExpiresAt: Date | null;
}

/** Everyone who holds a staff role or has an invitation to one not yet accepted, by name. */
export async function listStaff(scope: BusinessScope, now: Date = new Date()): Promise<StaffMember[]> {
  const held = await scope.tx
    .select({ partyId: roleAssignments.partyId, role: roleAssignments.role })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        isNull(roleAssignments.revokedAt),
        inArray(roleAssignments.role, [...STAFF_ROLES]),
      ),
    );
  const invited = await scope.tx
    .select({ partyId: loginIdentities.partyId, role: loginIdentities.inviteRole })
    .from(loginIdentities)
    .where(
      and(
        eq(loginIdentities.businessId, scope.businessId),
        isNull(loginIdentities.revokedAt),
        isNull(loginIdentities.subject),
        isNotNull(loginIdentities.inviteRole),
      ),
    );
  const ids = [...new Set([...held.map((r) => r.partyId), ...invited.map((r) => r.partyId)])];
  if (!ids.length) return [];
  const people = await scope.tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)));
  const states = await loginStates(scope, ids, now);
  const addresses = await addressesOfParties(scope, ids);
  const members = people.map((person): StaffMember => {
    const state = states.get(person.id)!;
    const roles = held
      .filter((r) => r.partyId === person.id && isStaffRole(r.role))
      .map((r) => r.role as StaffRole);
    const pending = invited.find((r) => r.partyId === person.id);
    return {
      partyId: person.id,
      name: person.name,
      contact: addresses.get(person.id)?.[0]?.value ?? null,
      roles: STAFF_ROLES.filter((r) => roles.includes(r)),
      invitedAs:
        state.state === 'invited' && pending?.role && isStaffRole(pending.role) ? pending.role : null,
      login: state.state,
      inviteExpiresAt: state.expiresAt,
    };
  });
  return members.sort((a, b) => a.name.localeCompare(b.name) || a.partyId.localeCompare(b.partyId));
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

async function holdsOwner(scope: BusinessScope, partyId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.partyId, partyId),
        eq(roleAssignments.role, 'owner'),
        isNull(roleAssignments.revokedAt),
      ),
    );
  return Boolean(row);
}

export type StaffRevocation = { partyId: string; by: Actor } & (
  { what: 'role'; role: StaffRole } | { what: 'logins' }
);

/**
 * Take one staff role from a person, or withdraw every login of theirs, invitations included, so
 * their next request is refused. Refused for someone who is not staff, and for the last owner who
 * can sign in: neither removing nor demoting them is allowed.
 */
export async function revokeStaff(
  scope: BusinessScope,
  change: StaffRevocation,
  now: Date = new Date(),
): Promise<void> {
  const standing = (await listStaff(scope, now)).find((m) => m.partyId === change.partyId);
  if (!standing) throw new StaffRefusedError('not_staff');
  const losesOwner = change.what === 'logins' || change.role === 'owner';
  if (
    losesOwner &&
    (await holdsOwner(scope, change.partyId)) &&
    !(await otherOwnerCanSignIn(scope, change.partyId))
  )
    throw new StaffRefusedError('last_owner');
  if (change.what === 'role') {
    if (!standing.roles.includes(change.role)) throw new StaffRefusedError('not_staff');
    await revokeRole(scope, { partyId: change.partyId, role: change.role, by: change.by });
  } else await revokeLoginsOf(scope, { partyId: change.partyId, by: change.by, linked: true }, now);
}

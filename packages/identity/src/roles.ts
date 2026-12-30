import { randomUUID } from 'node:crypto';
import { isRole, isUuid, roleGrants, type Actor, type Role } from '@handy-os/contracts';
import { appendEvent, lockBusinessCapacity, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { Principal } from './permissions';

const { parties, roleAssignments } = schema;

export interface RoleChange {
  partyId: string;
  role: Role;
  /** Who is making the change. */
  by: Actor;
}

function check(change: RoleChange): void {
  if (!isUuid(change.partyId)) throw new TypeError('a role is held by a party: partyId must be a uuid');
  if (!isRole(change.role)) throw new TypeError(`${JSON.stringify(change.role)} is not a role`);
}

const live = (scope: BusinessScope, partyId: string) =>
  and(
    eq(roleAssignments.businessId, scope.businessId),
    eq(roleAssignments.partyId, partyId),
    isNull(roleAssignments.revokedAt),
  );

/**
 * A role that may answer offers decides who takes work, so changing it waits for a reader of capacity
 * (`lockCapacity`); any other role leaves the diaries as they are.
 */
const lockIfItDecidesWhoTakesWork = async (scope: BusinessScope, role: Role) => {
  if (roleGrants(role, 'offers.respond')) await lockBusinessCapacity(scope);
};

/**
 * Give a party a role in this business. Granting a role the party already holds changes nothing and
 * records nothing; `assigned` says which happened.
 */
export async function assignRole(
  scope: BusinessScope,
  change: RoleChange,
): Promise<{ assignmentId: string; assigned: boolean }> {
  check(change);
  await lockIfItDecidesWhoTakesWork(scope, change.role);
  const [held] = await scope.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(and(live(scope, change.partyId), eq(roleAssignments.role, change.role)));
  if (held) return { assignmentId: held.id, assigned: false };

  const assignmentId = randomUUID();
  await scope.tx.insert(roleAssignments).values({
    id: assignmentId,
    businessId: scope.businessId,
    partyId: change.partyId,
    role: change.role,
    grantedBy: change.by,
  });
  await appendEvent(scope, {
    type: 'role.assigned',
    actor: change.by,
    subjectId: assignmentId,
    payload: { partyId: change.partyId, role: change.role },
    idempotencyKey: `role.assigned:${assignmentId}`,
    partyId: change.partyId,
  });
  return { assignmentId, assigned: true };
}

/** Take a role away. The row stays as history, marked with who revoked it and when. */
export async function revokeRole(scope: BusinessScope, change: RoleChange): Promise<{ revoked: boolean }> {
  check(change);
  await lockIfItDecidesWhoTakesWork(scope, change.role);
  const [row] = await scope.tx
    .update(roleAssignments)
    .set({ revokedAt: new Date(), revokedBy: change.by })
    .where(and(live(scope, change.partyId), eq(roleAssignments.role, change.role)))
    .returning({ id: roleAssignments.id });
  if (!row) return { revoked: false };
  await appendEvent(scope, {
    type: 'role.revoked',
    actor: change.by,
    subjectId: row.id,
    payload: { partyId: change.partyId, role: change.role },
    idempotencyKey: `role.revoked:${row.id}`,
    partyId: change.partyId,
  });
  return { revoked: true };
}

/**
 * Who a party is in this business: the roles they hold now. Null when the business has no such
 * party, or the party has been merged into another. A role the code does not know is dropped, so an
 * unrecognised row grants nothing: fail closed.
 */
export async function loadPrincipal(scope: BusinessScope, partyId: string): Promise<Principal | null> {
  if (!isUuid(partyId)) return null;
  const [party] = await scope.tx
    .select({ mergedInto: parties.mergedIntoPartyId })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  if (!party || party.mergedInto) return null;
  const held = await scope.tx
    .select({ role: roleAssignments.role })
    .from(roleAssignments)
    .where(live(scope, partyId));
  const roles = held.map((r) => r.role as unknown).filter(isRole);
  return { businessId: scope.businessId, partyId, roles: [...new Set(roles)].sort() };
}

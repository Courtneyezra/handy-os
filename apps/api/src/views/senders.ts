/**
 * Who a turn reads as on Ben's desk: the customer for an inbound turn, and for an outbound one whoever
 * stood behind it (`turns.approver`): the desk's agent, a handyman, a member of staff, or the
 * business's own automatic messages. A fixed read over the rows.
 */
import { ROLE_CAPABILITIES, ROLES, type MessageSender } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

const { parties, roleAssignments } = schema;

/** Roles that take offers: a party holding one is a handyman. Asked of the role table, never a role's name. */
const HANDYMAN_ROLES = ROLES.filter((role) => ROLE_CAPABILITIES[role].includes('offers.respond'));

export interface Sender {
  from: MessageSender;
  /** The handyman's or staff member's name. */
  fromName: string | null;
}

const partyOf = (approver: string | null) =>
  approver?.startsWith('party:') ? approver.slice('party:'.length) : null;

/** Reads who each approver is, once, and answers for any turn after that. */
export async function readSenders(
  scope: BusinessScope,
  approvers: ReadonlyArray<string | null>,
): Promise<(turn: { direction: 'inbound' | 'outbound'; approver: string | null }) => Sender> {
  const ids = [...new Set(approvers.flatMap((approver) => partyOf(approver) ?? []))];
  const names = new Map(
    ids.length
      ? (
          await scope.tx
            .select({ id: parties.id, name: parties.displayName })
            .from(parties)
            .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)))
        ).map((row) => [row.id, row.name])
      : [],
  );
  const handymen = new Set(
    ids.length && HANDYMAN_ROLES.length
      ? (
          await scope.tx
            .select({ partyId: roleAssignments.partyId })
            .from(roleAssignments)
            .where(
              and(
                eq(roleAssignments.businessId, scope.businessId),
                inArray(roleAssignments.partyId, ids),
                inArray(roleAssignments.role, HANDYMAN_ROLES),
                isNull(roleAssignments.revokedAt),
              ),
            )
        ).map((row) => row.partyId)
      : [],
  );
  return (turn) => {
    if (turn.direction === 'inbound') return { from: 'customer', fromName: null };
    const partyId = partyOf(turn.approver);
    if (partyId)
      return { from: handymen.has(partyId) ? 'handyman' : 'staff', fromName: names.get(partyId) ?? null };
    return { from: turn.approver?.startsWith('agent:') ? 'ai' : 'system', fromName: null };
  };
}

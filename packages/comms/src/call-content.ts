import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, or } from 'drizzle-orm';

export async function callContentAllowed(
  scope: BusinessScope,
  call: Pick<typeof schema.calls.$inferSelect, 'id' | 'partyId' | 'turnId' | 'providerCallId'>,
): Promise<boolean> {
  const { bridgeCalls, parties, turns, maskedSessions } = schema;
  const bridgeWhere = and(
    eq(bridgeCalls.businessId, scope.businessId),
    or(
      eq(bridgeCalls.callId, call.id),
      eq(bridgeCalls.parentCallSid, call.providerCallId),
      eq(bridgeCalls.customerCallSid, call.providerCallId),
    ),
  );
  const bridges = await scope.tx.select().from(bridgeCalls).where(bridgeWhere);
  const masked = call.turnId
    ? await scope.tx
        .select({ customerPartyId: maskedSessions.customerPartyId })
        .from(turns)
        .innerJoin(
          maskedSessions,
          and(eq(maskedSessions.businessId, turns.businessId), eq(maskedSessions.jobId, turns.jobId)),
        )
        .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, call.turnId)))
    : [];
  const partyIds = [
    ...new Set(
      [
        call.partyId,
        ...bridges.map((bridge) => bridge.customerPartyId),
        ...masked.map((session) => session.customerPartyId),
      ].filter((id): id is string => id !== null),
    ),
  ];
  if (partyIds.length) {
    const people = await scope.tx
      .select({ erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, partyIds)))
      .orderBy(parties.id)
      .for('update');
    if (people.some((party) => party.erasedAt !== null)) return false;
  }
  const current = await scope.tx.select().from(bridgeCalls).where(bridgeWhere).for('update');
  if (current.some((bridge) => bridge.redactedAt !== null)) return false;
  const turnIds = [
    ...new Set(
      [call.turnId, ...current.map((bridge) => bridge.turnId)].filter((id): id is string => id !== null),
    ),
  ];
  if (!turnIds.length) return true;
  const records = await scope.tx
    .select({ redactedAt: turns.redactedAt })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, turnIds)))
    .orderBy(turns.id)
    .for('update');
  return records.every((turn) => turn.redactedAt === null);
}

import { notLandlordJoin, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gt, max } from 'drizzle-orm';

export async function hasNewerInbound(scope: BusinessScope, conversationId: string, sequence: number) {
  const [input] = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .innerJoin(
      schema.events,
      and(
        eq(schema.events.businessId, schema.turns.businessId),
        eq(schema.events.subjectId, schema.turns.id),
        eq(schema.events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'inbound'),
        notLandlordJoin,
        gt(schema.events.seq, sequence),
      ),
    )
    .limit(1);
  return !!input;
}

export async function customerInputSequence(scope: BusinessScope, partyId: string): Promise<number> {
  const [input] = await scope.tx
    .select({ seq: max(schema.events.seq) })
    .from(schema.events)
    .innerJoin(
      schema.turns,
      and(
        eq(schema.turns.businessId, schema.events.businessId),
        eq(schema.turns.id, schema.events.subjectId),
      ),
    )
    .innerJoin(
      schema.conversations,
      and(
        eq(schema.conversations.businessId, schema.turns.businessId),
        eq(schema.conversations.id, schema.turns.conversationId),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.recorded'),
        eq(schema.turns.direction, 'inbound'),
        notLandlordJoin,
        eq(schema.conversations.partyId, partyId),
      ),
    );
  return input?.seq ?? 0;
}

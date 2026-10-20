import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gt } from 'drizzle-orm';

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
        gt(schema.events.seq, sequence),
      ),
    )
    .limit(1);
  return !!input;
}

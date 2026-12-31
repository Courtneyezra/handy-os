import { and, eq, notInArray } from 'drizzle-orm';
import { systemActor, type Channel } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { optOutsOfParty, recordReminderOptOutOffer, reminderOptOutOffered } from '@handy-os/identity';

const { conversations, turns } = schema;

/**
 * Whether the desk's reply now going is the customer's first in a new chat, the moment the reminder
 * opt-out is offered (HAO-1956). A customer already offered, one the desk has written to before (a
 * chat begun before the offer existed gets no reminder, never a late offer) and one holding a stop
 * (the gate lets only the stop's own lines through) are not offered it.
 */
export async function reminderOfferDue(scope: BusinessScope, partyId: string): Promise<boolean> {
  if (await reminderOptOutOffered(scope, partyId)) return false;
  if ((await optOutsOfParty(scope, partyId)).length) return false;
  const [earlier] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(conversations.partyId, partyId),
        eq(turns.direction, 'outbound'),
        notInArray(turns.status, ['failed']),
      ),
    )
    .limit(1);
  return !earlier;
}

/** The desk's `reminderOffer` port over one business's database. */
export function reminderOfferPort(db: Database, context: BusinessContext) {
  return {
    due: (partyId: string) => withBusiness(db, context, (scope) => reminderOfferDue(scope, partyId)),
    record: async (partyId: string, channel: Channel, at: Date) => {
      await withBusiness(db, context, (scope) =>
        recordReminderOptOutOffer(scope, {
          partyId,
          via: 'desk_reply',
          by: systemActor('desk'),
          channel,
          at,
        }),
      );
    },
  };
}

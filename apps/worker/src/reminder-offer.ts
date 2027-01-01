import { and, eq, notInArray } from 'drizzle-orm';
import { REMINDER_OPT_OUT_LINE, REMINDER_OPT_OUT_LINE_KIND } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { optOutsOfParty, reminderOptOutOffered } from '@handy-os/identity';

const { conversations, turns } = schema;

/**
 * Whether the reply now going is the customer's first from us, the moment the reminder opt-out is
 * offered (HAO-1956). A customer already shown it, one we have written to before (a chat begun before
 * the offer existed gets no reminder, never a late offer) and one holding any opt-out are not offered it.
 * A reply that failed to go does not count as having written to them.
 */
export async function reminderOfferDue(
  scope: BusinessScope,
  partyId: string,
  channel: string,
): Promise<boolean> {
  // A text has a segment cap the line would break, so it is never offered there; a customer reached only
  // by text is never offered the refusal, and so gets no reminder.
  if (channel === 'sms') return false;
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

/** The fixed line a first reply carries, as the gate keeps it with the send. */
export const REMINDER_OFFER_LINE = {
  kind: REMINDER_OPT_OUT_LINE_KIND,
  text: REMINDER_OPT_OUT_LINE,
  kbId: null,
} as const;

/** The desk's `reminderOffer` port over one business's database. */
export function reminderOfferPort(db: Database, context: BusinessContext) {
  return {
    due: (partyId: string, channel: string) =>
      withBusiness(db, context, (scope) => reminderOfferDue(scope, partyId, channel)),
  };
}

/**
 * A handyman WhatsApp has refused as not its recipient has one card, not one per notice: nothing
 * reaches him until a notice is delivered, so each further card would ask Ben for the same call.
 */
import {
  exceptionKey,
  HANDYMAN_NOT_ON_WHATSAPP,
  HANDYMAN_NOTICE_REFUSAL,
  systemActor,
  type Actor,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { raiseHandymanNotOnWhatsApp, resolveException } from '@handy-os/desk';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { notOnWhatsApp } from './sms-policy';

const { exceptions, partyIdentifiers, turns } = schema;

/**
 * Raise the handyman's one card, or leave the open one as it stands. False when WhatsApp has not
 * refused the number, so the caller cards the notice as any other fault.
 */
export async function cardIfNotOnWhatsApp(
  scope: BusinessScope,
  input: { partyId: string; identifierId: string; conversationId: string; by: Actor; at?: Date },
): Promise<boolean> {
  if (!(await notOnWhatsApp(scope, input.identifierId))) return false;
  await raiseHandymanNotOnWhatsApp(scope, input);
  return true;
}

/** Who a message went to, and on which of their identifiers. */
export async function recipientOf(scope: BusinessScope, turnId: string) {
  const [row] = await scope.tx
    .select({
      partyId: partyIdentifiers.partyId,
      identifierId: partyIdentifiers.id,
      conversationId: turns.conversationId,
    })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  return row ?? null;
}

const NOTICE_APPROVER = systemActor('handyman_notice');

/** A delivered message that was a notice to a handyman closes his card, whatever channel carried it. */
export async function noticeReachedHandyman(
  scope: BusinessScope,
  turn: { id: string; approver: string | null },
  by: Actor,
  at: Date,
) {
  if (turn.approver !== NOTICE_APPROVER) return;
  const to = await recipientOf(scope, turn.id);
  if (to)
    await resolveException(scope, {
      key: exceptionKey.handymanNotOnWhatsApp(to.partyId),
      resolution: 'cleared',
      by,
      at,
    });
}

const PER_NOTICE = [HANDYMAN_NOT_ON_WHATSAPP, `${HANDYMAN_NOTICE_REFUSAL}sms_not_mobile`];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Close the open cards raised one per notice for a number WhatsApp refused, and raise the one card
 * for each handyman no notice has reached since, dated from the oldest it replaces.
 */
export async function gatherHandymanNoticeCards(
  scope: BusinessScope,
  input: { by: Actor; now: Date },
): Promise<number> {
  const open = await scope.tx
    .select({ key: exceptions.publicKey, raisedAt: exceptions.raisedAt, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        isNull(exceptions.resolvedAt),
        eq(exceptions.kind, 'message_unsent'),
        inArray(sql`${exceptions.context}->>'refusal'`, PER_NOTICE),
        sql`${exceptions.context}->'handymanPartyId' is null`,
      ),
    )
    .orderBy(asc(exceptions.raisedAt), asc(exceptions.id));
  let closed = 0;
  for (const card of open) {
    const turnId = card.key.slice(exceptionKey.messageUnsent('').length);
    const to = UUID.test(turnId) ? await recipientOf(scope, turnId) : null;
    if (!to) continue;
    const [reached] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, to.conversationId),
          eq(turns.approver, NOTICE_APPROVER),
          eq(turns.status, 'delivered'),
          gt(turns.occurredAt, card.raisedAt),
        ),
      )
      .limit(1);
    if (!reached) {
      // A number that cannot be texted is this card's business only while WhatsApp refuses it too.
      const refused = (card.context as { refusal: string }).refusal === HANDYMAN_NOT_ON_WHATSAPP;
      if (!refused && !(await notOnWhatsApp(scope, to.identifierId))) continue;
      await raiseHandymanNotOnWhatsApp(scope, { ...to, by: input.by, at: card.raisedAt });
    }
    if (await resolveException(scope, { key: card.key, resolution: 'cleared', by: input.by, at: input.now }))
      closed += 1;
  }
  return closed;
}

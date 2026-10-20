/**
 * The one holding reply an SMS or an email gets (WORK-PACKAGES.md WP1; PRD.md requirement 4):
 * Copy is owned by `INBOUND_HOLDING_COPY` in `@handy-os/contracts`.
 * Neither is a conversational channel in the first release, so the message lands in Ben's queue and
 * this is all the system says. It goes through the one gate, once per conversation and channel: the
 * idempotency key is the same however often the person writes again.
 */
import { inboundHoldingBody, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { raiseException } from '@handy-os/desk';
import { senderIdentityFor } from './sender-identities';

export interface HoldingReply {
  partyId: string;
  conversationId: string;
  channel: 'sms' | 'email';
  jobId?: string | null;
  preparedThrough?: string;
}

/** The send's key: one holding reply per conversation and channel. */
export const holdingReplyKey = (reply: Pick<HoldingReply, 'conversationId' | 'channel'>): string =>
  `inbound_holding:${reply.conversationId}:${reply.channel}`;

/**
 * Send the holding reply, or say why it could not go. With no WhatsApp number of its own the business
 * has nowhere to point the person, so nothing is sent; Ben's card is the answer then.
 */
export async function sendHoldingReply(
  db: Database,
  context: BusinessContext,
  reply: HoldingReply,
  deps: GateDeps,
): Promise<SendResult | { outcome: 'not_sent'; reason: 'no_whatsapp_number' }> {
  const whatsapp = await withBusiness(db, context, (scope) => senderIdentityFor(scope, 'whatsapp'));
  const result = !whatsapp
    ? { outcome: 'not_sent' as const, reason: 'no_whatsapp_number' as const }
    : await sendMessage(
        db,
        context,
        {
          sender: 'system.inbound_holding',
          ...(reply.preparedThrough ? { preparedThrough: reply.preparedThrough } : {}),
          approver: systemActor('inbound_holding'),
          toPartyId: reply.partyId,
          channel: reply.channel,
          body: inboundHoldingBody(whatsapp.address),
          idempotencyKey: holdingReplyKey(reply),
          ...(reply.jobId ? { jobId: reply.jobId } : {}),
        },
        deps,
      );
  if (result.outcome !== 'sent' && !(result.outcome === 'refused' && result.reason === 'superseded'))
    await withBusiness(db, context, (scope) =>
      raiseException(scope, {
        kind: 'held',
        key: `held:inbound_holding_failed:${reply.conversationId}:${reply.channel}`,
        reason: 'inbound_holding_failed',
        conversationId: reply.conversationId,
        jobId: reply.jobId ?? null,
        context: { failures: [result.outcome, ...('reason' in result ? [result.reason] : [])] },
        by: systemActor('inbound_holding'),
        at: (deps.now ?? (() => new Date()))(),
      }),
    );
  return result;
}

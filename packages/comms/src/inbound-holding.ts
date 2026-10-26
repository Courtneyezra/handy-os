/**
 * The one holding reply an SMS or an email gets (WORK-PACKAGES.md WP1; PRD.md requirement 4):
 * Copy is owned by `INBOUND_HOLDING_COPY` in `@handy-os/contracts`.
 * Neither is a conversational channel in the first release, so the message lands in Ben's queue and
 * this is all the system says. It goes through the one gate, once per conversation and channel: the
 * idempotency key is the same however often the person writes again.
 */
import { inboundHoldingBody, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { sendMessage, type GateDeps, type SendResult, type PreparedThrough } from './gate';
import { raiseException, emergencyDelivery } from '@handy-os/desk';
import { senderIdentityFor } from './sender-identities';

export interface HoldingReply {
  partyId: string;
  conversationId: string;
  channel: 'sms' | 'email';
  jobId?: string | null;
  preparedThrough: PreparedThrough;
  /**
   * An emergency the SMS named (ruling 273): its safety line or advice goes first, then the push to
   * ring us on the business's own number, then the holding reply. `callOnly`: the advice only says
   * we can talk them through it, which the push says better where there is a number.
   */
  emergency?: { sourceTurnId: string; advice: string; callOnly: boolean };
}

/** The send's key: one holding reply per conversation and channel. */
export const holdingReplyKey = (reply: Pick<HoldingReply, 'conversationId' | 'channel'>): string =>
  `inbound_holding:${reply.conversationId}:${reply.channel}`;

/**
 * Send the holding reply, or say why it could not go. With no WhatsApp number of its own the business
 * has nowhere to point the person, so nothing is sent; Ben's card is the answer then.
 *
 * An emergency by SMS (ruling 273) is not only pointed to WhatsApp: the safety line goes first and
 * the push to ring us on the business's number for calls, once for that message, whatever holding
 * reply the conversation has had; the pointer to WhatsApp follows where there is one, so the
 * messaging goes on there.
 */
export async function sendHoldingReply(
  db: Database,
  context: BusinessContext,
  reply: HoldingReply,
  deps: GateDeps,
): Promise<SendResult | { outcome: 'not_sent'; reason: 'no_whatsapp_number' }> {
  const [whatsapp, call] = await withBusiness(db, context, async (scope) => [
    await senderIdentityFor(scope, 'whatsapp'),
    reply.emergency ? await senderIdentityFor(scope, 'call') : null,
  ]);
  const emergency = reply.emergency
    ? emergencyDelivery({
        channel: reply.channel,
        advice: reply.emergency.advice,
        callOnly: reply.emergency.callOnly,
        number: call?.address,
        pointer: whatsapp ? inboundHoldingBody(whatsapp.address) : null,
      })
    : null;
  const result = emergency
    ? await sendMessage(
        db,
        context,
        {
          sender: 'system.inbound_holding',
          preparedThrough: reply.preparedThrough,
          approver: systemActor('inbound_holding'),
          toPartyId: reply.partyId,
          channel: emergency.channel,
          body: emergency.body,
          idempotencyKey: `${holdingReplyKey(reply)}:emergency:${[reply.preparedThrough].flat().join(',')}`,
          ...(reply.jobId ? { jobId: reply.jobId } : {}),
        },
        deps,
      )
    : !whatsapp
      ? { outcome: 'not_sent' as const, reason: 'no_whatsapp_number' as const }
      : await sendMessage(
          db,
          context,
          {
            sender: 'system.inbound_holding',
            preparedThrough: reply.preparedThrough,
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

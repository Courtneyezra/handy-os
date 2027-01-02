/**
 * The desk's gate, for real: `OutboundGate` (@handy-os/agents) over THE ONE GATE (`sendMessage` in
 * @handy-os/comms). It lives here because the gate takes the database and the business, and the
 * agents never open either.
 *
 * It decides nothing. The desk hands over the words, the fixed lines they carry, the run that wrote
 * them and the key of the send; the gate decides whether they go, carries them, and keeps both the
 * words and the lines on the outbound turn. A send retried under the same key is answered from that
 * record with what went, so a turn handed to the desk again after a crash records the reply that
 * was sent and never the one it would have written the second time.
 */
import type { GateLine, GateMessage, GateResult, OutboundGate } from '@handy-os/agents';
import { sendMessage, type GateDeps } from '@handy-os/comms';
import type { BusinessContext, Database } from '@handy-os/db';

/**
 * `reminderOffer` lets the gate put the offer to refuse quote reminders on the desk's replies, once to
 * each address (HAO-2015): the production desk has it, and a test that counts bubbles leaves it off.
 */
export function createDeskGate(
  db: Database,
  context: BusinessContext,
  deps: GateDeps & { reminderOffer?: boolean },
): OutboundGate {
  const { reminderOffer, ...gateDeps } = deps;
  return {
    async send(message: GateMessage): Promise<GateResult> {
      const result = await sendMessage(
        db,
        context,
        {
          sender: message.sender,
          preparedThrough: message.preparedThrough,
          ...(message.typingFor ? { typingFor: message.typingFor } : {}),
          ...(message.datePicker ? { datePicker: true } : {}),
          ...(message.unansweredSince ? { unansweredSince: message.unansweredSince } : {}),
          ...(message.answersEnquiry ? { answersEnquiry: message.answersEnquiry } : {}),
          approver: message.approver,
          toPartyId: message.toPartyId,
          ...(message.channel ? { channel: message.channel } : {}),
          body: message.body,
          lines: message.lines,
          idempotencyKey: message.idempotencyKey,
          // Every send names the run that wrote it; the gate refuses an agent's send without one.
          runId: message.runId,
          ...(message.contactRevision ? { contactRevision: message.contactRevision } : {}),
          ...(message.jobId ? { jobId: message.jobId } : {}),
          ...(message.template ? { template: message.template } : {}),
          ...(reminderOffer ? { reminderOffer: true } : {}),
        },
        gateDeps,
      );
      const duplicate = result.duplicate ? { duplicate: true as const } : {};
      if (result.outcome === 'refused')
        return { outcome: 'refused', reason: result.reason, detail: result.detail, ...duplicate };
      if (result.outcome === 'failed') return { outcome: 'failed', turnId: result.turnId, ...duplicate };
      if (result.outcome === 'pending' || result.outcome === 'unknown') return result;
      if (!result.duplicate)
        return {
          outcome: 'sent',
          turnId: result.turnId,
          channel: result.channel,
          ...(result.offer ? { offer: result.offer as GateLine } : {}),
        };
      return {
        outcome: 'sent',
        turnId: result.turnId,
        channel: result.channel,
        duplicate: true,
        body: result.body,
        // The lines the desk itself handed over under this key, as the gate kept them.
        lines: result.lines as GateLine[],
      };
    },
  };
}

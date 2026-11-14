/**
 * A reply the autonomy ladder held for a person (PRD.md section 8; the lead agent's `send_proposed`
 * item, @handy-os/desk): when the person approves its card, the words go through the one gate as
 * the agent wrote them, or as the person changed them (`editedBody`), in that person's name
 * (`desk.human_reply`), and the card closes with what went. A held template's words are the
 * approved copy, so an edit of one is refused. A send the gate does not carry leaves the card open, so nothing is closed on a send that
 * did not happen; approving again asks after the same send, under the same key.
 */
import type { Actor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import {
  claimProposedSend,
  releaseProposedSendClaim,
  resolveCommunicationRecovery,
  type OpenException,
} from '@handy-os/desk';
import { sendMessage, type GateDeps, type SendResult } from './gate';

/** The gate's key for an approved proposal: one send per held item, however often it is approved. */
export const proposedSendKey = (itemId: string): string => `approved_send:${itemId}`;

export type ProposedSendOutcome =
  | { outcome: 'sent'; turnId: string }
  | { outcome: 'not_sent'; result: Exclude<SendResult, { outcome: 'sent' }> };

/**
 * Send the reply an open card holds and close the card as approved. Null when the card holds no
 * send for approval.
 */
export async function sendProposedReply(
  db: Database,
  context: BusinessContext,
  input: { row: OpenException<'held'>; by: Actor; note: string; at: Date; editedBody?: string },
  deps: GateDeps,
): Promise<ProposedSendOutcome | null> {
  if (!input.row.context.recovery) return null;
  const notOpen: ProposedSendOutcome = {
    outcome: 'not_sent',
    result: { outcome: 'refused', reason: 'not_permitted', detail: 'The send proposal is no longer open.' },
  };
  const proposed = await withBusiness(db, context, (scope) =>
    claimProposedSend(scope, input.row, input.by, input.at),
  );
  if (!proposed) return notOpen;
  const { proposal } = proposed;
  const edited = input.editedBody?.trim();
  if (edited && proposal.template) {
    await withBusiness(db, context, (scope) =>
      releaseProposedSendClaim(scope, input.row, proposed.itemId, input.by, input.at),
    );
    return {
      outcome: 'not_sent',
      result: {
        outcome: 'refused',
        reason: 'not_permitted',
        detail: 'A held template goes as approved copy; its words cannot be edited.',
      },
    };
  }
  const body = edited || proposal.body;
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'desk.human_reply',
      approver: input.by,
      toPartyId: proposed.partyId,
      channel: proposal.channel,
      body,
      ...(proposal.template ? { template: proposal.template } : {}),
      ...(proposal.unansweredSince ? { unansweredSince: proposal.unansweredSince } : {}),
      ...(proposed.jobId ? { jobId: proposed.jobId } : {}),
      idempotencyKey: proposedSendKey(proposed.itemId),
    },
    deps,
  );
  if (sent.outcome !== 'sent') {
    if (sent.outcome === 'refused' || sent.outcome === 'failed')
      await withBusiness(db, context, (scope) =>
        releaseProposedSendClaim(scope, input.row, proposed.itemId, input.by, input.at),
      );
    return { outcome: 'not_sent', result: sent };
  }
  const resolved = await withBusiness(db, context, (scope) =>
    resolveCommunicationRecovery(scope, {
      row: input.row,
      by: input.by,
      note: input.note,
      at: input.at,
      resolution: 'approved',
      sent: { turnId: sent.turnId, channel: sent.channel, body: sent.duplicate ? sent.body : body },
    }),
  );
  if (!resolved) return notOpen;
  return { outcome: 'sent', turnId: sent.turnId };
}

/**
 * A reply the autonomy ladder held for a person (PRD.md section 8; the lead agent's `send_proposed`
 * item, @handy-os/desk): when the person approves its card, the words go through the one gate as
 * the agent wrote them, or as the person changed them (`editedBody`), in that person's name
 * (`desk.human_reply`), and the card closes with what went. A held template's words are the
 * approved copy, so an edit of one is refused. Approved unchanged, the words are still the desk's, so
 * they answer someone who texted by text; changed, they are the person's own, which a text carries
 * only as approved copy. A send the gate does not carry leaves the card open, so nothing is closed on
 * a send that did not happen, and says why (`HeldReplyRefusal`). Approving again asks after the same
 * send while it went, may have gone or is still going, and makes a fresh try after a refusal
 * (`nextTryKey`), so a reply refused while its cause stood can go once the cause is gone.
 */
import type { Actor, HeldReplyRefusal } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  claimProposedSend,
  proposedSendStillStands,
  releaseProposedSendClaim,
  resolveCommunicationRecovery,
  type OpenException,
} from '@handy-os/desk';
import { nextTryKey, sendMessage, type GateDeps, type SendResult } from './gate';
import { approvedSms } from './sms-policy';

/**
 * The gate's key for an approved proposal's first try: one send per held item, however often it is
 * approved. A try after a refusal goes under the next of its numbered keys (`nextTryKey`).
 */
export const proposedSendKey = (itemId: string): string => `approved_send:${itemId}`;

export type ProposedSendOutcome =
  | { outcome: 'sent'; turnId: string }
  | { outcome: 'not_sent'; result: Exclude<SendResult, { outcome: 'sent' }>; why?: HeldReplyRefusal };

/** The word the card turns into its explanation; none where it can only say that nothing went. */
function whyNotSent(
  result: Exclude<SendResult, { outcome: 'sent' }>,
  channel: string,
): HeldReplyRefusal | undefined {
  if (result.outcome === 'unknown' || result.outcome === 'pending') return 'unconfirmed';
  if (result.outcome === 'failed') return 'not_delivered';
  switch (result.reason) {
    case 'window_shut':
    case 'opted_out':
    case 'no_address':
    case 'personal_contact':
    case 'superseded':
      return result.reason;
    case 'not_permitted':
      return channel === 'sms' ? 'text_not_allowed' : undefined;
    default:
      return undefined;
  }
}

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
  const changed = !!edited && edited !== proposal.body.trim();
  const release = () =>
    withBusiness(db, context, (scope) =>
      releaseProposedSendClaim(scope, input.row, proposed.itemId, input.by, input.at),
    );
  const refuse = async (detail: string, why?: HeldReplyRefusal): Promise<ProposedSendOutcome> => {
    await release();
    return {
      outcome: 'not_sent',
      result: { outcome: 'refused', reason: 'not_permitted', detail },
      ...(why ? { why } : {}),
    };
  };
  if (edited && proposal.template)
    return refuse('A held template goes as approved copy; its words cannot be edited.');
  // Refused here, not by the gate: the gate refuses it only as a text this customer may not be sent,
  // and the card would then give that reason, which is not the one that applies.
  if (
    changed &&
    proposal.channel === 'sms' &&
    !(await withBusiness(db, context, (scope) => approvedSms(scope, edited, 'desk.human_reply')))
  )
    return refuse('A text cannot carry a person’s own words.', 'text_changed');
  const body = edited || proposal.body;
  const idempotencyKey = await withBusiness(db, context, (scope) =>
    nextTryKey(scope, proposedSendKey(proposed.itemId)),
  );
  // Rechecked inside the gate's own decision, so a release or a staff answer between the claim and the
  // send stops the old words.
  class DraftObsolete extends Error {}
  const stillStands = async (scope: BusinessScope, own?: { turnId: string }) => {
    await deps.assertCurrent?.(scope, own);
    if (!(await proposedSendStillStands(scope, proposed, own?.turnId))) throw new DraftObsolete();
  };
  const outcome = await sendMessage(
    db,
    context,
    {
      sender: 'desk.human_reply',
      approver: input.by,
      toPartyId: proposed.partyId,
      channel: proposal.channel,
      body,
      heldDraft: !changed,
      ...(proposal.template ? { template: proposal.template } : {}),
      ...(proposal.unansweredSince ? { unansweredSince: proposal.unansweredSince } : {}),
      ...(proposed.jobId ? { jobId: proposed.jobId } : {}),
      idempotencyKey,
    },
    { ...deps, assertCurrent: stillStands },
  ).catch((error: unknown) => (error instanceof DraftObsolete ? error : Promise.reject(error)));
  if (outcome instanceof DraftObsolete) return refuse('That reply is out of date: the chat has moved on.');
  const sent = outcome;
  if (sent.outcome !== 'sent') {
    if (sent.outcome === 'refused' || sent.outcome === 'failed') await release();
    const why = whyNotSent(sent, proposal.channel);
    return { outcome: 'not_sent', result: sent, ...(why ? { why } : {}) };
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

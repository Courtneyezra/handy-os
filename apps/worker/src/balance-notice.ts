/**
 * Hand a balance invoice, or one reminder, to the outbound gate. A refusal or a failed delivery is
 * the gate's answer and is already on the record: it is not thrown, so the queue does not retry a
 * notice the customer will not receive (a shut WhatsApp window, a do-not-contact the plan missed).
 * A throw is a caller's mistake or a database that could not be reached, and the job is tried again.
 */
import { sendMessage, type GateDeps } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import type { BusinessContext, Database } from '@handy-os/db';
import type { BalanceNotice } from '@handy-os/money';

export async function sendBalanceNotice(
  db: Database,
  context: BusinessContext,
  notice: BalanceNotice,
  deps: GateDeps,
): Promise<void> {
  const name = notice.sender === 'system.invoice' ? 'invoice' : 'invoice_reminder';
  await sendMessage(
    db,
    context,
    {
      sender: notice.sender,
      approver: systemActor(name),
      toPartyId: notice.toPartyId,
      channel: notice.channel,
      body: notice.body,
      subject: notice.subject,
      idempotencyKey: notice.idempotencyKey,
      jobId: notice.jobId,
    },
    deps,
  );
}

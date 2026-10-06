/**
 * Hand a balance invoice, or one reminder, to the outbound gate.
 *
 * WhatsApp free text only travels inside 24 hours of the customer's last message. When the window
 * is shut and the business has named an approved template, that template goes instead. When it has
 * not, or WhatsApp refuses, the same words go by SMS. The general rule for every other sender is
 * unchanged: their free text does not become SMS. When neither phone channel delivered, the invoice
 * is raised for the operator.
 *
 * A refusal or a failed delivery is the gate's answer and is already on the record. It is not
 * thrown, so the queue does not retry a notice the customer will not receive. A throw is a caller's
 * mistake or a database that could not be reached, and the job is tried again.
 */
import { sendMessage, type GateDeps, type SendResult } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { noteBalanceUndelivered, readMoneySetting, type BalanceNotice } from '@handy-os/money';

const went = (result: SendResult): boolean => result.outcome === 'sent' || result.outcome === 'pending';

export async function sendBalanceNotice(
  db: Database,
  context: BusinessContext,
  notice: BalanceNotice,
  deps: GateDeps,
): Promise<void> {
  const name = notice.sender === 'system.invoice' ? 'invoice' : 'invoice_reminder';
  const approver = systemActor(name);
  const at = (deps.now ?? (() => new Date()))();
  if (notice.channel === 'email') {
    await sendMessage(
      db,
      context,
      {
        sender: notice.sender,
        approver,
        toPartyId: notice.toPartyId,
        channel: 'email',
        body: notice.body,
        subject: notice.subject,
        idempotencyKey: notice.idempotencyKey,
        jobId: notice.jobId,
      },
      deps,
    );
    return;
  }

  const templateId = await withBusiness(db, context, (scope) =>
    readMoneySetting(
      scope,
      notice.kind === 'invoice' ? 'invoice.whatsapp_template' : 'invoice.reminder_whatsapp_template',
    ),
  );
  const whatsapp = await sendMessage(
    db,
    context,
    {
      sender: notice.sender,
      approver,
      toPartyId: notice.toPartyId,
      channel: 'whatsapp',
      body: notice.body,
      subject: notice.subject,
      idempotencyKey: notice.idempotencyKey,
      jobId: notice.jobId,
      ...(templateId ? { template: { id: templateId } } : {}),
    },
    deps,
  );
  if (went(whatsapp)) return;

  const sms = await sendMessage(
    db,
    context,
    {
      sender: notice.sender,
      approver,
      toPartyId: notice.toPartyId,
      channel: 'sms',
      body: notice.body,
      subject: notice.subject,
      idempotencyKey: `${notice.idempotencyKey}:sms`,
      jobId: notice.jobId,
    },
    deps,
  );
  if (went(sms)) return;
  await withBusiness(db, context, (scope) =>
    noteBalanceUndelivered(scope, { invoiceId: notice.invoiceId, by: approver, at }),
  );
}

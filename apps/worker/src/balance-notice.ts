/**
 * Hand a balance invoice, or one reminder, to the outbound gate.
 *
 * WhatsApp free text only travels inside 24 hours of the customer's last message, so the full notice
 * is tried first. When the gate refuses it because the window is shut and the business has named an
 * approved template, that template goes instead, its variables filled from the notice. When it has
 * not, the same words go by SMS. A WhatsApp that fails, now or when the provider reports it later,
 * goes by SMS in the gate itself: the invoice's senders say so in the registry. The general rule
 * for every other sender is unchanged: their free text does not become SMS.
 *
 * When the notice reached the customer on no channel it was meant for (an email that did not go, or
 * neither WhatsApp nor SMS), the invoice is raised for the operator.
 *
 * A refusal or a failed delivery is the gate's answer and is already on the record. It is not
 * thrown, so the queue does not retry a notice the customer will not receive. A throw is a caller's
 * mistake or a database that could not be reached, and the job is tried again.
 */
import { sendMessage, type GateDeps, type OutboundMessage, type SendResult } from '@handy-os/comms';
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
  const approver = systemActor(notice.sender === 'system.invoice' ? 'invoice' : 'invoice_reminder');
  const at = (deps.now ?? (() => new Date()))();
  const send = (message: Pick<OutboundMessage, 'channel' | 'idempotencyKey' | 'template'>) =>
    sendMessage(
      db,
      context,
      {
        sender: notice.sender,
        approver,
        toPartyId: notice.toPartyId,
        body: notice.body,
        subject: notice.subject,
        jobId: notice.jobId,
        ...message,
      },
      deps,
    );

  let result = await send({ channel: notice.channel, idempotencyKey: notice.idempotencyKey });
  if (notice.channel === 'whatsapp' && result.outcome === 'refused') {
    const template =
      result.reason === 'window_shut'
        ? await withBusiness(db, context, (scope) =>
            readMoneySetting(
              scope,
              notice.kind === 'invoice' ? 'invoice.whatsapp_template' : 'invoice.reminder_whatsapp_template',
            ),
          )
        : undefined;
    result = template
      ? await send({
          channel: 'whatsapp',
          idempotencyKey: `${notice.idempotencyKey}:template`,
          template: {
            id: template.id,
            variables: Object.fromEntries(
              Object.entries(template.variables).map(([slot, field]) => [slot, notice.fields[field]]),
            ),
          },
        })
      : await send({ channel: 'sms', idempotencyKey: `${notice.idempotencyKey}:sms` });
  }
  if (went(result)) return;
  await withBusiness(db, context, (scope) =>
    noteBalanceUndelivered(scope, { invoiceId: notice.invoiceId, by: approver, at }),
  );
}

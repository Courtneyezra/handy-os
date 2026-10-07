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
 * The notice is judged as a whole once every channel planned for it has been tried: when none of them
 * was sent or is still with the provider, the invoice is raised for the operator.
 *
 * A refusal or a failed delivery is the gate's answer and is already on the record. It is not
 * thrown, so the queue does not retry a notice the customer will not receive. A throw is a caller's
 * mistake or a database that could not be reached, and the job is tried again.
 */
import { sendMessage, type GateDeps, type OutboundMessage } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { noteBalanceNoticeUnreached, noticeFallbackKey, type BalanceNotice } from './balance';
import { readMoneySetting } from './settings';

const approverOf = (notice: BalanceNotice) => systemActor(notice.sender.slice('system.'.length));

/** Send one notice on every channel planned for it, then judge whether it reached the customer. */
export async function sendBalanceNotices(
  db: Database,
  context: BusinessContext,
  notices: BalanceNotice[],
  deps: GateDeps,
): Promise<void> {
  for (const notice of notices) await sendOnChannel(db, context, notice, deps);
  const [first] = notices;
  if (!first) return;
  const at = (deps.now ?? (() => new Date()))();
  await withBusiness(db, context, (scope) =>
    noteBalanceNoticeUnreached(scope, { idempotencyKey: first.idempotencyKey, by: approverOf(first), at }),
  );
}

async function sendOnChannel(
  db: Database,
  context: BusinessContext,
  notice: BalanceNotice,
  deps: GateDeps,
): Promise<void> {
  const approver = approverOf(notice);
  const send = async (message: Pick<OutboundMessage, 'channel' | 'idempotencyKey' | 'template'>) => {
    return sendMessage(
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
  };

  const result = await send({ channel: notice.channel, idempotencyKey: notice.idempotencyKey });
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
    await (template
      ? send({
          channel: 'whatsapp',
          idempotencyKey: noticeFallbackKey(notice.idempotencyKey, 'template'),
          template: {
            id: template.id,
            variables: Object.fromEntries(
              Object.entries(template.variables).map(([slot, field]) => [slot, notice.fields[field]]),
            ),
          },
        })
      : send({ channel: 'sms', idempotencyKey: noticeFallbackKey(notice.idempotencyKey, 'sms') }));
  }
}

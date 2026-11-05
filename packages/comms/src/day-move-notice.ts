/**
 * The business asks a customer to choose another day for a booked job: one message with the link to
 * their quote page's date picker. The move was the business's doing, so the words say what carries
 * over (the price and the deposit) and that there is no fee, and that the booking stands until they
 * choose.
 *
 * It leaves through the one outbound gate as `system.notification`, on WhatsApp, as free text inside
 * her 24-hour window. There is no approved template for this message, so once the window has shut
 * nothing stands in for it: the refusal is held for Ben (`day_move_link_window_shut`), who rings her.
 * Any other refusal that means it failed, rather than that it should not go, is held for him too.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { customerInputSequence } from './inbound-currentness';

const NOTIFIER = systemActor('notification');

/** Refusals that mean the message should not go, rather than that it failed to. */
const QUIET_REFUSALS = new Set(['opted_out']);

/** The words, with the link to the date picker in them. */
export const dayMoveWords = (url: string): string =>
  `We need to move your booking to another day. Please choose the day that suits you here: ${url}\n\nYour price and your deposit stay the same, and there is no fee. Your booking stays as it is until you choose.`;

export interface DayMoveLink {
  jobId: string;
  bookingId: string;
  customerPartyId: string;
  /** The quote page's address with its date picker: `<quote link>#change-date`. */
  url: string;
  /** Which asking this is for the booking, from 1: a later ask sends the link again. */
  round: number;
}

/**
 * Send the customer the link to choose another day. Call it after the transaction that recorded the
 * move has committed: the gate opens its own. The same ask sends once however often it is retried.
 */
export async function sendDayMoveLink(
  db: Database,
  context: BusinessContext,
  link: DayMoveLink,
  deps: GateDeps,
): Promise<SendResult> {
  const key = `booking.move_link:${link.bookingId}:${link.round}`;
  const preparedThrough = await withBusiness(db, context, (scope) =>
    customerInputSequence(scope, link.customerPartyId),
  );
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.notification',
      preparedThrough,
      approver: NOTIFIER,
      toPartyId: link.customerPartyId,
      channel: 'whatsapp',
      body: dayMoveWords(link.url),
      jobId: link.jobId,
      idempotencyKey: key,
    },
    deps,
  );
  if (result.outcome === 'refused' && !result.duplicate && !QUIET_REFUSALS.has(result.reason))
    await withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: link.jobId,
        key,
        refusal: `day_move_link_${result.reason}`,
        by: NOTIFIER,
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  return result;
}

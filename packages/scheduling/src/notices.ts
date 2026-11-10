/**
 * Job notices to the customer. They leave through the one gate, on SMS.
 *
 * JOB_NOTICE_CHANNEL = 'sms'. There is no approved WhatsApp template for these, and a shut WhatsApp
 * window does not fall back to SMS, so a notice that has to arrive is sent as SMS directly.
 *
 * `sendMessage` opens its own transaction. Call these after the caller's transaction has committed.
 */
import {
  sendInSlots,
  sendMessage,
  slotKey,
  customerInputSequence,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import { systemActor, type Actor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { ukDateWords } from './uk-time';

const { bookings, jobs, parties } = schema;

/** The channel a job notice uses. Named so a later template can replace this one rule. */
export const JOB_NOTICE_CHANNEL = 'sms' as const;

const NOTIFIER: Actor = systemActor('notification');

export interface JobNotice {
  preparedThrough: number;
  toPartyId: string;
  jobId: string;
  body: string;
  idempotencyKey: string;
}

/** One SMS to the customer about their job. A repeat of the same key sends nothing again. */
export async function sendJobNotice(
  db: Database,
  context: BusinessContext,
  notice: JobNotice,
  deps: GateDeps,
): Promise<SendResult> {
  return sendMessage(
    db,
    context,
    {
      sender: 'system.notification',
      preparedThrough: notice.preparedThrough,
      approver: NOTIFIER,
      toPartyId: notice.toPartyId,
      channel: JOB_NOTICE_CHANNEL,
      body: notice.body,
      idempotencyKey: notice.idempotencyKey,
      jobId: notice.jobId,
    },
    deps,
  );
}

interface Confirmation {
  preparedThrough: number;
  jobId: string;
  customerPartyId: string;
  handymanName: string;
  day: string;
}

async function confirmedVisit(scope: BusinessScope, bookingId: string): Promise<Confirmation | null> {
  const [booking] = await scope.tx
    .select({
      jobId: bookings.jobId,
      day: bookings.firstDay,
      contractorPartyId: bookings.contractorPartyId,
      status: bookings.status,
    })
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, bookingId)));
  if (!booking || booking.status !== 'confirmed') return null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, booking.contractorPartyId)));
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, booking.jobId)));
  if (!handyman || !job) return null;
  return {
    jobId: booking.jobId,
    customerPartyId: job.customerPartyId,
    preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    handymanName: handyman.name,
    day: booking.day,
  };
}

/** How many keyed tries a booking confirmation can take; more than its queue job is given. */
export const BOOKING_CONFIRMATION_SLOTS = 4;

/** How long after the booking its confirmation's retry falls due. It does nothing if the first went. */
export const BOOKING_CONFIRMATION_RETRY_DELAY_MS = 2 * 60_000;

/**
 * Tell the customer they are booked, with the date and the handyman's name. Nothing is sent when
 * the booking is not confirmed. The same booking confirms once, however often the payment is retried.
 */
export async function sendBookingConfirmation(
  db: Database,
  context: BusinessContext,
  bookingId: string,
  deps: GateDeps,
): Promise<SendResult | null> {
  let last: SendResult | null = null;
  const outcome = await confirmBooked(db, context, bookingId, deps, 1, (result) => (last = result));
  return outcome === 'not_sendable' ? null : last;
}

/**
 * The queued retry of a booking's confirmation (`booking.confirm_notice`): `retry` means it has not
 * gone and should be tried again later; `exhausted` that every keyed try failed.
 */
export async function retryBookingConfirmation(
  db: Database,
  context: BusinessContext,
  bookingId: string,
  deps: GateDeps,
): Promise<'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted'> {
  return confirmBooked(db, context, bookingId, deps, BOOKING_CONFIRMATION_SLOTS);
}

async function confirmBooked(
  db: Database,
  context: BusinessContext,
  bookingId: string,
  deps: GateDeps,
  slots: number,
  seen?: (result: SendResult) => void,
): Promise<'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted'> {
  const visit = await withBusiness(db, context, (scope) => confirmedVisit(scope, bookingId));
  if (!visit) return 'not_sendable';
  return sendInSlots(slots, async (slot) => {
    const result = await sendJobNotice(
      db,
      context,
      {
        toPartyId: visit.customerPartyId,
        preparedThrough: visit.preparedThrough,
        jobId: visit.jobId,
        body: `You're booked with ${visit.handymanName} on ${ukDateWords(visit.day)}. We'll message you when he sets off.`,
        idempotencyKey: slotKey(`booking.confirmed.notice:${bookingId}`, slot),
      },
      deps,
    );
    seen?.(result);
    return result;
  });
}

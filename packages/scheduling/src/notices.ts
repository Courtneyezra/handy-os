/**
 * Messages to the customer about their job, all through the one gate.
 *
 * The booking's confirmation and the day-before reminder carry the visit's day. They go on WhatsApp:
 * the words as free text inside her 24-hour window, the proposed utility template once it has shut.
 * A shut window does not fall back to SMS by itself, so while the template is not configured, or the
 * business has no WhatsApp number, the same words are sent as SMS directly.
 *
 * Every other job notice goes on SMS (`sendJobNotice`): there is no WhatsApp template for them.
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
import {
  BOOKING_CONFIRMATION_TEMPLATE,
  greetingFirstName,
  PROPOSED_TEMPLATES,
  systemActor,
  type Actor,
  type BOOKING_REMINDER_TEMPLATE,
  type SendRefusal,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { SLOT_TIMES, type SlotType } from './slot-times';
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

/** "9am", "1pm", "9.30am": a slot's 'HH:MM' as a customer reads it. */
function clockWords(time: string): string {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const minutes = minute ? `.${String(minute).padStart(2, '0')}` : '';
  return `${hour % 12 || 12}${minutes}${hour < 12 ? 'am' : 'pm'}`;
}

/**
 * When to expect him: the window of the slot as the quote page sold it to her, not the hours of the
 * handyman who took it. A full day names only its start.
 */
export function arrivalWords(slot: SlotType): string {
  const { start, end } = SLOT_TIMES[slot];
  return slot === 'full_day'
    ? `from ${clockWords(start)}`
    : `between ${clockWords(start)} and ${clockWords(end)}`;
}

/** A booked visit as a dated message names it. */
export interface Visit {
  preparedThrough: number;
  jobId: string;
  customerPartyId: string;
  /** Empty when she has no name to greet by: the template then greets "there". */
  customerFirstName: string;
  handymanName: string;
  day: string;
  slot: SlotType;
}

/**
 * The confirmed booking's visit, or null with nothing to say. `day` is the visit day the message is
 * about, one the caller found on the booking; without one it is the first.
 */
export async function bookedVisit(
  scope: BusinessScope,
  bookingId: string,
  day?: string,
): Promise<Visit | null> {
  const [booking] = await scope.tx
    .select({
      jobId: bookings.jobId,
      firstDay: bookings.firstDay,
      slot: bookings.slot,
      contractorPartyId: bookings.contractorPartyId,
      status: bookings.status,
      moveKind: bookings.moveKind,
    })
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, bookingId)));
  // A booking waiting for another handyman has nobody to name.
  if (!booking || booking.status !== 'confirmed' || booking.moveKind === 'handyman') return null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName, erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, booking.contractorPartyId)));
  const [customer] = await scope.tx
    .select({ partyId: parties.id, name: parties.displayName, erasedAt: parties.erasedAt })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, booking.jobId)));
  if (!handyman || !customer) return null;
  return {
    jobId: booking.jobId,
    customerPartyId: customer.partyId,
    customerFirstName: (!customer.erasedAt && greetingFirstName(customer.name)) || '',
    preparedThrough: await customerInputSequence(scope, customer.partyId),
    handymanName: (!handyman.erasedAt && greetingFirstName(handyman.name)) || 'our handyman',
    day: day ?? booking.firstDay,
    slot: booking.slot,
  };
}

/** Why WhatsApp turned a dated message away that a text may still carry. */
const SENT_BY_TEXT_INSTEAD: ReadonlySet<SendRefusal> = new Set(['window_shut', 'no_sender_identity']);

/** One dated message about a visit, on WhatsApp or else as the same words by SMS. */
export async function sendVisitNotice(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  template: typeof BOOKING_CONFIRMATION_TEMPLATE | typeof BOOKING_REMINDER_TEMPLATE,
  idempotencyKey: string,
  deps: GateDeps,
): Promise<SendResult> {
  const variables: Record<string, string> = {
    '1': visit.customerFirstName,
    '2': visit.handymanName,
    '3': ukDateWords(visit.day),
    '4': arrivalWords(visit.slot),
  };
  const message = {
    sender: 'system.notification' as const,
    preparedThrough: visit.preparedThrough,
    approver: NOTIFIER,
    toPartyId: visit.customerPartyId,
    jobId: visit.jobId,
    body: PROPOSED_TEMPLATES[template]!.body.replace(
      /\{\{(\d+)\}\}/g,
      (_, slot: string) => variables[slot] || 'there',
    ),
  };
  const result = await sendMessage(
    db,
    context,
    { ...message, channel: 'whatsapp', closedWindowTemplate: { id: template, variables }, idempotencyKey },
    deps,
  );
  if (result.outcome !== 'refused' || !SENT_BY_TEXT_INSTEAD.has(result.reason)) return result;
  return sendMessage(
    db,
    context,
    { ...message, channel: 'sms', idempotencyKey: `${idempotencyKey}:sms` },
    deps,
  );
}

/** How many keyed tries a booking confirmation can take; more than its queue job is given. */
export const BOOKING_CONFIRMATION_SLOTS = 4;

/** How long after the booking a caller that sends the confirmation itself has its queued retry fall due. */
export const BOOKING_CONFIRMATION_RETRY_DELAY_MS = 2 * 60_000;

/**
 * Tell the customer they are booked, with the day, the arrival window and the handyman's name.
 * Nothing is sent when the booking is not confirmed or has no handyman. The same booking confirms
 * once, however often the payment is retried.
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
 * The queued send of a booking's confirmation (`booking.confirm_notice`): `retry` means it has not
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
  const visit = await withBusiness(db, context, (scope) => bookedVisit(scope, bookingId));
  if (!visit) return 'not_sendable';
  return sendInSlots(slots, async (slot) => {
    const result = await sendVisitNotice(
      db,
      context,
      visit,
      BOOKING_CONFIRMATION_TEMPLATE,
      slotKey(`booking.confirmed.notice:${bookingId}`, slot),
      deps,
    );
    seen?.(result);
    return result;
  });
}

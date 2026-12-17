/**
 * Messages to the customer about their job, all through the one gate.
 *
 * The booking's confirmation and the day-before reminder carry the visit's day. They go on WhatsApp:
 * the words as free text inside her 24-hour window, the proposed utility template once it has shut.
 * A shut window does not fall back to SMS by itself, so while the template is not configured, or the
 * business has no WhatsApp number, the same words are sent as SMS directly.
 *
 * The ask about a change to a booked job, and the one for a missing address, go the same way
 * (`sendJobAsk`). Every other job notice goes on SMS (`sendJobNotice`): there is no WhatsApp template
 * for them.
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
  ARRIVAL_WINDOW_HOURS,
  BOOKING_CONFIRMATION_TEMPLATE,
  LANDLORD_VISIT_WORDS,
  TENANT_BOOKED_WORDS,
  greetingFirstName,
  PROPOSED_TEMPLATES,
  queueMaxAttempts,
  systemActor,
  VISIT_RUNNING_LATE_TEMPLATE,
  EARLY_START_DOOR_TEMPLATE,
  type Actor,
  type ArrivalTold,
  type BOOKING_REMINDER_TEMPLATE,
  type SendRefusal,
} from '@handy-os/contracts';
import {
  jobContactPartyId,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';
import { extraVisitsOfJob } from './extra-visits';
import { SLOT_TIMES, type SlotType } from './slot-times';
import { ukDateWords } from './uk-time';

const { bookings, checkouts, jobs, parties } = schema;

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

/**
 * A question about the job only the customer can answer: the words as free text inside their WhatsApp
 * window, the template once it has shut, and the same words by SMS while that cannot go. With no
 * template, a shut window goes straight to SMS.
 */
export async function sendJobAsk(
  db: Database,
  context: BusinessContext,
  notice: JobNotice,
  closedWindowTemplate: { id: string; variables: Record<string, string> } | undefined,
  deps: GateDeps,
): Promise<SendResult> {
  return whatsappElseText(db, context, aboutJob(notice), closedWindowTemplate, notice.idempotencyKey, deps);
}

const aboutJob = (notice: Omit<JobNotice, 'idempotencyKey'>) => ({
  sender: 'system.notification' as const,
  preparedThrough: notice.preparedThrough,
  approver: NOTIFIER,
  toPartyId: notice.toPartyId,
  jobId: notice.jobId,
  body: notice.body,
});

/** "9am", "1pm", "9.30am": a slot's 'HH:MM' as a customer reads it. */
function clockWords(time: string): string {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const minutes = minute ? `.${String(minute).padStart(2, '0')}` : '';
  return `${hour % 12 || 12}${minutes}${hour < 12 ? 'am' : 'pm'}`;
}

const later = (time: string, minutes: number): string => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const total = (hour * 60 + minute + minutes) % (24 * 60);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * When to expect him: the window of the slot as the quote page sold it to her, not the hours of the
 * handyman who took it, moved by `lateMinutes` when he is running late. A full day names only its
 * start.
 */
export function arrivalWords(slot: SlotType, lateMinutes = 0): string {
  const start = clockWords(later(SLOT_TIMES[slot].start, lateMinutes));
  return slot === 'full_day'
    ? `from ${start}`
    : `between ${start} and ${clockWords(later(SLOT_TIMES[slot].end, lateMinutes))}`;
}

/** The two hours a customer paid for, as a handyman reads them: "10am to 12pm". */
export const arrivalWindowWords = (start: string): string =>
  `${clockWords(start)} to ${clockWords(later(start, ARRIVAL_WINDOW_HOURS * 60))}`;

/**
 * When a visit tells the customer to expect him: the part of the day she picked, the two hours she
 * paid for, or no hour at all when she picked none (Priority, Let us pick), which is the day alone.
 * A visit in an evening that was told as a day or a part is told as 6pm to 9pm instead. A paid window
 * is daytime-only, so a move into an evening ends it (`windowSettlement`) and its checkout is told as a
 * part; one still reading `window` on an evening, from before that rule, keeps its two hours.
 * `lateMinutes` moves an hour that was told; a day with no hour told has none to move.
 */
export function visitArrivalWords(visit: Pick<Visit, 'slot' | 'arrival'>, lateMinutes = 0): string {
  const { arrival } = visit;
  // A day or a part told earlier would promise "sometime today" or a daytime part that an evening
  // visit cannot keep, so it reads as the evening's hours. A paid window is left to its own branch.
  if (visit.slot === 'evening' && arrival.kind !== 'window') return arrivalWords(visit.slot, lateMinutes);
  if (arrival.kind === 'day') return lateMinutes ? 'later today' : 'sometime during the day';
  if (arrival.kind === 'part') return arrivalWords(visit.slot, lateMinutes);
  const start = later(arrival.start, lateMinutes);
  return `between ${clockWords(start)} and ${clockWords(later(start, ARRIVAL_WINDOW_HOURS * 60))}`;
}

/** "30 minutes", "1 hour", "1 hour 30 minutes". */
export function lateWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && `${hours} hour${hours > 1 ? 's' : ''}`, rest && `${rest} minutes`]
    .filter(Boolean)
    .join(' ');
}

/** A late visit that no longer fits his day, with the link to the date picker. */
export const lateMoveWords = (handymanName: string, lateMinutes: number, url: string): string =>
  `${handymanName} is running about ${lateWords(lateMinutes)} late today and your visit no longer fits the rest of the day. Please choose another day here: ${url}\n\nYour price and your deposit stay the same, and there is no fee. Your booking stays as it is until you choose.`;

/** A late visit that no longer fits and has no date picker to send: Ben has it. */
export const lateNoDayWords = (handymanName: string, lateMinutes: number): string =>
  `${handymanName} is running about ${lateWords(lateMinutes)} late today and may not be able to fit your visit in. Handy will be in touch about it.`;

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
  /** What she was told of the time: see `visitArrivalWords`. */
  arrival: ArrivalTold;
  /** The day is a later visit for extra work, not one of the booking's own. */
  extraWork?: true;
  /**
   * A tenant's repair: the visit's messages go to the tenant, so none may carry a price or the quote
   * link. Its landlord, the job's customer, hears the booking too.
   */
  tenantsRepair?: { landlordPartyId: string };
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
      days: bookings.days,
      slot: bookings.slot,
      contractorPartyId: bookings.contractorPartyId,
      status: bookings.status,
      moveKind: bookings.moveKind,
      earlyStartRequest: bookings.earlyStartRequest,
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
    .select({
      partyId: parties.id,
      name: parties.displayName,
      erasedAt: parties.erasedAt,
      tenantPartyId: jobs.tenantPartyId,
      jobCustomerPartyId: jobs.customerPartyId,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobContactPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, booking.jobId)));
  if (!handyman || !customer) return null;
  const extra =
    day && !booking.days.includes(day)
      ? (await extraVisitsOfJob(scope, booking.jobId)).find((visit) => visit.days.includes(day))
      : undefined;
  if (day && !booking.days.includes(day) && !extra) return null;
  return {
    jobId: booking.jobId,
    customerPartyId: customer.partyId,
    customerFirstName: (!customer.erasedAt && greetingFirstName(customer.name)) || '',
    preparedThrough: await customerInputSequence(scope, customer.partyId),
    handymanName: (!handyman.erasedAt && greetingFirstName(handyman.name)) || 'our handyman',
    day: day ?? booking.firstDay,
    slot: extra?.slot ?? booking.slot,
    arrival: extra ? { kind: 'part' } : await arrivalTold(scope, booking),
    ...(extra ? { extraWork: true as const } : {}),
    ...(customer.tenantPartyId ? { tenantsRepair: { landlordPartyId: customer.jobCustomerPartyId } } : {}),
  };
}

/**
 * What the customer was told of the time, as the checkout she paid kept it. A checkout from before
 * that was kept says nothing, and a Priority booking was never told a time: the day only.
 */
async function arrivalTold(
  scope: BusinessScope,
  booking: { jobId: string; earlyStartRequest: unknown },
): Promise<ArrivalTold> {
  const [paid] = await scope.tx
    .select({ arrival: checkouts.arrival })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, booking.jobId),
        eq(checkouts.status, 'paid'),
      ),
    )
    .orderBy(desc(checkouts.paidAt))
    .limit(1);
  return paid?.arrival ?? (booking.earlyStartRequest ? { kind: 'day' } : { kind: 'part' });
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
  return sendTemplated(
    db,
    context,
    visit,
    template,
    {
      '1': visit.customerFirstName,
      '2': visit.handymanName,
      '3': ukDateWords(visit.day),
      '4': visitArrivalWords(visit),
    },
    idempotencyKey,
    deps,
    // The tenant did not book it, so they hear that their landlord approved it. Once their window has
    // shut, the approved template says the booking alone.
    visit.tenantsRepair && template === BOOKING_CONFIRMATION_TEMPLATE ? tenantBookedWords(visit) : undefined,
  );
}

/**
 * The one ask at the door: the handyman has arrived and the customer has not asked us to start
 * inside her 14 days. On WhatsApp as free text inside her window and as its own template once it
 * has shut, else by text in the same words, which end "Reply YES".
 */
export async function sendEarlyStartDoorAsk(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  idempotencyKey: string,
  deps: GateDeps,
): Promise<SendResult> {
  return sendTemplated(
    db,
    context,
    visit,
    EARLY_START_DOOR_TEMPLATE,
    { '1': visit.customerFirstName, '2': visit.handymanName },
    idempotencyKey,
    deps,
  );
}

/** What a tenant reads once their landlord has paid. */
export function tenantBookedWords(visit: Visit): string {
  const slots = [
    visit.customerFirstName || 'there',
    visit.handymanName,
    ukDateWords(visit.day),
    visitArrivalWords(visit),
  ];
  return TENANT_BOOKED_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
}

/** Tell the customer of a visit today how late he is running and when to expect him now. */
export async function sendRunningLateNotice(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  late: { lateMinutes: number; shiftMinutes: number },
  idempotencyKey: string,
  deps: GateDeps,
): Promise<SendResult> {
  return sendTemplated(
    db,
    context,
    visit,
    VISIT_RUNNING_LATE_TEMPLATE,
    {
      '1': visit.customerFirstName,
      '2': visit.handymanName,
      '3': lateWords(late.lateMinutes),
      '4': visitArrivalWords(visit, late.shiftMinutes),
    },
    idempotencyKey,
    deps,
  );
}

/** Words about a visit that have no template: free text inside her window, or else by SMS. */
export async function sendVisitWords(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  body: string,
  idempotencyKey: string,
  deps: GateDeps,
): Promise<SendResult> {
  return whatsappElseText(db, context, aboutVisit(visit, body), undefined, idempotencyKey, deps);
}

const aboutVisit = (visit: Visit, body: string) =>
  aboutJob({
    preparedThrough: visit.preparedThrough,
    toPartyId: visit.customerPartyId,
    jobId: visit.jobId,
    body,
  });

async function sendTemplated(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  template: string,
  variables: Record<string, string>,
  idempotencyKey: string,
  deps: GateDeps,
  words?: string,
): Promise<SendResult> {
  const body =
    words ??
    PROPOSED_TEMPLATES[template]!.body.replace(
      /\{\{(\d+)\}\}/g,
      (_, slot: string) => variables[slot] || 'there',
    );
  return whatsappElseText(
    db,
    context,
    aboutVisit(visit, body),
    { id: template, variables },
    idempotencyKey,
    deps,
  );
}

async function whatsappElseText(
  db: Database,
  context: BusinessContext,
  message: ReturnType<typeof aboutJob>,
  closedWindowTemplate: { id: string; variables: Record<string, string> } | undefined,
  idempotencyKey: string,
  deps: GateDeps,
): Promise<SendResult> {
  const result = await sendMessage(
    db,
    context,
    {
      ...message,
      channel: 'whatsapp',
      ...(closedWindowTemplate ? { closedWindowTemplate } : {}),
      idempotencyKey,
    },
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

/**
 * How many keyed tries a booking confirmation can take: one made at once where the caller sends it
 * itself, then one for each try of its queued send (`booking.confirm_notice`).
 */
export const BOOKING_CONFIRMATION_SLOTS = 1 + queueMaxAttempts('booking.confirm_notice');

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
  const outcome = await confirmBooked(db, context, bookingId, deps, 1, {
    seen: (result) => (last = result),
  });
  return outcome === 'not_sendable' ? null : last;
}

/**
 * The queued send of a booking's confirmation (`booking.confirm_notice`): `retry` means it has not
 * gone and should be tried again later; `exhausted` that every keyed try failed. With `moveId` it
 * tells a moved day to the contact alone, once for that move.
 */
export async function retryBookingConfirmation(
  db: Database,
  context: BusinessContext,
  bookingId: string,
  deps: GateDeps,
  moveId?: string,
): Promise<'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted'> {
  return confirmBooked(db, context, bookingId, deps, BOOKING_CONFIRMATION_SLOTS, { moveId });
}

async function confirmBooked(
  db: Database,
  context: BusinessContext,
  bookingId: string,
  deps: GateDeps,
  slots: number,
  { seen, moveId }: { seen?: (result: SendResult) => void; moveId?: string | undefined },
): Promise<'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted'> {
  const visit = await withBusiness(db, context, (scope) => bookedVisit(scope, bookingId));
  if (!visit) return 'not_sendable';
  const theirs = await sendInSlots(slots, async (slot) => {
    const result = await sendVisitNotice(
      db,
      context,
      visit,
      BOOKING_CONFIRMATION_TEMPLATE,
      slotKey(`booking.confirmed.notice:${bookingId}${moveId ? `:${moveId}` : ''}`, slot),
      deps,
    );
    seen?.(result);
    return result;
  });
  if (!visit.tenantsRepair || moveId) return theirs;
  // The landlord paid, so hears the day whatever became of the tenant's message.
  const landlords = await tellLandlordOfVisit(db, context, visit, visit.tenantsRepair, slots, deps);
  // `retry` first: a message still to be tried keeps the confirmation queued.
  for (const unsent of ['retry', 'exhausted'] as const)
    if (theirs === unsent || landlords === unsent) return unsent;
  return theirs;
}

/** Once a job: a rebooked day is the tenant's to hear of, who is the one at home for it. */
async function tellLandlordOfVisit(
  db: Database,
  context: BusinessContext,
  visit: Visit,
  { landlordPartyId }: NonNullable<Visit['tenantsRepair']>,
  slots: number,
  deps: GateDeps,
) {
  const preparedThrough = await withBusiness(db, context, (scope) =>
    customerInputSequence(scope, landlordPartyId),
  );
  const words = [ukDateWords(visit.day), visitArrivalWords(visit)];
  const body = LANDLORD_VISIT_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => words[Number(slot) - 1]!);
  const message = aboutJob({ preparedThrough, toPartyId: landlordPartyId, jobId: visit.jobId, body });
  return sendInSlots(slots, (slot) =>
    whatsappElseText(
      db,
      context,
      message,
      undefined,
      slotKey(`booking.confirmed.landlord:${visit.jobId}`, slot),
      deps,
    ),
  );
}

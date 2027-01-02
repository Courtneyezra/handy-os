/** Customer date changes stay on the picker (rulings 12, 136, 230, 252). */
import { randomUUID } from 'node:crypto';
import {
  DATE_CHANGE_FEE_PENCE,
  DATE_CHANGE_FREE_HOURS,
  exceptionKey,
  partyActor,
  type Actor,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, tenantWasNoted, type BusinessScope } from '@handy-os/db';
import { appendBookingEvent } from './booking-events';
import { jobOffersEvenings, raiseRefund, resolveException } from '@handy-os/desk';
import {
  addLateDateChangeFee,
  invoicedWindowPence,
  moveEveningOnInvoice,
  pricedLinesOfQuote,
} from '@handy-os/money';
import {
  eveningMoveOf,
  loadQuoteForJob,
  loadQuoteVersion,
  recordEveningMove,
  serviceOptionOfLine,
} from '@handy-os/quoting';
import { and, eq, isNull, like } from 'drizzle-orm';
import {
  BookingNotConfirmedError,
  closeBookingMove,
  daysFor,
  loadJobBooking,
  lockedBooking,
  release,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  bookedStart,
  type BookingRow,
} from './bookings';
import { lockDiary } from './diary-lock';

export { bookedStart };
import { daysNeeded, MULTI_DAY_SLACK_DAYS, openDays } from './capacity';
import { keptToTenantDays } from './quote-diary';
import { capacityOverDays, vouchedWeek } from './resolver';
import { dayHalves, SLOT_CAPACITY_MIN, type DayWindow, type SlotType } from './slot-times';
import { addDays, isDay, ukDay, ukInstant, weekdayOf } from './uk-time';
const { bookings, exceptions, jobs } = schema;

export const lateDateChangeFee = (day: string, slot: SlotType, now: Date, window?: DayWindow): number =>
  feeBefore(bookedStart(day, slot, window), now);

/** The late fee for a move made at `now`, before a visit that starts at `start`. */
const feeBefore = (start: Date, now: Date): number =>
  start.getTime() - now.getTime() < DATE_CHANGE_FREE_HOURS * 60 * 60_000 ? DATE_CHANGE_FEE_PENCE : 0;

export async function bookingStart(scope: BusinessScope, booking: BookingRow): Promise<Date> {
  if (booking.startsAt) return booking.startsAt;
  const [capacity] = await capacityOverDays(
    scope,
    {
      contractorPartyId: booking.contractorPartyId,
      from: booking.firstDay,
      days: 1,
      ignoreBookingId: booking.id,
      soldDays: booking.days,
    },
    new Date(`${booking.firstDay}T00:00:00Z`),
  );
  if (
    capacity?.window?.startTime &&
    capacity.window.endTime &&
    dayHalves(capacity.window)[booking.slot === 'pm' ? 'pm' : 'am']
  )
    return bookedStart(booking.firstDay, booking.slot, capacity.window);
  const window =
    capacity?.window ??
    (await vouchedWeek(scope, booking.contractorPartyId)).publishableDays.get(weekdayOf(booking.firstDay));
  const opening = window?.startTime ?? '00:00';
  return ukInstant(booking.firstDay, opening);
}

/**
 * Whether a booked start has gone by for good. A visit his lateness has pushed out of his day stays
 * hers to move after the hour she booked, for as long as that ask is open.
 */
export const startPassed = (
  booking: Pick<BookingRow, 'moveKind' | 'moveReason'>,
  start: Date,
  now: Date,
): boolean => start <= now && !(booking.moveKind === 'day' && booking.moveReason === 'running_late');

export async function backfillBookingStarts(scope: BusinessScope): Promise<void> {
  const rows = await scope.tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), isNull(bookings.startsAt)))
    .for('update');
  for (const booking of rows) {
    const [capacity] = await capacityOverDays(
      scope,
      {
        contractorPartyId: booking.contractorPartyId,
        from: booking.firstDay,
        days: 1,
        ignoreBookingId: booking.id,
        soldDays: booking.days,
      },
      new Date(`${booking.firstDay}T00:00:00Z`),
    );
    if (
      !capacity?.window?.startTime ||
      !capacity.window.endTime ||
      !dayHalves(capacity.window)[booking.slot === 'pm' ? 'pm' : 'am']
    )
      continue;
    const startsAt = bookedStart(booking.firstDay, booking.slot, capacity.window);
    await scope.tx
      .update(bookings)
      .set({ startsAt })
      .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
    await appendBookingEvent(scope, {
      type: 'booking.moved',
      actor: 'system:booking-start-migration',
      subjectId: booking.id,
      payload: {
        day: booking.firstDay,
        slot: booking.slot,
        days: booking.days.length,
        minutes: booking.minutes,
      },
      idempotencyKey: `booking.starts_backfilled:${booking.id}`,
      jobId: booking.jobId,
      partyId: booking.contractorPartyId,
    });
  }
}

/**
 * The fee for moving this booking at `now`. A move the desk asked for is the business's doing, so
 * there is none while it is open, however close the visit; any other move pays the late fee inside
 * the free hours.
 */
const feeFor = (booking: Pick<BookingRow, 'moveKind'>, start: Date, now: Date): number =>
  booking.moveKind === 'day' ? 0 : feeBefore(start, now);

/**
 * What a move to `to` does to the evening fee, signed: into an evening it charges the version's frozen
 * fee, out of one it gives back what the booking was charged (the captain, 6 Dec 2026). Read on the
 * job's current approved version, the one his pay is read from, which carries the record through
 * accepted extra work. Nothing for a move between two daytime parts.
 */
export async function eveningDifference(scope: BusinessScope, jobId: string, from: SlotType, to: SlotType) {
  const none = { versionId: null, chargePence: 0, refundPence: 0 };
  if ((from === 'evening') === (to === 'evening')) return none;
  const version = (await loadQuoteForJob(scope, jobId))?.current;
  if (!version || version.status !== 'approved') return none;
  return { versionId: version.id, ...eveningMoveOf(version.pricing, { toEvening: to === 'evening' }) };
}

/**
 * What a move into an evening settles of a paid two-hour window: the window is daytime-only, so the
 * customer agrees to the move ending it, its price comes off the invoice (back to her by Ben's refund
 * where she paid it) and the visit is told as 6pm to 9pm (the captain, 16 Dec 2026). Nothing for any
 * other move, or a visit with no paid window.
 */
export async function windowSettlement(
  scope: BusinessScope,
  jobId: string,
  from: SlotType,
  to: SlotType,
  /** The day asked for: given, a window whose invoice line cannot be told refuses the move rather than crediting a guess. */
  day?: string,
) {
  const none: { checkoutId: string | null; windowPence: number; unidentified?: boolean } = {
    checkoutId: null,
    windowPence: 0,
  };
  if (to !== 'evening' || from === 'evening') return none;
  const [paid] = await scope.tx
    .select({
      id: schema.checkouts.id,
      arrival: schema.checkouts.arrival,
      quoteVersionId: schema.checkouts.quoteVersionId,
    })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    );
  if (paid?.arrival?.kind !== 'window') return none;
  // What the invoice charges for the window, as discounted: the amount she agrees to give up.
  const invoiced = await invoicedWindowPence(scope, jobId);
  if (invoiced) return { checkoutId: paid.id, windowPence: invoiced };
  // An invoice from before its lines named their option: the window as the paid version sold it, not the current one.
  const version = await loadQuoteVersion(scope, paid.quoteVersionId);
  const line = version?.lines.find(
    (candidate) => candidate.status !== 'declined' && serviceOptionOfLine(candidate) === 'arrival_window',
  );
  const refused = () => {
    // Its charged line cannot be told from unrelated work at that price, or from the window as discounted: no credit is guessed.
    if (day) throw new SlotUnavailableError(day, to);
    return { ...none, checkoutId: paid.id, unidentified: true };
  };
  if (!line) return refused();
  const [priced] = pricedLinesOfQuote([
    {
      category: 'other',
      labourPence: line.labourPence,
      materialsPence: 0,
      adjustmentPence: 0,
      vatRateBps: line.vatRateBps,
    },
  ]);
  // A free window, proven free on the paid version, is only an arrival promise: it ends with nothing to credit.
  if (!priced) return { checkoutId: paid.id, windowPence: 0 };
  return refused();
}

/** The days a customer may be offered, without the evenings a paid window's credit cannot be settled for. */
export function offerableWithWindow<T extends { slots: SlotType[] }>(
  dates: readonly T[],
  settlement: { unidentified?: boolean },
): T[] {
  if (!settlement.unidentified) return [...dates];
  return dates
    .map((date) => ({ ...date, slots: date.slots.filter((slot) => slot !== 'evening') }) as T)
    .filter((date) => date.slots.length > 0);
}

/** Ben's refund cards for a job's evening fee: one a move out, each under its own key. */
const eveningRefundPrefix = (jobId: string) => exceptionKey.refund(`evening:${jobId}:`);
/** Those for a paid window a move into an evening ended: kept apart, since a move back never withdraws them. */
const windowRefundPrefix = (jobId: string) => exceptionKey.refund(`window:${jobId}:`);

async function eveningRefundCards(scope: BusinessScope, jobId: string, prefix = eveningRefundPrefix) {
  return scope.tx
    .select({
      key: exceptions.publicKey,
      context: exceptions.context,
      resolution: exceptions.resolution,
      resolvedAt: exceptions.resolvedAt,
    })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        like(exceptions.publicKey, `${prefix(jobId)}%`),
      ),
    );
}

/**
 * What has gone back of a job's evening fee: cards Ben closed as refunded, and cards whose refund is
 * with the payment provider and not yet confirmed, which the provider may still pay out.
 */
function givenBackOf(
  cards: Awaited<ReturnType<typeof eveningRefundCards>>,
  /** Cards Ben has not started count too where they will not be withdrawn: a move out, and a window's. */
  includeUnstarted = false,
): number {
  return cards.reduce((sum, card) => {
    if (card.resolution === 'refunded') return sum + Number(card.context.amountPence ?? 0);
    if (card.resolvedAt !== null) return sum;
    return (
      sum + Number(card.context.pendingPence ?? (includeUnstarted ? (card.context.amountPence ?? 0) : 0))
    );
  }, 0);
}

/**
 * Put a move's evening difference on the record, the invoice and Ben's queue: his pay follows the
 * part of the day, the invoice gains or loses the fee line, and money already taken that must go back
 * becomes a refund for Ben. A move back into an evening withdraws a refund he has not yet made.
 */
export async function applyEveningMove(
  scope: BusinessScope,
  input: {
    jobId: string;
    changeId: string;
    toEvening: boolean;
    difference: Awaited<ReturnType<typeof eveningDifference>>;
    settlement?: Awaited<ReturnType<typeof windowSettlement>>;
    by: Actor;
  },
  now: Date,
): Promise<void> {
  const { difference } = input;
  const settlement = input.settlement ?? { checkoutId: null, windowPence: 0 };
  if (settlement.checkoutId) {
    await scope.tx
      .update(schema.checkouts)
      .set({ arrival: { kind: 'part' } })
      .where(
        and(
          eq(schema.checkouts.businessId, scope.businessId),
          eq(schema.checkouts.id, settlement.checkoutId),
        ),
      );
    await appendEvent(scope, {
      type: 'checkout.window_settled',
      actor: input.by,
      subjectId: settlement.checkoutId,
      payload: { jobId: input.jobId, windowPence: settlement.windowPence },
      idempotencyKey: `checkout.window_settled:${input.changeId}`,
      occurredAt: now,
      jobId: input.jobId,
    });
  }
  if (!difference.versionId && !settlement.windowPence) return;
  if (difference.versionId)
    await recordEveningMove(scope, {
      versionId: difference.versionId,
      toEvening: input.toEvening,
      changeId: input.changeId,
      by: input.by,
    });
  const cards = await eveningRefundCards(scope, input.jobId);
  const windowCards = await eveningRefundCards(scope, input.jobId, windowRefundPrefix);
  // A window's credit is never withdrawn, and an evening refund Ben has not started is only withdrawn
  // by a move back in: on a move out both still stand, so neither is refunded again.
  const { refundDuePence, windowRefundPence } = await moveEveningOnInvoice(
    scope,
    {
      jobId: input.jobId,
      changeId: input.changeId,
      ...difference,
      refundedPence: givenBackOf(cards, !difference.chargePence),
      windowRefundedPence: givenBackOf(windowCards, true),
      windowPence: settlement.windowPence,
      by: input.by,
    },
    now,
  );
  // A refund not yet made is withdrawn; one already with the provider stays open, since it may still pay out.
  if (difference.chargePence)
    for (const card of cards)
      if (card.resolvedAt === null && card.context.pendingPence === undefined)
        await resolveException(scope, { key: card.key, resolution: 'cleared', by: input.by, at: now });
  // Money already taken goes back only through Ben's refund.
  // What goes back for the window is its own card, up to the window's price; the rest is the evening's.
  for (const [kind, amountPence] of [
    ['window', windowRefundPence],
    ['evening', refundDuePence - windowRefundPence],
  ] as const)
    if (amountPence)
      await raiseRefund(scope, {
        jobId: input.jobId,
        subjectId: `${kind}:${input.jobId}:${input.changeId}`,
        amountPence,
        reason: 'overcharged',
        by: input.by,
        at: now,
      });
}

/** The late fee the customer accepted is not the one that applies now. */
export class DateChangeFeeChangedError extends Error {
  constructor(
    readonly jobId: string,
    readonly feePence: number,
    readonly eveningPence: number = 0,
    readonly windowPence: number = 0,
  ) {
    super(
      `the date change fee for job ${jobId} is now ${feePence} pence, evening ${eveningPence}, window ${windowPence}`,
    );
    this.name = 'DateChangeFeeChangedError';
  }
}

async function bookedJob(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  const booking = await loadJobBooking(scope, jobId);
  if (!booking || booking.status !== 'confirmed') throw new BookingNotConfirmedError(booking?.id ?? jobId);
  if (job?.stage !== 'scheduled') throw new BookingNotConfirmedError(booking.id);
  // The desk is passing it to another handyman: the diary the days would be read from is no longer its own.
  if (booking.moveKind === 'handyman') throw new BookingNotConfirmedError(booking.id);
  return booking;
}

export async function dateChangePicker(scope: BusinessScope, jobId: string, now: Date = new Date()) {
  const booking = await bookedJob(scope, jobId);
  const start = await bookingStart(scope, booking);
  if (startPassed(booking, start, now)) throw new BookingNotConfirmedError(booking.id);
  const open = openDays(
    await capacityOverDays(
      scope,
      {
        contractorPartyId: booking.contractorPartyId,
        from: addDays(ukDay(now), 1),
        days: 28,
        ignoreBookingId: booking.id,
      },
      now,
    ),
    booking.minutes,
    { evenings: await jobOffersEvenings(scope, jobId) },
  );
  // A tenant's repair moves only to another of the days the tenant gave, except an emergency the
  // landlord's plan booked with none (`keptToTenantDays`).
  const { dates } = await keptToTenantDays(scope, jobId, { dates: open, nextWorkingDay: null });
  const window = await windowSettlement(scope, jobId, booking.slot, 'evening');
  return {
    bookingId: booking.id,
    feePence: feeFor(booking, start, now),
    /** The business asked for this move: the customer is choosing because we asked them to. */
    asked: booking.moveKind === 'day',
    dates: offerableWithWindow(dates, window)
      .map((d) => ({
        ...d,
        slots: d.day === booking.firstDay ? d.slots.filter((slot) => slot !== booking.slot) : d.slots,
      }))
      .filter((d) => d.slots.length > 0),
  };
}

export async function holdDateChange(
  scope: BusinessScope,
  input: { jobId: string; day: string; slot: SlotType; by: Actor },
  now: Date = new Date(),
) {
  if (!isDay(input.day) || input.day <= ukDay(now) || input.day > addDays(ukDay(now), 28))
    throw new SlotUnavailableError(input.day, input.slot);
  if (input.slot === 'evening' && !(await jobOffersEvenings(scope, input.jobId)))
    throw new SlotUnavailableError(input.day, input.slot);
  const asked = { dates: [{ day: input.day, slots: [input.slot] }], nextWorkingDay: null };
  if (!(await keptToTenantDays(scope, input.jobId, asked)).dates.length)
    throw new SlotUnavailableError(input.day, input.slot);
  const standing = await bookedJob(scope, input.jobId);
  await lockDiary(scope, standing.contractorPartyId);
  const original = await lockedBooking(scope, standing.id);
  if (
    startPassed(original, await bookingStart(scope, original), now) ||
    (input.day === original.firstDay && input.slot === original.slot)
  )
    throw new SlotUnavailableError(input.day, input.slot);
  const [previous] = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.changeOfBookingId, original.id),
        eq(bookings.status, 'held'),
      ),
    );
  if (previous) await release(scope, previous, 'replaced', input.by, now);
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: original.contractorPartyId,
      from: input.day,
      days: daysNeeded(original.minutes) + MULTI_DAY_SLACK_DAYS,
      ignoreBookingId: original.id,
    },
    now,
  );
  const days = daysFor(capacities, input.slot, original.minutes);
  if (!days || original.minutes > SLOT_CAPACITY_MIN.am !== (input.slot === 'full_day'))
    throw new SlotUnavailableError(input.day, input.slot);
  const id = randomUUID();
  const holdExpiresAt = new Date(now.getTime() + SLOT_HOLD_MINUTES * 60_000);
  await scope.tx.insert(bookings).values({
    id,
    businessId: scope.businessId,
    jobId: original.jobId,
    changeOfBookingId: original.id,
    contractorPartyId: original.contractorPartyId,
    status: 'held',
    slot: input.slot,
    days,
    firstDay: days[0]!,
    lastDay: days.at(-1)!,
    minutes: original.minutes,
    heldBy: input.by,
    heldAt: now,
    holdExpiresAt,
    startsAt: bookedStart(days[0]!, input.slot, capacities[0]?.window),
  });
  await appendEvent(scope, {
    type: 'booking.held',
    actor: input.by,
    subjectId: id,
    payload: {
      contractorPartyId: original.contractorPartyId,
      day: input.day,
      slot: input.slot,
      days: days.length,
      holdExpiresAt: holdExpiresAt.toISOString(),
    },
    idempotencyKey: `booking.held:${id}`,
    occurredAt: now,
    jobId: original.jobId,
    partyId: original.contractorPartyId,
  });
  const evening = await eveningDifference(scope, original.jobId, original.slot, input.slot);
  const { windowPence } = await windowSettlement(scope, original.jobId, original.slot, input.slot, input.day);
  return {
    changeId: id,
    holdExpiresAt: holdExpiresAt.toISOString(),
    feePence: feeFor(original, await bookingStart(scope, original), now),
    eveningPence: evening.chargePence - evening.refundPence,
    ...(windowPence ? { windowPence } : {}),
  };
}

/**
 * A tenant noted on their landlord's own job was told the day, so hears a new one that someone else
 * chose. A day they picked themselves is not sent back to them.
 */
async function tellNotedTenant(
  scope: BusinessScope,
  move: { jobId: string; bookingId: string; moveId: string },
  by: Actor,
  now: Date,
): Promise<void> {
  const [job] = await scope.tx
    .select({ tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, move.jobId)));
  if (!job?.tenantPartyId || by === partyActor(job.tenantPartyId)) return;
  if (!(await tenantWasNoted(scope, move.jobId))) return;
  await enqueueJob(
    scope,
    {
      type: 'booking.confirm_notice',
      payload: { bookingId: move.bookingId, moveId: move.moveId },
      dedupeKey: `booking.confirm_notice:${move.bookingId}:${move.moveId}`,
    },
    now,
  );
}

export async function confirmDateChange(
  scope: BusinessScope,
  input: {
    jobId: string;
    changeId: string;
    acceptedFeePence: number;
    /** The evening fee charged (above 0) or given back (below 0) that the customer was shown. */
    acceptedEveningPence?: number;
    /** The paid two-hour window the move ends, which the customer was shown and agreed to give up. */
    acceptedWindowPence?: number;
    by: Actor;
  },
  now: Date = new Date(),
) {
  const original = await bookedJob(scope, input.jobId);
  await lockDiary(scope, original.contractorPartyId);
  const current = await lockedBooking(scope, original.id);
  const held = await lockedBooking(scope, input.changeId);
  if (held.changeOfBookingId !== current.id || held.jobId !== input.jobId)
    throw new BookingNotConfirmedError(held.id);
  // Retry of a completed move neither charges nor moves again.
  if (held.status === 'released') {
    if (current.days.join() === held.days.join() && current.slot === held.slot)
      return { moved: false, feePence: 0, eveningPence: 0, bookingId: current.id };
    throw new SlotUnavailableError(held.firstDay, held.slot);
  }
  const feePence = feeFor(current, await bookingStart(scope, current), now);
  const evening = await eveningDifference(scope, current.jobId, current.slot, held.slot);
  const eveningPence = evening.chargePence - evening.refundPence;
  const settlement = await windowSettlement(scope, current.jobId, current.slot, held.slot, held.firstDay);
  if (
    input.acceptedFeePence !== feePence ||
    (input.acceptedEveningPence ?? 0) !== eveningPence ||
    (input.acceptedWindowPence ?? 0) !== settlement.windowPence
  )
    throw new DateChangeFeeChangedError(input.jobId, feePence, eveningPence, settlement.windowPence);
  if (
    held.holdExpiresAt <= now ||
    current.minutes !== held.minutes ||
    startPassed(current, await bookingStart(scope, current), now)
  )
    throw new SlotUnavailableError(held.firstDay, held.slot);
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: current.contractorPartyId,
      from: held.firstDay,
      days: daysNeeded(held.minutes) + MULTI_DAY_SLACK_DAYS,
      ignoreBookingId: current.id,
      soldDays: held.days,
    },
    now,
  );
  const days = daysFor(capacities, held.slot, held.minutes);
  if (!days || days.join() !== held.days.join()) throw new SlotUnavailableError(held.firstDay, held.slot);
  await scope.tx
    .update(bookings)
    .set({
      days: held.days,
      firstDay: held.firstDay,
      lastDay: held.lastDay,
      slot: held.slot,
      startsAt: held.startsAt,
    })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, current.id)));
  await appendBookingEvent(scope, {
    type: 'booking.moved',
    actor: input.by,
    subjectId: current.id,
    payload: { day: held.firstDay, slot: held.slot, days: held.days.length, minutes: held.minutes },
    idempotencyKey: `booking.moved:${current.id}:${held.id}`,
    occurredAt: now,
    jobId: current.jobId,
    partyId: current.contractorPartyId,
  });
  await release(scope, held, 'replaced', input.by, now);
  // The customer picked the day the desk asked them to choose: that move is done, with no fee.
  if (current.moveKind === 'day')
    await closeBookingMove(scope, { booking: current, outcome: 'day_changed', by: input.by }, now);
  if (feePence)
    await addLateDateChangeFee(scope, { jobId: current.jobId, changeId: held.id, by: input.by }, now);
  await applyEveningMove(
    scope,
    {
      jobId: current.jobId,
      changeId: held.id,
      toEvening: held.slot === 'evening',
      difference: evening,
      settlement,
      by: input.by,
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: current.jobId,
        contractorPartyId: current.contractorPartyId,
        kind: 'date_change',
        subjectId: held.id,
      },
      dedupeKey: `handyman.date_change:${held.id}`,
    },
    now,
  );
  await tellNotedTenant(
    scope,
    { jobId: current.jobId, bookingId: current.id, moveId: held.id },
    input.by,
    now,
  );
  return { moved: true, feePence, eveningPence, bookingId: current.id };
}

/**
 * Holds one day's free time in a handyman's diary for a job until `until`, beside whatever place the
 * job already has, while its customer decides whether to take it. The hold counts against the diary
 * like any other until it is released or runs out.
 */
export async function holdEarlierTime(
  scope: BusinessScope,
  input: {
    jobId: string;
    contractorPartyId: string;
    day: string;
    slot: SlotType;
    minutes: number;
    until: Date;
    by: Actor;
  },
  now: Date,
): Promise<{ bookingId: string }> {
  const { jobId, contractorPartyId, day, slot, minutes } = input;
  if (!isDay(day) || minutes > SLOT_CAPACITY_MIN.am !== (slot === 'full_day'))
    throw new SlotUnavailableError(day, slot);
  await lockDiary(scope, contractorPartyId);
  const capacities = await capacityOverDays(scope, { contractorPartyId, from: day, days: 1 }, now);
  if (!daysFor(capacities, slot, minutes)) throw new SlotUnavailableError(day, slot);
  const id = randomUUID();
  await scope.tx.insert(bookings).values({
    id,
    businessId: scope.businessId,
    jobId,
    contractorPartyId,
    status: 'held',
    offerHold: true,
    slot,
    days: [day],
    firstDay: day,
    lastDay: day,
    minutes,
    heldBy: input.by,
    heldAt: now,
    holdExpiresAt: input.until,
    startsAt: bookedStart(day, slot, capacities[0]?.window),
  });
  await appendEvent(scope, {
    type: 'booking.held',
    actor: input.by,
    subjectId: id,
    payload: { contractorPartyId, day, slot, days: 1, holdExpiresAt: input.until.toISOString() },
    idempotencyKey: `booking.held:${id}`,
    occurredAt: now,
    jobId,
    partyId: contractorPartyId,
  });
  return { bookingId: id };
}

/**
 * Moves a confirmed booking to an earlier time held for it, which its customer has said yes to: the old
 * place is released with the move. No late fee, since the time was offered to them.
 */
export async function moveToEarlierTime(
  scope: BusinessScope,
  input: { jobId: string; holdId: string; by: Actor },
  now: Date,
): Promise<void> {
  const standing = await bookedJob(scope, input.jobId);
  await lockDiary(scope, standing.contractorPartyId);
  const current = await lockedBooking(scope, standing.id);
  const held = await lockedBooking(scope, input.holdId);
  if (
    current.moveKind !== null ||
    held.status !== 'held' ||
    held.holdExpiresAt <= now ||
    held.jobId !== current.jobId ||
    held.contractorPartyId !== current.contractorPartyId ||
    held.minutes !== current.minutes ||
    held.firstDay >= current.firstDay
  )
    throw new SlotUnavailableError(held.firstDay, held.slot);
  await release(scope, held, 'replaced', input.by, now);
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: current.contractorPartyId,
      from: held.firstDay,
      days: 1,
      ignoreBookingId: current.id,
    },
    now,
  );
  if (!daysFor(capacities, held.slot, held.minutes)) throw new SlotUnavailableError(held.firstDay, held.slot);
  // A date the customer was part way through choosing for themselves is overtaken.
  const choosing = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.changeOfBookingId, current.id),
        eq(bookings.status, 'held'),
      ),
    );
  for (const change of choosing) await release(scope, change, 'replaced', input.by, now);
  await scope.tx
    .update(bookings)
    .set({
      days: held.days,
      firstDay: held.firstDay,
      lastDay: held.lastDay,
      slot: held.slot,
      startsAt: held.startsAt,
    })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, current.id)));
  await appendBookingEvent(scope, {
    type: 'booking.moved',
    actor: input.by,
    subjectId: current.id,
    payload: { day: held.firstDay, slot: held.slot, days: 1, minutes: held.minutes },
    idempotencyKey: `booking.moved:${current.id}:${held.id}`,
    occurredAt: now,
    jobId: current.jobId,
    partyId: current.contractorPartyId,
  });
}

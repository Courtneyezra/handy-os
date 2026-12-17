/** Customer date changes stay on the picker (rulings 12, 136, 230, 252). */
import { randomUUID } from 'node:crypto';
import { DATE_CHANGE_FEE_PENCE, DATE_CHANGE_FREE_HOURS, partyActor, type Actor } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, tenantWasNoted, type BusinessScope } from '@handy-os/db';
import { addLateDateChangeFee } from '@handy-os/money';
import { and, eq, isNull } from 'drizzle-orm';
import {
  BookingNotConfirmedError,
  closeBookingMove,
  daysFor,
  loadJobBooking,
  lockDiary,
  lockedBooking,
  release,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  bookedStart,
  type BookingRow,
} from './bookings';

export { bookedStart };
import { daysNeeded, MULTI_DAY_SLACK_DAYS, openDays } from './capacity';
import { keptToTenantDays } from './quote-diary';
import { capacityOverDays, vouchedWeek } from './resolver';
import { dayHalves, SLOT_CAPACITY_MIN, type DayWindow, type SlotType } from './slot-times';
import { addDays, isDay, ukDay, ukInstant, weekdayOf } from './uk-time';
const { bookings, jobs } = schema;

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
    await appendEvent(scope, {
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

/** The late fee the customer accepted is not the one that applies now. */
export class DateChangeFeeChangedError extends Error {
  constructor(
    readonly jobId: string,
    readonly feePence: number,
  ) {
    super(`the date change fee for job ${jobId} is now ${feePence} pence`);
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
  );
  // A tenant's repair moves only to another of the days the tenant gave, except an emergency the
  // landlord's plan booked with none (`keptToTenantDays`).
  const { dates } = await keptToTenantDays(scope, jobId, { dates: open, nextWorkingDay: null });
  return {
    bookingId: booking.id,
    feePence: feeFor(booking, start, now),
    /** The business asked for this move: the customer is choosing because we asked them to. */
    asked: booking.moveKind === 'day',
    dates: dates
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
  return {
    changeId: id,
    holdExpiresAt: holdExpiresAt.toISOString(),
    feePence: feeFor(original, await bookingStart(scope, original), now),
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
  input: { jobId: string; changeId: string; acceptedFeePence: number; by: Actor },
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
      return { moved: false, feePence: 0, bookingId: current.id };
    throw new SlotUnavailableError(held.firstDay, held.slot);
  }
  const feePence = feeFor(current, await bookingStart(scope, current), now);
  if (input.acceptedFeePence !== feePence) throw new DateChangeFeeChangedError(input.jobId, feePence);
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
  await appendEvent(scope, {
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
  return { moved: true, feePence, bookingId: current.id };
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
  await appendEvent(scope, {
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

/**
 * A job's place in a handyman's diary: held until a time (`BOOKING_STATUSES`), or booked.
 *
 * Every write here goes through the one resolver first: a place is given only where `capacityOverDays`
 * says the day can take the work, and what is given comes off what the resolver offers the next
 * person. One handyman's diary is written by one transaction at a time, so two customers cannot be
 * given the same morning.
 *
 * A hold needs no clock to end it. Once `hold_expires_at` has passed the resolver stops counting it,
 * and the place is anyone's. Paying after that still books the day if nobody has taken it.
 */
import { randomUUID } from 'node:crypto';
import {
  DIARY_SLOTS,
  isUuid,
  type Actor,
  type BookingMoveKind,
  type BookingMoveOutcome,
  type BookingMoveReason,
  type BookingReleaseReason,
  type EarlyStartHow,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { loadQuoteForJob, onSiteMinutes } from '@handy-os/quoting';
import { and, eq, gt, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  dayFits,
  daysNeeded,
  freeIn,
  MULTI_DAY_SLACK_DAYS,
  workingDaysFrom,
  type DayCapacity,
} from './capacity';
import { lockDiary } from './diary-lock';
import { capacityOverDays, heldExtraVisits, takenMinutes } from './resolver';
import {
  dayHalves,
  dayShare,
  halfCapacity,
  minuteOfDay,
  SLOT_CAPACITY_MIN,
  SLOT_TIMES,
  slotOpens,
  type DayWindow,
  type SlotType,
} from './slot-times';
import { daysBetween, isDay, ukDay, ukInstant, ukParts, weekdayOf } from './uk-time';

const { bookings, events, tasks } = schema;

/** UK slot start as an instant, including summer time. Slot starts never land in a DST gap. */
export function bookedStart(day: string, slot: SlotType, window?: DayWindow): Date {
  const halves = dayHalves(window);
  const period = slot === 'evening' ? null : halves[slot === 'pm' ? 'pm' : 'am'];
  const start = period?.start;
  const time =
    start === undefined
      ? SLOT_TIMES[slot].start
      : `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`;
  return ukInstant(day, time);
}
/**
 * When a visit of `minutes` that begins in `slot` on `day` finishes, working through that day's own
 * periods (`window`: the handyman's hours that day, the standard day when absent): the lunch gap between
 * morning and afternoon is not worked, so five hours from 09:00 end at 15:00, not 14:00. A visit longer
 * than the day's remaining periods ends where they do.
 */
export function visitFinish(day: string, slot: SlotType, minutes: number, window?: DayWindow): Date {
  const halves = dayHalves(window);
  const periods = (slot === 'pm' ? [halves.pm] : [halves.am, halves.pm]).filter((p) => p !== null);
  let left = minutes;
  let end = periods[0]?.start ?? minuteOfDay(SLOT_TIMES[slot].start);
  for (const period of periods) {
    const take = Math.min(left, period.end - period.start);
    end = period.start + take;
    left -= take;
    if (left <= 0) break;
  }
  const time = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
  return ukInstant(day, time);
}

/** How long a place is kept for a customer who has pressed pay. */
export const SLOT_HOLD_MINUTES = 20;

/** The day cannot take the work: it was never open, or somebody else has it now. Pick another. */
export class SlotUnavailableError extends Error {
  constructor(
    readonly day: string,
    readonly slot: SlotType,
  ) {
    super(`${day} (${slot}) cannot take this job`);
    this.name = 'SlotUnavailableError';
  }
}

/** The job already has its date. Moving a booking is not a hold. */
export class JobAlreadyBookedError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} is already booked`);
    this.name = 'JobAlreadyBookedError';
  }
}

export class BookingNotFoundError extends Error {
  constructor(readonly bookingId: string) {
    super(`this business has no booking ${bookingId}`);
    this.name = 'BookingNotFoundError';
  }
}

export type BookingRow = typeof bookings.$inferSelect;

/** Handy work in a handyman's diary on a day a change would shut. */
export interface WorkOnClosingDay {
  bookingId: string;
  jobId: string;
  /** The first of its days the change would shut. */
  day: string;
  slot: SlotType;
  /** `held`: not booked, and kept until its hold runs out (`BOOKING_STATUSES`). */
  status: 'held' | 'confirmed';
  /** Set when the day is a later extra-work visit of the job, whose booked day is not the one shut. */
  extraWorkId?: string;
}

/**
 * The held and booked work, from `from` on, that a change to his diary would leave on a shut day:
 * a day named in `days`, or a day of a weekday named in `weekdays` that `keepOpen` (a day he has
 * typed in as a working day) does not hold open. A hold that has run out is nobody's. Each booking,
 * and each later extra-work visit, once, at its first such day. Captain, 25 Oct 2026: a day off over Handy work is never silent.
 */
export async function workOnClosingDays(
  scope: BusinessScope,
  input: {
    contractorPartyId: string;
    from: string;
    days: readonly string[];
    weekdays: readonly number[];
    keepOpen?: readonly string[];
  },
  now: Date = new Date(),
): Promise<WorkOnClosingDay[]> {
  if (!input.days.length && !input.weekdays.length) return [];
  const rows = await scope.tx
    .select({
      id: bookings.id,
      jobId: bookings.jobId,
      days: bookings.days,
      slot: bookings.slot,
      status: bookings.status,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, input.contractorPartyId),
        gte(bookings.lastDay, input.from),
        or(
          eq(bookings.status, 'confirmed'),
          and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
        ),
      ),
    );
  const keepOpen = new Set(input.keepOpen ?? []);
  const shuts = (day: string) =>
    day >= input.from &&
    (input.days.includes(day) || (input.weekdays.includes(weekdayOf(day)) && !keepOpen.has(day)));
  const extra = (await heldExtraVisits(scope, input.contractorPartyId)).map((visit) => ({
    ...visit,
    id: visit.bookingId,
    status: 'confirmed' as const,
  }));
  const booked: Array<(typeof rows)[number] & { extraWorkId?: string }> = rows;
  return [...booked, ...extra]
    .flatMap((row) => {
      const day = [...row.days].sort().find(shuts);
      return day
        ? [
            {
              bookingId: row.id,
              jobId: row.jobId,
              day,
              slot: row.slot,
              status: row.status === 'held' ? ('held' as const) : ('confirmed' as const),
              ...(row.extraWorkId ? { extraWorkId: row.extraWorkId } : {}),
            },
          ]
        : [];
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.bookingId.localeCompare(b.bookingId));
}

/** The days the work takes from `day` in that slot, or null when the diary cannot take it there. */
export function daysFor(
  capacities: readonly DayCapacity[],
  slot: SlotType,
  minutes: number,
): string[] | null {
  const first = capacities[0];
  if (!first) return null;
  if (slot === 'full_day') return workingDaysFrom(capacities, minutes);
  return freeIn(first, slot) >= minutes ? [first.day] : null;
}

const holdEndsAt = (input: HoldRequest, now: Date): Date =>
  new Date(now.getTime() + (input.holdMinutes ?? SLOT_HOLD_MINUTES) * 60_000);

/** The job's place in the diary as it stands: held or confirmed. Null when it has none. */
export async function loadJobBooking(scope: BusinessScope, jobId: string): Promise<BookingRow | null> {
  const [row] = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        inArray(bookings.status, ['held', 'confirmed']),
        isNull(bookings.changeOfBookingId),
        eq(bookings.offerHold, false),
      ),
    );
  return row ?? null;
}

export interface HoldRequest {
  jobId: string;
  contractorPartyId: string;
  /** The day the work starts, 'YYYY-MM-DD' in UK time. */
  day: string;
  slot: SlotType;
  /** How long the work takes. Up to a half day takes a morning or an afternoon; longer takes whole days. */
  minutes: number;
  by: Actor;
  holdMinutes?: number;
  /** Days already sold to this job, when a paid hold is taken again: a lapsed confirmation does not shut them. */
  soldDays?: readonly string[];
  /**
   * The customer's express request to start inside the 14-day cancellation period (CCR reg 36), with
   * the version and the words they were shown. Kept on the booking with when it was made: `requestedAt`,
   * or now when the request is made with this hold.
   */
  earlyStartRequest?: { version: number; wording: string; requestedAt?: string; how?: EarlyStartHow };
}

export interface HeldSlot {
  bookingId: string;
  days: string[];
  slot: SlotType;
  holdExpiresAt: Date;
  /** False when the job already held exactly this: the same place, its hold kept for no less than asked. */
  created: boolean;
}

/**
 * Hold a place in a handyman's diary for a job that is not booked, for `holdMinutes` or else
 * `SLOT_HOLD_MINUTES`. A job holds one place at a time: choosing again gives up the last choice, and
 * choosing the same keeps the place for the full hold again. Refused when the diary cannot take the
 * work there.
 */
export async function holdSlot(
  scope: BusinessScope,
  input: HoldRequest,
  now: Date = new Date(),
): Promise<HeldSlot> {
  const { jobId, contractorPartyId, day, slot, minutes } = input;
  if (!isUuid(jobId) || !isUuid(contractorPartyId))
    throw new TypeError('a booking is for a job and a handyman: both are uuids');
  if (!isDay(day)) throw new TypeError(`a day is written YYYY-MM-DD, not ${JSON.stringify(day)}`);
  if (!(DIARY_SLOTS as readonly string[]).includes(slot))
    throw new TypeError(`${JSON.stringify(slot)} is not a part of a day`);
  if (!Number.isInteger(minutes) || minutes < 1) throw new RangeError('work takes a whole number of minutes');
  // A job of more than a half day is given whole days; a shorter one a morning or an afternoon.
  // The evening holds up to its own length; any other part follows the half day.
  if (
    slot === 'evening'
      ? minutes > SLOT_CAPACITY_MIN.evening
      : minutes > SLOT_CAPACITY_MIN.am !== (slot === 'full_day')
  )
    throw new SlotUnavailableError(day, slot);

  await lockDiary(scope, contractorPartyId);
  const live = await loadJobBooking(scope, jobId);
  if (live?.status === 'confirmed') throw new JobAlreadyBookedError(jobId);
  if (live) {
    const same =
      live.contractorPartyId === contractorPartyId &&
      live.firstDay === day &&
      live.slot === slot &&
      live.minutes === minutes &&
      (live.earlyStartRequest?.version ?? null) === (input.earlyStartRequest?.version ?? null);
    if (same && live.holdExpiresAt > now) {
      const holdExpiresAt = holdEndsAt(input, now);
      if (live.holdExpiresAt < holdExpiresAt) {
        await scope.tx
          .update(bookings)
          .set({ holdExpiresAt })
          .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, live.id)));
        await appendEvent(scope, {
          type: 'booking.held',
          actor: input.by,
          subjectId: live.id,
          payload: {
            contractorPartyId,
            day,
            slot,
            days: live.days.length,
            holdExpiresAt: holdExpiresAt.toISOString(),
            ...(live.earlyStartRequest ? { earlyStartRequested: true } : {}),
          },
          idempotencyKey: `booking.held:${live.id}:${holdExpiresAt.toISOString()}`,
          occurredAt: now,
          jobId,
          partyId: contractorPartyId,
        });
      }
      return {
        bookingId: live.id,
        days: live.days,
        slot,
        holdExpiresAt: live.holdExpiresAt < holdExpiresAt ? holdExpiresAt : live.holdExpiresAt,
        created: false,
      };
    }
    await release(scope, live, 'replaced', input.by, now);
  }

  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId,
      from: day,
      days: daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS,
      soldDays: input.soldDays,
    },
    now,
  );
  const days = daysFor(capacities, slot, minutes);
  if (!days) throw new SlotUnavailableError(day, slot);

  const bookingId = randomUUID();
  const holdExpiresAt = holdEndsAt(input, now);
  await scope.tx.insert(bookings).values({
    id: bookingId,
    businessId: scope.businessId,
    jobId,
    contractorPartyId,
    status: 'held',
    slot,
    days,
    firstDay: days[0]!,
    lastDay: days.at(-1)!,
    minutes,
    heldBy: input.by,
    heldAt: now,
    holdExpiresAt,
    startsAt: bookedStart(days[0]!, slot, capacities[0]?.window),
    earlyStartRequest: input.earlyStartRequest
      ? {
          version: input.earlyStartRequest.version,
          wording: input.earlyStartRequest.wording,
          requestedAt: input.earlyStartRequest.requestedAt ?? now.toISOString(),
          ...(input.earlyStartRequest.how ? { how: input.earlyStartRequest.how } : {}),
        }
      : null,
  });
  await appendEvent(scope, {
    type: 'booking.held',
    actor: input.by,
    subjectId: bookingId,
    payload: {
      contractorPartyId,
      day,
      slot,
      days: days.length,
      holdExpiresAt: holdExpiresAt.toISOString(),
      ...(input.earlyStartRequest ? { earlyStartRequested: true } : {}),
    },
    idempotencyKey: `booking.held:${bookingId}`,
    occurredAt: now,
    jobId,
    partyId: contractorPartyId,
  });
  return { bookingId, days, slot, holdExpiresAt, created: true };
}

export async function release(
  scope: BusinessScope,
  booking: Pick<BookingRow, 'id' | 'jobId' | 'contractorPartyId'>,
  reason: BookingReleaseReason,
  by: Actor,
  now: Date,
): Promise<void> {
  // A confirmed place given up (its job cancelled) is no longer booked: its confirmation and any move
  // asked for on it go with it, as the table's checks require. The event record keeps both.
  await scope.tx
    .update(bookings)
    .set({
      status: 'released',
      releasedAt: now,
      releasedReason: reason,
      confirmedAt: null,
      moveKind: null,
      moveReason: null,
      moveRequestedAt: null,
      moveRequestedBy: null,
    })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
  await appendEvent(scope, {
    type: 'booking.released',
    actor: by,
    subjectId: booking.id,
    payload: { reason },
    idempotencyKey: `booking.released:${booking.id}`,
    occurredAt: now,
    jobId: booking.jobId,
    partyId: booking.contractorPartyId,
  });
}

export async function lockedBooking(scope: BusinessScope, bookingId: string): Promise<BookingRow> {
  const [row] = isUuid(bookingId)
    ? await scope.tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, bookingId)))
        .for('update')
    : [];
  if (!row) throw new BookingNotFoundError(bookingId);
  return row;
}

// ---------------------------------------------------------------- a move the desk asks for

/** A move the desk has asked for on a confirmed booking, while it is still open. */
export interface BookingMove {
  kind: BookingMoveKind;
  reason: BookingMoveReason;
  requestedAt: Date;
  requestedBy: Actor;
}

/**
 * How many times something has already happened to a booking: the next one's place in the record,
 * so an event's key is the same when the same step is retried and different for the step after it.
 */
async function recordedTimes(
  scope: BusinessScope,
  bookingId: string,
  type: 'booking.move_requested' | 'booking.move_closed' | 'booking.handyman_changed',
): Promise<number> {
  const [row] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), eq(events.subjectId, bookingId), eq(events.type, type)),
    );
  return row?.n ?? 0;
}

/** The move open on a booking, or null. */
export function openMoveOf(
  booking: Pick<BookingRow, 'moveKind' | 'moveReason' | 'moveRequestedAt' | 'moveRequestedBy'>,
): BookingMove | null {
  if (!booking.moveKind || !booking.moveReason || !booking.moveRequestedAt || !booking.moveRequestedBy)
    return null;
  return {
    kind: booking.moveKind,
    reason: booking.moveReason,
    requestedAt: booking.moveRequestedAt,
    requestedBy: booking.moveRequestedBy as Actor,
  };
}

/**
 * Record that the desk has asked to move a confirmed booking. The booking itself stands exactly as it
 * was: its handyman, its day, its price and its deposit change only when the new handyman takes it
 * (`transferBooking`) or the customer picks the new day (`confirmDateChange`). Asked again, the open
 * move is replaced by this one. The caller holds the diary's lock and the booking's row.
 */
export async function requestBookingMove(
  scope: BusinessScope,
  input: { booking: BookingRow; kind: BookingMoveKind; reason: BookingMoveReason; by: Actor },
  now: Date = new Date(),
): Promise<BookingMove & { round: number }> {
  const { booking, kind, reason, by } = input;
  if (booking.status !== 'confirmed' || booking.changeOfBookingId)
    throw new BookingNotConfirmedError(booking.id);
  // Which asking this is, counted on the record: the first is 1.
  const round = (await recordedTimes(scope, booking.id, 'booking.move_requested')) + 1;
  await scope.tx
    .update(bookings)
    .set({ moveKind: kind, moveReason: reason, moveRequestedAt: now, moveRequestedBy: by })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
  await appendEvent(scope, {
    type: 'booking.move_requested',
    actor: by,
    subjectId: booking.id,
    payload: { kind, reason, contractorPartyId: booking.contractorPartyId },
    idempotencyKey: `booking.move_requested:${booking.id}:${round}`,
    occurredAt: now,
    jobId: booking.jobId,
    partyId: booking.contractorPartyId,
  });
  return { kind, reason, requestedAt: now, requestedBy: by, round };
}

/**
 * End the move open on a booking: the row's move is cleared and the event says how it ended. The
 * business asked for the move, so its fee is nothing. A booking with no move open is left alone.
 */
export async function closeBookingMove(
  scope: BusinessScope,
  input: { booking: BookingRow; outcome: BookingMoveOutcome; by: Actor },
  now: Date = new Date(),
): Promise<boolean> {
  const move = openMoveOf(input.booking);
  if (!move) return false;
  await scope.tx
    .update(bookings)
    .set({ moveKind: null, moveReason: null, moveRequestedAt: null, moveRequestedBy: null })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, input.booking.id)));
  await appendEvent(scope, {
    type: 'booking.move_closed',
    actor: input.by,
    subjectId: input.booking.id,
    payload: { kind: move.kind, outcome: input.outcome, feePence: 0 },
    idempotencyKey: `booking.move_closed:${input.booking.id}:${await recordedTimes(scope, input.booking.id, 'booking.move_closed')}`,
    occurredAt: now,
    jobId: input.booking.jobId,
    partyId: input.booking.contractorPartyId,
  });
  return true;
}

/**
 * Whether another handyman's diary can take a booked place exactly as it stands: the same days, the
 * same part of the day. Read through the one resolver. Answers when his visit would start, by his own
 * hours, or null when his diary cannot take it.
 */
export async function bookingFits(
  scope: BusinessScope,
  booking: Pick<BookingRow, 'id' | 'days' | 'firstDay' | 'slot' | 'minutes'>,
  contractorPartyId: string,
  now: Date = new Date(),
): Promise<{ startsAt: Date } | null> {
  const capacities = [];
  for (const day of booking.days) {
    const [capacity] = await capacityOverDays(
      scope,
      { contractorPartyId, from: day, days: 1, ignoreBookingId: booking.id },
      now,
    );
    capacities.push(capacity!);
  }
  if (
    capacities.length === 0 ||
    !capacities.every((capacity) =>
      booking.slot === 'full_day'
        ? // A morning grown into a full day can be short, and still needs both halves.
          dayFits(capacity, Math.max(booking.minutes, SLOT_CAPACITY_MIN.am + 1))
        : freeIn(capacity, booking.slot) >= booking.minutes,
    )
  )
    return null;
  return { startsAt: bookedStart(booking.firstDay, booking.slot, capacities[0]?.window) };
}

/** The job's work goes with its place: the tasks the first handyman was to do are the new one's. */
async function passTasks(
  scope: BusinessScope,
  booking: Pick<BookingRow, 'id' | 'jobId' | 'contractorPartyId'>,
  to: string,
  by: Actor,
  now: Date,
): Promise<void> {
  const from = booking.contractorPartyId;
  const passed = await scope.tx
    .update(tasks)
    .set({ assigneePartyId: to })
    .where(
      and(
        eq(tasks.businessId, scope.businessId),
        eq(tasks.jobId, booking.jobId),
        eq(tasks.assigneePartyId, from),
      ),
    )
    .returning({ id: tasks.id });
  const handover = await recordedTimes(scope, booking.id, 'booking.handyman_changed');
  for (const task of passed)
    await appendEvent(scope, {
      type: 'task.assignee_changed',
      actor: by,
      subjectId: task.id,
      payload: { jobId: booking.jobId, fromPartyId: from, toPartyId: to },
      idempotencyKey: `task.assignee_changed:${task.id}:${handover}`,
      occurredAt: now,
      jobId: booking.jobId,
      partyId: to,
    });
}

/**
 * Pass a confirmed booking to another handyman: the same job, the same days, the same part of the
 * day. Refused (`SlotUnavailableError`) when his diary cannot take it there. A slot the customer was
 * holding as a change of date in the first handyman's diary is given up, and a move the desk had
 * open on the booking ends here. A booking already his is left alone.
 */
export async function transferBooking(
  scope: BusinessScope,
  input: { bookingId: string; toContractorPartyId: string; by: Actor },
  now: Date = new Date(),
): Promise<{ transferred: boolean; fromContractorPartyId: string }> {
  if (!isUuid(input.toContractorPartyId)) throw new TypeError('a booking passes to a handyman: a uuid');
  const [found] = isUuid(input.bookingId)
    ? await scope.tx
        .select({ contractorPartyId: bookings.contractorPartyId })
        .from(bookings)
        .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, input.bookingId)))
    : [];
  if (!found) throw new BookingNotFoundError(input.bookingId);
  // Both diaries, always in the same order, so two transfers cannot wait on each other.
  for (const partyId of [...new Set([found.contractorPartyId, input.toContractorPartyId])].sort())
    await lockDiary(scope, partyId);
  const booking = await lockedBooking(scope, input.bookingId);
  if (booking.status !== 'confirmed' || booking.changeOfBookingId)
    throw new BookingNotConfirmedError(booking.id);
  const from = booking.contractorPartyId;
  if (from === input.toContractorPartyId) return { transferred: false, fromContractorPartyId: from };
  const fit = await bookingFits(scope, booking, input.toContractorPartyId, now);
  if (!fit) throw new SlotUnavailableError(booking.firstDay, booking.slot);
  const [held] = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.changeOfBookingId, booking.id),
        eq(bookings.status, 'held'),
      ),
    );
  if (held) await release(scope, held, 'replaced', input.by, now);
  await scope.tx
    .update(bookings)
    .set({ contractorPartyId: input.toContractorPartyId, startsAt: fit.startsAt })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
  await appendEvent(scope, {
    type: 'booking.handyman_changed',
    actor: input.by,
    subjectId: booking.id,
    payload: {
      fromContractorPartyId: from,
      toContractorPartyId: input.toContractorPartyId,
      day: booking.firstDay,
      slot: booking.slot,
    },
    idempotencyKey: `booking.handyman_changed:${booking.id}:${await recordedTimes(scope, booking.id, 'booking.handyman_changed')}`,
    occurredAt: now,
    jobId: booking.jobId,
    partyId: input.toContractorPartyId,
  });
  await passTasks(scope, booking, input.toContractorPartyId, input.by, now);
  await closeBookingMove(
    scope,
    {
      booking: { ...booking, contractorPartyId: input.toContractorPartyId },
      outcome: 'handyman_changed',
      by: input.by,
    },
    now,
  );
  return { transferred: true, fromContractorPartyId: from };
}

/**
 * Give up a held place: the customer chose again or cancelled their payment, or it failed. A place already given up
 * stays given up, and a confirmed booking is not a hold: releasing either changes nothing.
 */
export async function releaseHold(
  scope: BusinessScope,
  input: { bookingId: string; reason: BookingReleaseReason; by: Actor },
  now: Date = new Date(),
): Promise<{ released: boolean }> {
  const booking = await lockedBooking(scope, input.bookingId);
  if (booking.status !== 'held') return { released: false };
  await release(scope, booking, input.reason, input.by, now);
  return { released: true };
}

export interface ConfirmedBooking {
  /** False when the place had gone: the hold ran out and somebody else has the day. */
  booked: boolean;
  bookingId: string;
  contractorPartyId: string;
  days: string[];
  slot: SlotType;
  /**
   * Booked days his diary no longer opens: a day off typed, a weekday switched off or a date
   * blocked while the customer was paying. The booking stands (the customer has paid for that
   * day); the caller puts the clash in front of Ben. Empty when nothing changed.
   */
  closedDays: string[];
}

/** Why a day is open; any other basis means the diary has shut it. */
const OPEN_BASES: ReadonlySet<string> = new Set(['standing_pattern', 'typed_day']);

/** The days of a booking his diary would not open now, its own place read past. */
async function closedDaysOf(scope: BusinessScope, booking: BookingRow, now: Date): Promise<string[]> {
  const span = Math.round((Date.parse(booking.lastDay) - Date.parse(booking.firstDay)) / 86_400_000) + 1;
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: booking.contractorPartyId,
      from: booking.firstDay,
      days: span,
      ignoreBookingId: booking.id,
      soldDays: booking.days,
    },
    now,
  );
  return capacities
    .filter((day) => booking.days.includes(day.day) && !OPEN_BASES.has(day.basis))
    .map((day) => day.day);
}

/**
 * The booked job's work: one task for the handyman per line of the quote the customer paid, less
 * the lines they declined. Each is what a before and an after photo are taken of before the job can
 * be completed.
 */
async function createLineTasks(
  scope: BusinessScope,
  booking: BookingRow,
  by: Actor,
  now: Date,
  declinedLineKeys: readonly string[],
  extraTasks: readonly ExtraTask[],
) {
  for (const task of extraTasks) {
    const taskId = randomUUID();
    await scope.tx.insert(tasks).values({
      id: taskId,
      businessId: scope.businessId,
      jobId: booking.jobId,
      title: task.title,
      assigneePartyId: booking.contractorPartyId,
      capability: 'human',
      estimatedMinutes: task.minutes,
      status: 'pending',
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: by,
      subjectId: taskId,
      payload: { jobId: booking.jobId },
      idempotencyKey: `task.created:${task.key}:${booking.id}`,
      occurredAt: now,
      jobId: booking.jobId,
    });
  }
  const quote = await loadQuoteForJob(scope, booking.jobId);
  const version = quote?.current?.status === 'approved' ? quote.current : null;
  if (!version) return;
  for (const line of version.lines) {
    if (declinedLineKeys.includes(line.lineKey)) continue;
    const taskId = randomUUID();
    await scope.tx.insert(tasks).values({
      id: taskId,
      businessId: scope.businessId,
      jobId: booking.jobId,
      title: line.description,
      assigneePartyId: booking.contractorPartyId,
      capability: 'human',
      estimatedMinutes: onSiteMinutes([line]),
      status: 'pending',
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: by,
      subjectId: taskId,
      payload: { jobId: booking.jobId },
      idempotencyKey: `task.created:line:${version.id}:${line.lineKey}`,
      occurredAt: now,
      jobId: booking.jobId,
    });
  }
}

/** Work booked with the visit that is not a line of the quote: the customer's welcome gift. */
export interface ExtraTask {
  /** What makes it this task: the same when the same booking is confirmed again. */
  key: string;
  title: string;
  minutes: number;
}

/**
 * Book a held place: the customer has paid. A hold that has not run out is simply booked, with a
 * task for each line of the quote they kept (`declinedLineKeys` are the lines they declined), and
 * the answer names any of its days the diary has shut since (`closedDays`; captain, 25 Oct 2026: it
 * still books, and Ben moves it). One that has run out is booked if the diary can still take the
 * work there; if somebody else has the day by now it is given up, and the answer says the job has
 * no date. Booking it queues the customer's confirmation.
 */
export async function confirmBooking(
  scope: BusinessScope,
  input: {
    bookingId: string;
    by: Actor;
    declinedLineKeys?: readonly string[];
    extraTasks?: readonly ExtraTask[];
    /**
     * When the queued confirmation to the customer falls due. At once, unless the caller sends it
     * itself after its commit and the queued one is only the retry.
     */
    confirmationDueAt?: Date;
    /** False books the day without a word to the customer. */
    tellCustomer?: boolean;
  },
  now: Date = new Date(),
): Promise<ConfirmedBooking> {
  const booking = await lockedBooking(scope, input.bookingId);
  const answer = {
    bookingId: booking.id,
    contractorPartyId: booking.contractorPartyId,
    days: booking.days,
    slot: booking.slot,
    closedDays: [] as string[],
  };
  if (booking.changeOfBookingId)
    throw new TypeError('a proposed move is confirmed through confirmDateChange');
  if (booking.status === 'confirmed') return { ...answer, booked: true };
  if (booking.status === 'released') return { ...answer, booked: false };

  await lockDiary(scope, booking.contractorPartyId);
  if (booking.holdExpiresAt <= now) {
    const capacities = await capacityOverDays(
      scope,
      {
        contractorPartyId: booking.contractorPartyId,
        from: booking.firstDay,
        days: Math.round((Date.parse(booking.lastDay) - Date.parse(booking.firstDay)) / 86_400_000) + 1,
        ignoreBookingId: booking.id,
      },
      now,
    );
    const taken = await takenMinutes(
      scope,
      {
        contractorPartyId: booking.contractorPartyId,
        from: booking.firstDay,
        to: booking.lastDay,
        ignoreBookingId: booking.id,
      },
      now,
    );
    const lost = booking.days.some((day) => {
      const capacity = capacities.find((candidate) => candidate.day === day);
      if (capacity && OPEN_BASES.has(capacity.basis))
        return booking.slot === 'full_day'
          ? capacity.freeMinutes.am < SLOT_CAPACITY_MIN.am || capacity.freeMinutes.pm < SLOT_CAPACITY_MIN.pm
          : freeIn(capacity, booking.slot) < booking.minutes;
      const on = taken.get(day);
      if (!on) return false;
      return booking.slot === 'full_day'
        ? on.taken.am > 0 || on.taken.pm > 0
        : on.taken[booking.slot] + on.between[booking.slot] + booking.minutes >
            SLOT_CAPACITY_MIN[booking.slot];
    });
    if (lost) {
      await release(scope, booking, 'slot_taken', input.by, now);
      return { ...answer, booked: false };
    }
  }
  await scope.tx
    .update(bookings)
    .set({ status: 'confirmed', confirmedAt: now })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
  await appendEvent(scope, {
    type: 'booking.confirmed',
    actor: input.by,
    subjectId: booking.id,
    payload: {
      contractorPartyId: booking.contractorPartyId,
      day: booking.firstDay,
      slot: booking.slot,
      days: booking.days.length,
    },
    idempotencyKey: `booking.confirmed:${booking.id}`,
    occurredAt: now,
    jobId: booking.jobId,
    partyId: booking.contractorPartyId,
  });
  await createLineTasks(scope, booking, input.by, now, input.declinedLineKeys ?? [], input.extraTasks ?? []);
  // Queued here so that every way of booking a visit tells her its day, unless it is to be quiet.
  if (input.tellCustomer !== false)
    await enqueueJob(
      scope,
      {
        type: 'booking.confirm_notice',
        payload: { bookingId: booking.id },
        dedupeKey: `booking.confirm_notice:${booking.id}`,
        runAt: input.confirmationDueAt ?? now,
      },
      now,
    );
  // A hold still running is booked as it stands; say whether the diary has shut any of its days since.
  return { ...answer, booked: true, closedDays: await closedDaysOf(scope, booking, now) };
}

/** The booking is not a confirmed place in the diary. */
export class BookingNotConfirmedError extends Error {
  constructor(readonly bookingId: string) {
    super(`booking ${bookingId} is not confirmed`);
    this.name = 'BookingNotConfirmedError';
  }
}

export interface RewalkResult {
  bookingId: string;
  day: string;
  slot: SlotType;
  days: string[];
  minutes: number;
  /** False when the booking was already this long: nothing was written. */
  moved: boolean;
}

/**
 * The part of the day a visit takes once it is `minutes` long, on the days it already has, or null
 * when they cannot hold it. A visit never changes day or start to grow: a morning may run on into
 * the afternoon, becoming a full day, when the rest of the day holds nothing else, and an afternoon
 * has nowhere to go. On a day of the visit that is today, the added work starts no earlier than now
 * or the visit's booked end, and must finish inside that part.
 */
export async function stretchedSlot(
  scope: BusinessScope,
  visit: {
    contractorPartyId: string;
    days: readonly string[];
    slot: SlotType;
    minutes: number;
    /** Its own start on its first day, where one is kept. */
    startsAt?: Date | null;
    /** Which place in the diary is the visit itself. */
    bookingId?: string;
    extraWorkId?: string;
  },
  minutes: number,
  now: Date,
): Promise<SlotType | null> {
  if (minutes <= visit.minutes) return visit.slot;
  const today = ukDay(now);
  const ahead = visit.days.filter((day) => day >= today);
  if (!ahead.length) return null;
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId: visit.contractorPartyId,
      from: ahead[0]!,
      days: daysBetween(ahead[0]!, ahead.at(-1)!) + 1,
      ignoreBookingId: visit.bookingId,
      ignoreExtraWorkId: visit.extraWorkId,
      visitUnderWay: true,
      soldDays: visit.days,
    },
    now,
  );
  const on = new Map(capacities.map((capacity) => [capacity.day, capacity]));
  const added = minutes - visit.minutes;
  /** The minutes of the clock left for more work on `day` before `slot` ends there. */
  const clockLeft = (day: string, slot: SlotType): number => {
    if (day !== today) return Infinity;
    const window = on.get(day)!.window;
    const kept = visit.startsAt && ukDay(visit.startsAt) === day ? ukParts(visit.startsAt) : null;
    const start = kept ? kept.hour * 60 + kept.minute : slotOpens(visit.slot, window);
    const clock = ukParts(now);
    const from = Math.max(clock.hour * 60 + clock.minute, start + dayShare(visit, day));
    const end =
      slot === 'full_day'
        ? minuteOfDay(window?.endTime || SLOT_TIMES.full_day.end)
        : slot === 'evening'
          ? minuteOfDay(SLOT_TIMES.evening.end)
          : (dayHalves(window)[slot]?.end ?? minuteOfDay(SLOT_TIMES[slot].end));
    return end - from;
  };
  if (visit.slot !== 'full_day') {
    const day = ahead[0]!;
    const capacity = on.get(day)!;
    if (freeIn(capacity, visit.slot) >= minutes && clockLeft(day, visit.slot) >= added) return visit.slot;
    if (visit.slot !== 'am') return null;
    const room = halfCapacity(capacity.window);
    const { am, pm } = capacity.freeMinutes;
    // A full day takes both halves, so another job in either would be pushed back by this one.
    return am === room.am && pm === room.pm && minutes <= am + pm && clockLeft(day, 'full_day') >= added
      ? 'full_day'
      : null;
  }
  const spare = ahead.reduce((sum, day) => {
    const free = on.get(day)!.freeMinutes;
    const room = Math.min(free.am + free.pm - dayShare(visit, day), clockLeft(day, 'full_day'));
    return sum + Math.max(0, room);
  }, 0);
  return added <= spare ? 'full_day' : null;
}

/**
 * Give a confirmed booking a new length where it is: its days and its start stand, and `slot` is the
 * part of the day `stretchedSlot` found it takes at that length, with the diary locked since. The
 * row change is `booking.moved`, because the diary changed.
 */
export async function rewalkBooking(
  scope: BusinessScope,
  input: {
    bookingId: string;
    minutes: number;
    slot: SlotType;
    by: Actor;
    /** What changed it, the same when the same change is retried: the accepted extra work's id. */
    cause: string;
  },
  now: Date = new Date(),
): Promise<RewalkResult> {
  if (!Number.isInteger(input.minutes) || input.minutes < 1)
    throw new RangeError('work takes a whole number of minutes');
  const booking = await lockedBooking(scope, input.bookingId);
  if (booking.status !== 'confirmed') throw new BookingNotConfirmedError(booking.id);
  const stands = {
    bookingId: booking.id,
    day: booking.firstDay,
    days: booking.days,
  };
  if (booking.minutes === input.minutes)
    return { ...stands, slot: booking.slot, minutes: booking.minutes, moved: false };

  const { slot } = input;
  await scope.tx
    .update(bookings)
    .set({ slot, minutes: input.minutes })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, booking.id)));
  await appendEvent(scope, {
    type: 'booking.moved',
    actor: input.by,
    subjectId: booking.id,
    payload: { day: booking.firstDay, slot, days: booking.days.length, minutes: input.minutes },
    idempotencyKey: `booking.moved:${booking.id}:${input.cause}`,
    occurredAt: now,
    jobId: booking.jobId,
    partyId: booking.contractorPartyId,
  });
  return { ...stands, slot, minutes: input.minutes, moved: true };
}

/** Two diary places clash when they share a day and one of them is a full day, or they are the same part of the day. */
export function diaryOverlap(
  slot: string,
  days: readonly string[],
  otherSlot: string,
  otherDays: readonly string[],
): boolean {
  const sharesADay = days.some((day) => otherDays.includes(day));
  if (!sharesADay) return false;
  // The evening is its own part of the day: a full day of daytime does not take it.
  if (slot === 'evening' || otherSlot === 'evening') return slot === otherSlot;
  return slot === 'full_day' || otherSlot === 'full_day' || slot === otherSlot;
}

export interface ImportedBooking {
  jobId: string;
  contractorPartyId: string;
  /** Calendar days, 'YYYY-MM-DD', first to last. */
  days: string[];
  slot: SlotType;
  minutes: number;
  by: Actor;
}

export interface ImportedBookingResult {
  bookingId: string | null;
  created: boolean;
  /** Set when the row cannot be booked. A job that already has a place has no reason: nothing changes. */
  reason?: string;
}

/**
 * Put a job that is already in a handyman's diary straight in as confirmed. It does not ask the
 * resolver to vouch for the day: the place was taken in the current app. A job that already has a
 * place is left there. A place that shares a day with another held or confirmed booking of his, and
 * is the same part of the day or either is a full day, is refused. A refusal is returned, not thrown.
 */
export async function recordImportedBooking(
  scope: BusinessScope,
  input: ImportedBooking,
  now: Date = new Date(),
): Promise<ImportedBookingResult> {
  if (!isUuid(input.jobId) || !isUuid(input.contractorPartyId))
    throw new TypeError('a booking is for a job and a handyman: both are uuids');
  if (!(DIARY_SLOTS as readonly string[]).includes(input.slot))
    return { bookingId: null, created: false, reason: 'unknown slot' };
  if (
    input.days.length < 1 ||
    !input.days.every(isDay) ||
    !input.days.every((day, index) => index === 0 || input.days[index - 1]! < day)
  )
    return { bookingId: null, created: false, reason: 'a day is not a date' };
  if (input.slot !== 'full_day' && input.days.length > 1) {
    return {
      bookingId: null,
      created: false,
      reason:
        input.slot === 'am'
          ? 'a morning cannot span days'
          : input.slot === 'pm'
            ? 'an afternoon cannot span days'
            : 'an evening cannot span days',
    };
  }
  if (!Number.isInteger(input.minutes) || input.minutes < 1)
    return { bookingId: null, created: false, reason: 'work takes no time' };

  await lockDiary(scope, input.contractorPartyId);
  const live = await loadJobBooking(scope, input.jobId);
  if (live) return { bookingId: live.id, created: false };

  const others = await scope.tx
    .select({ days: bookings.days, slot: bookings.slot })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, input.contractorPartyId),
        inArray(bookings.status, ['held', 'confirmed']),
      ),
    );
  if (others.some((other) => diaryOverlap(input.slot, input.days, other.slot, other.days)))
    return { bookingId: null, created: false, reason: 'overlaps a booking already in the diary' };

  const bookingId = randomUUID();
  const holdExpiresAt = new Date(now.getTime() + 60_000);
  await scope.tx.insert(bookings).values({
    id: bookingId,
    businessId: scope.businessId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    status: 'confirmed',
    slot: input.slot,
    days: input.days,
    firstDay: input.days[0]!,
    lastDay: input.days.at(-1)!,
    minutes: input.minutes,
    heldBy: input.by,
    heldAt: now,
    holdExpiresAt,
    // The current app books the standard slot times, so that is when an imported visit starts.
    startsAt: bookedStart(input.days[0]!, input.slot),
    confirmedAt: now,
  });
  await appendEvent(scope, {
    type: 'booking.confirmed',
    actor: input.by,
    subjectId: bookingId,
    payload: {
      contractorPartyId: input.contractorPartyId,
      day: input.days[0]!,
      slot: input.slot,
      days: input.days.length,
    },
    idempotencyKey: `cutover:booking:${input.jobId}`,
    occurredAt: now,
    jobId: input.jobId,
    partyId: input.contractorPartyId,
  });
  return { bookingId, created: true };
}

/** The visit cannot be put there as it stands: it takes several days, or more than a half day. */
export class PlacementRefusedError extends Error {
  constructor(readonly reason: 'several_days' | 'needs_full_day') {
    super(reason);
    this.name = 'PlacementRefusedError';
  }
}

export interface Placement {
  jobId: string;
  contractorPartyId: string;
  /** The day the work starts, 'YYYY-MM-DD' in UK time. */
  day: string;
  slot: SlotType;
  /** How long the work takes: used only for a job with no place yet. */
  minutes: number;
  by: Actor;
  /** Send the confirmation of a day booked here. A visit already confirmed is never re-announced. */
  tellCustomer: boolean;
  declinedLineKeys?: readonly string[];
  extraTasks?: readonly ExtraTask[];
}

export interface PlacedBooking {
  bookingId: string;
  /** False when the visit was already exactly there: nothing was written. */
  changed: boolean;
  /** True when this call confirmed the booking. */
  booked: boolean;
}

/**
 * Put a job's visit where it has been agreed outside the app (a reschedule or a booking taken by
 * phone). It deliberately does not ask the resolver: the day may be today past its cut-off, one
 * beside a full-day job, or one his diary shuts. A confirmed visit keeps its booking and its tasks;
 * a day only held for it, or none, becomes a confirmed booking. A visit of several days keeps its
 * days, so only its handyman can change.
 */
export async function placeBooking(
  scope: BusinessScope,
  input: Placement,
  now: Date = new Date(),
): Promise<PlacedBooking> {
  const { jobId, contractorPartyId, day, slot, by } = input;
  if (!isUuid(jobId) || !isUuid(contractorPartyId))
    throw new TypeError('a booking is for a job and a handyman: both are uuids');
  if (!isDay(day)) throw new TypeError(`a day is written YYYY-MM-DD, not ${JSON.stringify(day)}`);
  const found = await loadJobBooking(scope, jobId);
  // Both diaries, always in the same order, as `transferBooking` takes them.
  for (const partyId of [
    ...new Set([found?.contractorPartyId ?? contractorPartyId, contractorPartyId]),
  ].sort())
    await lockDiary(scope, partyId);
  const live = found ? await lockedBooking(scope, found.id) : null;
  const days = live && live.firstDay === day ? live.days : [day];
  if (live && live.firstDay !== day && live.days.length > 1) throw new PlacementRefusedError('several_days');
  const minutes = live?.minutes ?? input.minutes;
  if (slot !== 'full_day' && (days.length > 1 || minutes > SLOT_CAPACITY_MIN.am))
    throw new PlacementRefusedError('needs_full_day');

  if (live?.status !== 'confirmed') {
    if (live) await release(scope, live, 'replaced', by, now);
    const bookingId = randomUUID();
    const holdExpiresAt = new Date(now.getTime() + 60_000);
    await scope.tx.insert(bookings).values({
      id: bookingId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      status: 'held',
      slot,
      days,
      firstDay: days[0]!,
      lastDay: days.at(-1)!,
      minutes,
      heldBy: by,
      heldAt: now,
      holdExpiresAt,
      startsAt: bookedStart(day, slot),
      earlyStartRequest: live?.earlyStartRequest ?? null,
    });
    await appendEvent(scope, {
      type: 'booking.held',
      actor: by,
      subjectId: bookingId,
      payload: {
        contractorPartyId,
        day,
        slot,
        days: days.length,
        holdExpiresAt: holdExpiresAt.toISOString(),
      },
      idempotencyKey: `booking.held:${bookingId}`,
      occurredAt: now,
      jobId,
      partyId: contractorPartyId,
    });
    await confirmBooking(
      scope,
      {
        bookingId,
        by,
        tellCustomer: input.tellCustomer,
        declinedLineKeys: input.declinedLineKeys,
        extraTasks: input.extraTasks,
      },
      now,
    );
    return { bookingId, changed: true, booked: true };
  }

  const handyman = live.contractorPartyId !== contractorPartyId;
  const moved = live.firstDay !== day || live.slot !== slot;
  // The day left to a tenant stays open to them: placing the same team on the same day does not end it.
  const waiting = (openMoveOf(live)?.reason ?? 'tenant_picks') !== 'tenant_picks';
  if (!handyman && !moved && !waiting) return { bookingId: live.id, changed: false, booked: false };
  // A new day the customer was choosing for themselves is overtaken by this one.
  const [choosing] = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.changeOfBookingId, live.id),
        eq(bookings.status, 'held'),
      ),
    );
  if (choosing) await release(scope, choosing, 'replaced', by, now);
  await scope.tx
    .update(bookings)
    .set({
      contractorPartyId,
      slot,
      days,
      firstDay: days[0]!,
      lastDay: days.at(-1)!,
      ...(moved ? { startsAt: bookedStart(day, slot) } : {}),
    })
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, live.id)));
  if (moved)
    await appendEvent(scope, {
      type: 'booking.moved',
      actor: by,
      subjectId: live.id,
      payload: { day, slot, days: days.length, minutes },
      idempotencyKey: `booking.moved:${live.id}:placed:${now.toISOString()}`,
      occurredAt: now,
      jobId,
      partyId: contractorPartyId,
    });
  if (handyman) {
    await appendEvent(scope, {
      type: 'booking.handyman_changed',
      actor: by,
      subjectId: live.id,
      payload: {
        fromContractorPartyId: live.contractorPartyId,
        toContractorPartyId: contractorPartyId,
        day,
        slot,
      },
      idempotencyKey: `booking.handyman_changed:${live.id}:${await recordedTimes(scope, live.id, 'booking.handyman_changed')}`,
      occurredAt: now,
      jobId,
      partyId: contractorPartyId,
    });
    await passTasks(scope, live, contractorPartyId, by, now);
  }
  await closeBookingMove(
    scope,
    {
      booking: { ...live, contractorPartyId },
      outcome: moved ? 'day_changed' : 'handyman_changed',
      by,
    },
    now,
  );
  return { bookingId: live.id, changed: true, booked: false };
}

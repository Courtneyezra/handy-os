/**
 * Where extra work found on site goes. The work already agreed keeps its day: the extra stays with
 * the visit under way when that visit can hold it, and otherwise only the extra gets a later day with
 * the same handyman. A later visit is kept on the accepted extra work itself, because a job has one
 * booking, and the resolver counts it in his diary beside the bookings.
 */
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { BookingNotConfirmedError, loadJobBooking, rewalkBooking, stretchedSlot } from './bookings';
import { workingDaysFrom } from './capacity';
import { capacityOverDays } from './resolver';
import { SLOT_CAPACITY_MIN, type SlotType } from './slot-times';
import { addDays, ukDay } from './uk-time';

const { extraWork } = schema;

/** How far past the job's last visit a later day for extra work is looked for. */
const SEARCH_DAYS = 28;

export interface ExtraVisit {
  extraWorkId: string;
  days: string[];
  slot: SlotType;
  minutes: number;
}

/** The later visits a job's accepted extra work was given, earliest first. */
export async function extraVisitsOfJob(scope: BusinessScope, jobId: string): Promise<ExtraVisit[]> {
  const rows = await scope.tx
    .select({
      extraWorkId: extraWork.id,
      days: extraWork.visitDays,
      slot: extraWork.visitSlot,
      minutes: extraWork.visitMinutes,
    })
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        isNotNull(extraWork.visitDays),
      ),
    );
  return rows
    .map((row) => ({ ...row, days: row.days!, slot: row.slot!, minutes: row.minutes! }))
    .sort((a, b) => a.days[0]!.localeCompare(b.days[0]!));
}

export type ExtraWorkPlace =
  /** It stays with a visit the job already has, which is this long and takes this part of its day. */
  | {
      kind: 'current';
      visit: { bookingId: string } | { extraWorkId: string };
      day: string;
      days: string[];
      slot: SlotType;
      minutes: number;
    }
  /** Only the extra work gets these days. */
  | { kind: 'later'; day: string; days: string[]; slot: SlotType; minutes: number };

/**
 * Where `minutes` more work on a booked job would go, or null when no day ahead can take it. Nothing
 * is written: asked before the customer answers and again, with his diary locked, as they accept.
 * `minutes` of nothing or less only shortens the visit it belongs to.
 */
export async function placeExtraWork(
  scope: BusinessScope,
  input: { jobId: string; minutes: number },
  now: Date = new Date(),
): Promise<ExtraWorkPlace | null> {
  const booking = await loadJobBooking(scope, input.jobId);
  if (!booking || booking.status !== 'confirmed') throw new BookingNotConfirmedError(input.jobId);
  const contractorPartyId = booking.contractorPartyId;
  const main = {
    visit: { bookingId: booking.id },
    days: booking.days,
    slot: booking.slot,
    minutes: booking.minutes,
    startsAt: booking.startsAt,
  };
  const visits = [
    main,
    ...(await extraVisitsOfJob(scope, input.jobId)).map(({ extraWorkId, ...rest }) => ({
      visit: { extraWorkId },
      startsAt: null,
      ...rest,
    })),
  ];
  const today = ukDay(now);
  const ahead = visits
    .filter((visit) => visit.days.at(-1)! >= today)
    .sort((a, b) => a.days[0]!.localeCompare(b.days[0]!));
  const current = ahead.find((visit) => visit.days.includes(today)) ?? ahead[0];
  const stays = (visit: (typeof visits)[number], slot: SlotType, minutes: number): ExtraWorkPlace => ({
    kind: 'current',
    visit: visit.visit,
    day: visit.days[0]!,
    days: visit.days,
    slot,
    minutes,
  });
  if (input.minutes <= 0) {
    const visit = current ?? main;
    return stays(visit, visit.slot, Math.max(1, visit.minutes + input.minutes));
  }
  if (current) {
    const minutes = current.minutes + input.minutes;
    const slot = await stretchedSlot(
      scope,
      {
        contractorPartyId,
        ...current.visit,
        days: current.days,
        slot: current.slot,
        minutes: current.minutes,
        startsAt: current.startsAt,
      },
      minutes,
      now,
    );
    if (slot) return stays(current, slot, minutes);
  }
  const last = [today, ...visits.map((visit) => visit.days.at(-1)!)].sort().at(-1)!;
  const capacities = await capacityOverDays(
    scope,
    { contractorPartyId, from: addDays(last, 1), days: SEARCH_DAYS },
    now,
  );
  const later = (days: string[], slot: SlotType): ExtraWorkPlace => ({
    kind: 'later',
    day: days[0]!,
    days,
    slot,
    minutes: input.minutes,
  });
  if (input.minutes <= SLOT_CAPACITY_MIN.am) {
    const halves = booking.slot === 'pm' ? (['pm', 'am'] as const) : (['am', 'pm'] as const);
    for (const capacity of capacities)
      for (const half of halves)
        if (capacity.freeMinutes[half] >= input.minutes) return later([capacity.day], half);
    return null;
  }
  for (let i = 0; i < capacities.length; i++) {
    const days = workingDaysFrom(capacities.slice(i), input.minutes);
    if (days) return later(days, 'full_day');
  }
  return null;
}

/** Make a visit the job already has as long as `placeExtraWork` said. */
export async function growVisit(
  scope: BusinessScope,
  input: {
    jobId: string;
    place: Extract<ExtraWorkPlace, { kind: 'current' }>;
    by: Actor;
    /** The accepted extra work's id. */
    cause: string;
  },
  now: Date = new Date(),
): Promise<void> {
  const { place } = input;
  if ('bookingId' in place.visit) {
    await rewalkBooking(
      scope,
      {
        bookingId: place.visit.bookingId,
        minutes: place.minutes,
        slot: place.slot,
        by: input.by,
        cause: input.cause,
      },
      now,
    );
    return;
  }
  const { extraWorkId } = place.visit;
  await scope.tx
    .update(extraWork)
    .set({ visitSlot: place.slot, visitMinutes: place.minutes })
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, extraWorkId)));
  await appendEvent(scope, {
    type: 'extra.visit_resized',
    actor: input.by,
    subjectId: extraWorkId,
    payload: { jobId: input.jobId, slot: place.slot, minutes: place.minutes },
    idempotencyKey: `extra.visit_resized:${extraWorkId}:${input.cause}`,
    occurredAt: now,
    jobId: input.jobId,
  });
}

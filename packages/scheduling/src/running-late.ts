/**
 * What a handyman running late does to the rest of his day. The visit he is on is never moved. The
 * rest of the day is walked twice, with the lateness and without it, each visit starting when he can
 * get to it, the work before it done, and no earlier than it was booked. A later visit is delayed by
 * the difference, so a gap before it absorbs lateness. A delayed visit fits when its work still ends
 * inside his working hours; one that does not takes no time from the ones after it.
 *
 * He gets from one visit to the next only after the drive, in both walks and across the two halves of
 * the day too. The drive is the approved plan's 15 minutes of the 45 the diary keeps between jobs: the
 * other 30 are spare, there to take up lateness, so `scheduling.between_jobs_minutes` is not read here.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { capacityOverDays, heldExtraVisits, vouchedWeek } from './resolver';
import { dayShare, minuteOfDay, SLOT_TIMES, slotOpens, type SlotType } from './slot-times';
import { ukDay, ukParts, weekdayOf } from './uk-time';

const { bookings, events, jobs } = schema;

export interface LateVisit {
  jobId: string;
  /** The job's booking, which a later visit for extra work belongs to as well. */
  bookingId: string;
  /** The day is one the booking holds, not a later visit for extra work. */
  booked: boolean;
  /** How far the arrival window the customer was sold moves: the delay that reaches this visit. */
  shiftMinutes: number;
  fits: boolean;
  /** He has already tapped that he arrived there today. */
  arrived: boolean;
}

interface Today {
  jobId: string;
  bookingId: string;
  booked: boolean;
  slot: SlotType;
  start: number;
  minutes: number;
}

const DRIVE_MINUTES = 15;

const ENDED: ReadonlySet<string> = new Set(['verifying', 'done', 'closed', 'cancelled']);

/**
 * Today's visits from the one he is reporting on, in the order he reaches them. Empty when that job
 * has no visit of his today.
 */
export async function lateDay(
  scope: BusinessScope,
  input: { contractorPartyId: string; jobId: string; lateMinutes: number },
  now: Date = new Date(),
): Promise<LateVisit[]> {
  const { contractorPartyId, lateMinutes } = input;
  const day = ukDay(now);
  // Today's visits are already sold, so his hours stand though his usual week has since lapsed.
  const [capacity] = await capacityOverDays(
    scope,
    { contractorPartyId, from: day, days: 1, soldDays: [day] },
    now,
  );
  const window =
    capacity?.window ?? (await vouchedWeek(scope, contractorPartyId)).publishableDays.get(weekdayOf(day));
  const closes = minuteOfDay(window?.endTime || SLOT_TIMES.full_day.end);

  const rows = await scope.tx
    .select({ booking: bookings, stage: jobs.stage, closedAt: jobs.closedAt })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, contractorPartyId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
        eq(bookings.offerHold, false),
        lte(bookings.firstDay, day),
        gte(bookings.lastDay, day),
      ),
    );
  const today: Today[] = rows
    .filter(
      ({ booking, stage, closedAt }) =>
        booking.days.includes(day) && booking.moveKind !== 'handyman' && !closedAt && !ENDED.has(stage),
    )
    .map(({ booking }) => ({
      jobId: booking.jobId,
      bookingId: booking.id,
      booked: true,
      slot: booking.slot,
      start:
        booking.startsAt && ukDay(booking.startsAt) === day
          ? ukParts(booking.startsAt).hour * 60 + ukParts(booking.startsAt).minute
          : slotOpens(booking.slot, window),
      minutes: dayShare(booking, day),
    }));
  for (const visit of await heldExtraVisits(scope, contractorPartyId))
    if (visit.days.includes(day))
      today.push({
        jobId: visit.jobId,
        bookingId: visit.bookingId,
        booked: false,
        slot: visit.slot,
        start: slotOpens(visit.slot, window),
        minutes: dayShare(visit, day),
      });

  const current = today.find((visit) => visit.jobId === input.jobId);
  if (!current) return [];
  const later = today
    .filter((visit) => visit !== current && visit.start >= current.start)
    .sort((a, b) => a.start - b.start || a.jobId.localeCompare(b.jobId));
  const arrived = await arrivedOn(
    scope,
    [current, ...later].map((visit) => visit.jobId),
    day,
  );
  const visit = ({ jobId, bookingId, booked }: Today, shiftMinutes: number, fits: boolean): LateVisit => ({
    jobId,
    bookingId,
    booked,
    shiftMinutes,
    fits,
    arrived: arrived.has(jobId),
  });
  /** When he can next start, the drive made: as booked, and as the day now runs. */
  let onTime = current.start + current.minutes + DRIVE_MINUTES;
  let free = onTime + lateMinutes;
  return [
    visit(current, lateMinutes, true),
    ...later.map((next) => {
      const due = Math.max(next.start, onTime);
      const begins = Math.max(next.start, free);
      const delay = Math.max(0, begins - due);
      const fits = delay === 0 || begins + next.minutes <= closes;
      onTime = due + next.minutes + DRIVE_MINUTES;
      if (fits) free = begins + next.minutes + DRIVE_MINUTES;
      return visit(next, delay, fits);
    }),
  ];
}

async function arrivedOn(scope: BusinessScope, jobIds: string[], day: string): Promise<Set<string>> {
  const taps = await scope.tx
    .select({ jobId: events.subjectId, payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.progress_reported'),
        inArray(events.subjectId, jobIds),
      ),
    );
  return new Set(
    taps
      .filter((tap) => (tap.payload as { step: string }).step === 'arrived' && ukDay(tap.at) === day)
      .map((tap) => tap.jobId),
  );
}

export interface LateReport {
  jobId: string;
  minutes: number;
  round: number;
}

/** The last time he said he was running late on `day`, or null. */
export async function lastLateReport(
  scope: BusinessScope,
  contractorPartyId: string,
  day: string,
): Promise<LateReport | null> {
  const rows = await scope.tx
    .select({ jobId: events.subjectId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.running_late'),
        eq(events.partyId, contractorPartyId),
      ),
    );
  let last: LateReport | null = null;
  for (const row of rows) {
    const report = row.payload as { day: string; minutes: number; round: number };
    if (report.day === day && report.round > (last?.round ?? 0))
      last = { jobId: row.jobId, minutes: report.minutes, round: report.round };
  }
  return last;
}

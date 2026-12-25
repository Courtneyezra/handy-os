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
import { partyActor, type HomeVisitSlot } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { capacityOverDays, heldExtraVisits, heldHomeVisits, vouchedWeek } from './resolver';
import { dayShare, minuteOfDay, SLOT_TIMES, slotOpens, type SlotType } from './slot-times';
import { ukDay, ukParts, weekdayOf } from './uk-time';

const { bookings, events, homeVisits, jobs } = schema;

interface Reached {
  /** How far the arrival window moves: the delay that reaches this visit. */
  shiftMinutes: number;
  fits: boolean;
  /** He has already tapped that he arrived at the job today, or started the home visit. */
  arrived: boolean;
}

interface JobStop {
  jobId: string;
  /** The job's booking, which a later visit for extra work belongs to as well. */
  bookingId: string;
  /** The day is one the booking holds, not a later visit for extra work. */
  booked: boolean;
  visitId?: undefined;
}

/** A landlord's home visit, which is not a job and has no booking. */
interface HomeStop {
  visitId: string;
  slot: HomeVisitSlot;
  jobId?: undefined;
}

export type LateVisit = Reached & (JobStop | HomeStop);

/** What he reports from: a job, or a home visit. */
export type LateFrom = { jobId: string; visitId?: undefined } | { visitId: string; jobId?: undefined };

type Today = { id: string; start: number; minutes: number } & ((JobStop & { slot: SlotType }) | HomeStop);

const DRIVE_MINUTES = 15;

const ENDED: ReadonlySet<string> = new Set(['verifying', 'done', 'closed', 'cancelled']);

/**
 * Today's visits from the one he is reporting on, in the order he reaches them. Empty when that job
 * or home visit is not in his diary today.
 */
export async function lateDay(
  scope: BusinessScope,
  input: { contractorPartyId: string; lateMinutes: number } & LateFrom,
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
  // An evening visit runs to the evening's own close, not the daytime one.
  const closeOf = (slot: string) => (slot === 'evening' ? minuteOfDay(SLOT_TIMES.evening.end) : closes);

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
      id: booking.jobId,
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
        id: visit.jobId,
        jobId: visit.jobId,
        bookingId: visit.bookingId,
        booked: false,
        slot: visit.slot,
        start: slotOpens(visit.slot, window),
        minutes: dayShare(visit, day),
      });

  const homes = (await heldHomeVisits(scope, contractorPartyId)).filter((visit) => visit.day === day);
  for (const visit of homes)
    today.push({
      id: visit.visitId,
      visitId: visit.visitId,
      slot: visit.slot,
      start: slotOpens(visit.slot, window),
      minutes: visit.minutes,
    });

  const from = input.visitId ?? input.jobId;
  const current = today.find((visit) => visit.id === from);
  if (!current) return [];
  const later = today
    .filter((visit) => visit !== current && visit.start >= current.start)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const reached = [current, ...later];
  const arrived = new Set([
    ...(await arrivedOn(
      scope,
      contractorPartyId,
      reached.flatMap((visit) => (visit.jobId ? [visit.jobId] : [])),
      day,
    )),
    ...(await startedVisits(
      scope,
      reached.flatMap((visit) => (visit.visitId ? [visit.visitId] : [])),
    )),
  ]);
  const visit = (stop: Today, shiftMinutes: number, fits: boolean): LateVisit => ({
    ...(stop.visitId !== undefined
      ? { visitId: stop.visitId, slot: stop.slot }
      : { jobId: stop.jobId, bookingId: stop.bookingId, booked: stop.booked }),
    shiftMinutes,
    fits,
    arrived: arrived.has(stop.id),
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
      const fits = delay === 0 || begins + next.minutes <= closeOf(next.slot);
      onTime = due + next.minutes + DRIVE_MINUTES;
      if (fits) free = begins + next.minutes + DRIVE_MINUTES;
      return visit(next, delay, fits);
    }),
  ];
}

async function startedVisits(scope: BusinessScope, visitIds: string[]): Promise<string[]> {
  if (!visitIds.length) return [];
  const rows = await scope.tx
    .select({ id: homeVisits.id, startedAt: homeVisits.startedAt })
    .from(homeVisits)
    .where(and(eq(homeVisits.businessId, scope.businessId), inArray(homeVisits.id, visitIds)));
  return rows.flatMap((row) => (row.startedAt ? [row.id] : []));
}

/** The jobs he has arrived at today: another handyman's arrival on a job given back is not his. */
async function arrivedOn(
  scope: BusinessScope,
  contractorPartyId: string,
  jobIds: string[],
  day: string,
): Promise<Set<string>> {
  if (!jobIds.length) return new Set();
  const taps = await scope.tx
    .select({ jobId: events.subjectId, payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.progress_reported'),
        eq(events.actor, partyActor(contractorPartyId)),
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
  /** The job or the home visit he reported from. */
  fromId: string;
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
    .select({ fromId: events.subjectId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['job.running_late', 'home_visit.running_late']),
        eq(events.partyId, contractorPartyId),
      ),
    );
  let last: LateReport | null = null;
  for (const row of rows) {
    const report = row.payload as { day: string; minutes: number; round: number };
    if (report.day === day && report.round > (last?.round ?? 0))
      last = { fromId: row.fromId, minutes: report.minutes, round: report.round };
  }
  return last;
}

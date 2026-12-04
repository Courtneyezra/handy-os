/**
 * A flexible booking's days (the customer's "Let us pick"): which days one can be held on while she
 * pays and until a handyman picks, and which days a handyman may pick. Both are `suggestSlots` read
 * over each handyman's diary, so a day near his other work comes first. `./picks` holds, books and
 * records; this only reads.
 */
import { FLEXIBLE_DAY_NOTICE_HOURS, FLEXIBLE_PICK_DAYS, type DiarySlot } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { customerWindow } from '@handy-os/domain';
import { addDays, bookedStart, capacityOverDays, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { readDayPlanSettings } from './settings';
import { suggestSlots, type SuggestedSlot } from './suggest-slots';

const { jobs, properties } = schema;

/** The last day a job booked flexibly now is to be done by: never past the days the customer asked for. */
export async function flexibleThrough(scope: BusinessScope, jobId: string, now: Date): Promise<string> {
  const [job] = await scope.tx
    .select({ timeframe: jobs.customerTimeframe })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const latest = addDays(ukDay(now), FLEXIBLE_PICK_DAYS);
  const window = customerWindow(job?.timeframe ?? null, ukDay(now));
  return window.whole || window.through > latest ? latest : window.through;
}

/** The days from one to another, both included. */
export function daysFrom(first: string, last: string): string[] {
  const days: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
  return days;
}

export interface FlexibleDay extends Pick<SuggestedSlot, 'slot' | 'jobsThatDay'> {
  partyId: string;
  day: string;
  /** He had the day closed: taking it opens it. */
  closed: boolean;
}

export interface FlexibleSearch {
  jobId: string;
  partyIds: readonly string[];
  minutes: number;
  from: string;
  through: string;
  /** The days she crossed out. */
  excluded: readonly string[];
  /** The job's own place in the diary, read past. */
  ignoreBookingId?: string;
  /** Offer the days he has closed too: a handyman choosing may open one, a held place may not. */
  openClosed?: boolean;
}

/**
 * The days these handymen could do the job on, best first: the least added driving, an empty day
 * counting as driving more, then the day with most of his work on it, then the sooner. Every one
 * starts late enough to tell her in time. A job longer than one working day has none.
 */
export async function flexibleDays(
  scope: BusinessScope,
  search: FlexibleSearch,
  now: Date,
): Promise<FlexibleDay[]> {
  const { from, through, minutes } = search;
  const excluded = new Set(search.excluded);
  const span = daysFrom(from, through).length;
  if (!span) return [];
  const [place] = await scope.tx
    .select({
      postcode: properties.postcode,
      latitude: properties.latitude,
      longitude: properties.longitude,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, search.jobId)));
  const earliest = now.getTime() + FLEXIBLE_DAY_NOTICE_HOURS * 3_600_000;
  const { newDayCostMinutes } = await readDayPlanSettings(scope);
  const found: Array<FlexibleDay & { cost: number }> = [];
  for (const partyId of search.partyIds) {
    const diary = {
      contractorPartyId: partyId,
      from,
      days: span,
      ...(search.ignoreBookingId ? { ignoreBookingId: search.ignoreBookingId } : {}),
    };
    const closed = new Set(
      search.openClosed
        ? (await capacityOverDays(scope, diary, now)).filter((day) => !day.window).map((day) => day.day)
        : [],
    );
    const { days } = await suggestSlots(
      scope,
      {
        handymanPartyId: partyId,
        place: place ?? {},
        tier: 'relax',
        windowDays: span,
        startOffsetDays: daysFrom(ukDay(now), from).length - 1,
        jobMinutes: minutes,
        limit: span,
        excludeJobId: search.jobId,
        ...(search.ignoreBookingId ? { ignoreBookingId: search.ignoreBookingId } : {}),
        ...(closed.size ? { openingDays: [...closed] } : {}),
      },
      now,
    );
    for (const day of days) {
      if (excluded.has(day.date) || bookedStart(day.date, day.slot).getTime() < earliest) continue;
      found.push({
        partyId,
        day: day.date,
        slot: day.slot as DiarySlot,
        jobsThatDay: day.jobsThatDay,
        closed: closed.has(day.date),
        cost: day.addedDriveMinutes + (day.jobsThatDay ? 0 : newDayCostMinutes),
      });
    }
  }
  return found
    .sort(
      (a, b) =>
        a.cost - b.cost ||
        b.jobsThatDay - a.jobsThatDay ||
        a.day.localeCompare(b.day) ||
        a.partyId.localeCompare(b.partyId),
    )
    .map(({ cost: _cost, ...day }) => day);
}

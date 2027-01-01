/**
 * The suggested day. `matchJob` still ranks nearest-first. This wraps it: the offer goes to the
 * handyman the job brings closest to his aim, weighed with his rating and how long since he was last
 * given a job (`rankForOffer`), and the dates a customer is shown put a day he is already nearby first.
 *
 * Diary reads go through the one resolver. It takes booked and held work off a day; work that is
 * only packed onto a day it does not know about, so the packer does. Travel is not capacity. A job longer than one working
 * day is left off this single-day plan; booking it across days comes later.
 */
import { liveAgreedPay } from '@handy-os/money';
import type { CustomerTimeframe, DiarySlot, SuggestedDate, SuggestedDayView } from '@handy-os/contracts';
import { ARRIVAL_WINDOW_HOURS, JOB_STAGES } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  estimatedPayPence,
  FULL_DAY_WORK_MINUTES,
  HOME_VISIT_PAY_PENCE,
  insertionScore,
  insertOrdered,
  orderSuggestedDays,
  planDay,
  postcodeDistrict,
  rankByAim,
  rankForOffer,
  rankingWeights,
  routeFit,
  bandRankOf,
  bestPlace,
  placeOrder,
  type AllocationStrategy,
  type PackerPlace,
  type RouteBandRank,
  type DayPlan,
  type DayShape,
  type DayStop,
  type DriveTable,
  type TimelineStop,
} from '@handy-os/domain';
import {
  bookingFits,
  capacityOverDays,
  dayFits,
  daysNeeded,
  MULTI_DAY_SLACK_DAYS,
  SLOT_CAPACITY_MIN,
  workingDaysFrom,
  dayHalves,
  HALF_DAYS,
  halfCapacity,
  SAME_DAY_AM_CUTOFF_HOUR,
  SAME_DAY_PM_CUTOFF_HOUR,
  ukDay,
  ukParts,
  type DayCapacity,
  type HalfDay,
  heldExtraVisits,
  heldHomeVisits,
  type ExtraVisit,
} from '@handy-os/scheduling';
import { loadFlexConfig } from '@handy-os/quoting';
import { packedOrder, packerSettings } from './allocation';
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  MATCH_HORIZON_DAYS,
  compareTimeframeDays,
  insideRadiusFirst,
  jobNeeds,
  matchJob,
  type MatchCandidate,
  type MatchQuery,
} from './matcher';
import { readDayPlanSettings, readMatchingSettings, type RoutingSettings } from './settings';
import { handymanBase } from './handyman-base';
import { trafficCheckedDrive, trafficBudgetOf, configuredTrafficCheck, type TrafficCheck } from './traffic';
import { driveMinutes, routingDeadline, type TravelPlace, type TravelTimeProvider } from './travel';

const { assignments, bookings, homeVisits, jobs, objectives, offers, payouts, properties } = schema;

const OPEN_STAGES = JOB_STAGES.filter(
  (stage) => stage !== 'done' && stage !== 'closed' && stage !== 'cancelled',
);

export interface DayOptions {
  provider?: TravelTimeProvider;
  /** Write a drive the matcher has just measured. A read leaves this off. */
  persist?: boolean;
  /** One wait for the routing table across the whole match; past it, every drive is estimated. */
  deadline?: AbortSignal;
  /** Google's traffic check of a booked day; absent means the host's own (`GOOGLE_MAPS_API_KEY`), null none. */
  traffic?: TrafficCheck | null;
}

interface JobFacts {
  customerTimeframe: CustomerTimeframe | null;
  jobId: string;
  title: string;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  town: string | null;
  durationMinutes: number;
}

interface OpenJob extends JobFacts {
  payPence: number;
  state: 'offer' | 'accepted';
  offerId: string | null;
  expiresAt: Date | null;
  /** The days a held or confirmed booking puts it on. The resolver has already taken its minutes. */
  bookedDays: string[];
  /** The part of each booked day it holds: a half, or the whole `day`. Null when it is not booked. */
  bookedHalf: 'am' | 'pm' | 'evening' | 'day' | null;
  /** Held while the customer pays, confirmed once paid; null when it is not booked. */
  bookingStatus?: 'held' | 'confirmed' | null;
  bookedStartMinute?: number;
  bookedStartDay?: string;
  /** The arrival window the customer paid for, on the day of its start; minutes from midnight. */
  told?: { from: number; to: number };
  /** The later visits its accepted extra work was given: their time is not spread over the booked days. */
  extraVisits?: Pick<ExtraVisit, 'days' | 'slot' | 'minutes'>[];
  /** A home visit, which is not a job: `jobId` holds this id too, to place and drive to it. */
  visitId?: string;
}

interface PackedDay {
  day: string;
  plan: DayPlan;
  jobs: OpenJob[];
  /** Minutes of unbooked work packed onto the day: what the resolver does not know about. */
  used: number;
}

const townOf = (address: unknown): string | null => {
  if (typeof address !== 'object' || address === null || !('town' in address)) return null;
  const town = (address as { town?: unknown }).town;
  return typeof town === 'string' && town.trim() !== '' ? town.trim() : null;
};

/** Town and postcode district. Never the door. */
const areaOf = (town: string | null, postcode: string | null): string | null => {
  const district = postcode ? (postcodeDistrict(postcode) ?? postcode.trim().split(/\s+/)[0] ?? null) : null;
  const area = [town, district].filter((part): part is string => Boolean(part)).join(' ');
  return area || null;
};

const toStop = (job: OpenJob): DayStop => ({
  id: job.jobId,
  district: job.postcode ? postcodeDistrict(job.postcode) : null,
  durationMinutes: job.durationMinutes,
  payPence: job.payPence,
  kept: job.state === 'accepted' || job.bookedDays.length > 0,
  half: job.bookedHalf === 'evening' ? null : job.bookedHalf,
  bookedStartMinute: job.bookedStartMinute,
});

/** A booked job as the day timeline walks it: a confirmed booking is paid and never moves. */
const toTimelineStop = (job: OpenJob, day?: string): TimelineStop => ({
  id: job.jobId,
  kind: 'job',
  durationMinutes: job.durationMinutes,
  payPence: job.payPence,
  half: job.bookedHalf === 'evening' ? null : job.bookedHalf,
  bookedStartMinute: job.bookedStartMinute,
  paid: job.bookingStatus === 'confirmed',
  told: day === undefined || job.bookedStartDay === day ? (job.told ?? null) : null,
});

const placesOf = (work: readonly OpenJob[]): TravelPlace[] =>
  work.map((job) => ({
    id: job.jobId,
    postcode: job.postcode,
    latitude: job.latitude,
    longitude: job.longitude,
  }));

/** The UK wall clock as UTC. 09:00 on 12 Oct 2026 (BST) is 08:00Z; after the clocks change it is 09:00Z. */
export function ukWallToUtc(day: string, minuteOfDay: number): Date {
  const [year, month, date] = day.split('-').map(Number);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  if (!year || !month || !date) return new Date(NaN);
  let guess = Date.UTC(year, month - 1, date, hour, minute);
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = ukParts(new Date(guess));
    const wanted = Date.UTC(year, month - 1, date, hour, minute);
    const got = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    if (wanted === got) return new Date(guess);
    guess += wanted - got;
  }
  return new Date(guess);
}

export const minuteOf = (time: string): number => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
};

/**
 * The day as the resolver reads it: his hours as a morning and an afternoon (`dayHalves`), and
 * whether each is free.
 * Keep the halves untrimmed for booked work; only unbooked work starts no earlier than now today.
 */
export function shapeOf(day: DayCapacity, now: Date): DayShape {
  const clock = ukParts(now);
  const earliest = day.day === ukDay(now) ? clock.hour * 60 + clock.minute : 0;
  const halves = dayHalves(day.window);
  return {
    ...halves,
    earliestMinute: earliest,
    free: { am: day.freeMinutes.am > 0, pm: day.freeMinutes.pm > 0 },
  };
}

const canTake = (day: DayCapacity, duration: number, used: number): boolean => {
  if (duration <= 0 || duration > FULL_DAY_WORK_MINUTES) return false;
  if (!day.offered || !dayFits(day, duration)) return false;
  return used + duration <= day.freeMinutes.am + day.freeMinutes.pm;
};

/**
 * A booked job sits on its booked days, its time and pay spread across them. Then the rest, greedy:
 * closest to the aim, grouped days first, then the sooner day. A job that fits nowhere is left out.
 */
function pack(
  work: readonly OpenJob[],
  diary: readonly DayCapacity[],
  drive: DriveTable,
  settings: RoutingSettings,
  now: Date,
): PackedDay[] {
  const placed = new Map<string, { jobs: OpenJob[]; plan: DayPlan }>();
  const used = new Map<string, number>();
  const shapes = new Map(diary.map((day) => [day.day, shapeOf(day, now)]));
  const put = (day: string, job: OpenJob) => {
    const shape = shapes.get(day);
    if (!shape) return;
    const jobs = [...(placed.get(day)?.jobs ?? []), job];
    placed.set(day, { jobs, plan: planDay(jobs.map(toStop), drive, settings, shape) });
  };
  for (const job of work) {
    const extras = job.extraVisits ?? [];
    const extraMinutes = extras.reduce((sum, visit) => sum + visit.minutes, 0);
    const booked = Math.max(0, job.durationMinutes - extraMinutes);
    const payFor = (minutes: number) =>
      extras.length ? Math.round((job.payPence * minutes) / (booked + extraMinutes)) : job.payPence;
    const spread = (days: readonly string[], minutes: number, rest: Partial<OpenJob>) => {
      for (const day of days)
        put(day, {
          ...job,
          ...rest,
          bookedStartMinute: job.bookedStartDay === day ? job.bookedStartMinute : undefined,
          durationMinutes: Math.min(FULL_DAY_WORK_MINUTES, Math.ceil(minutes / days.length)),
          payPence: Math.round(payFor(minutes) / days.length),
        });
    };
    // The route is the daytime's: an evening visit takes no part of it.
    if (job.bookedHalf !== 'evening') spread(job.bookedDays, booked, {});
    for (const visit of extras.filter((visit) => visit.slot !== 'evening'))
      spread(visit.days, visit.minutes, { bookedHalf: visit.slot === 'full_day' ? 'day' : visit.slot });
  }
  const ordered = work
    .filter((job) => !job.bookedDays.length)
    .sort((a, b) => b.payPence - a.payPence || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));
  for (const job of ordered) {
    const scored: Array<{ day: string; grouped: boolean; aimGapPence: number; plan: DayPlan }> = [];
    for (const day of diary) {
      if (!canTake(day, job.durationMinutes, used.get(day.day) ?? 0)) continue;
      const existing = (placed.get(day.day)?.jobs ?? []).map(toStop);
      const score = insertionScore(existing, toStop(job), drive, settings, shapeOf(day, now));
      if (!score.fits) continue;
      scored.push({ day: day.day, grouped: score.grouped, aimGapPence: score.aimGapPence, plan: score.plan });
    }
    const [best] = orderSuggestedDays(scored, settings).sort((a, b) =>
      compareTimeframeDays(job.customerTimeframe, a.day, b.day),
    );
    if (!best) continue;
    const previous = placed.get(best.day)?.jobs ?? [];
    placed.set(best.day, { jobs: [...previous, job], plan: best.plan });
    used.set(best.day, (used.get(best.day) ?? 0) + job.durationMinutes);
  }
  return [...placed.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, value]) => ({ day, plan: value.plan, jobs: value.jobs, used: used.get(day) ?? 0 }));
}

async function durations(scope: BusinessScope, jobIds: readonly string[]): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (!jobIds.length) return totals;
  for (const jobId of jobIds) totals.set(jobId, (await jobNeeds(scope, jobId)).minutes);
  return totals;
}

async function paysFor(
  scope: BusinessScope,
  jobId: string,
  partyIds: readonly string[],
  minutes: number,
  aimPence: number,
): Promise<Map<string, number>> {
  const estimate = estimatedPayPence(minutes, aimPence);
  const pays = new Map(partyIds.map((partyId) => [partyId, estimate]));
  if (!partyIds.length) return pays;
  const rows = await scope.tx
    .select({ contractorPartyId: payouts.contractorPartyId, netPence: payouts.netPence })
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.jobId, jobId),
        inArray(payouts.contractorPartyId, [...partyIds]),
      ),
    );
  for (const row of rows) pays.set(row.contractorPartyId, row.netPence);
  return pays;
}

async function loadJobFacts(scope: BusinessScope, jobId: string): Promise<JobFacts | null> {
  const [row] = await scope.tx
    .select({
      jobId: jobs.id,
      customerTimeframe: jobs.customerTimeframe,
      title: objectives.title,
      postcode: properties.postcode,
      latitude: properties.latitude,
      longitude: properties.longitude,
      address: properties.address,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!row) return null;
  const minutes = await durations(scope, [jobId]);
  return {
    jobId: row.jobId,
    customerTimeframe: row.customerTimeframe,
    title: row.title,
    postcode: row.postcode,
    latitude: row.latitude,
    longitude: row.longitude,
    town: townOf(row.address),
    durationMinutes: minutes.get(jobId) ?? 0,
  };
}

/** His open offers and live lead jobs. An assignment wins when both exist. `except` is the job being ranked. */
async function loadOpenWork(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  aimPence: number,
  except?: string,
  /** Read the arrival windows customers paid for: only the placer's timeline uses them. */
  withTold = false,
): Promise<OpenJob[]> {
  const offered = await scope.tx
    .select({
      jobId: jobs.id,
      customerTimeframe: jobs.customerTimeframe,
      title: objectives.title,
      postcode: properties.postcode,
      latitude: properties.latitude,
      longitude: properties.longitude,
      address: properties.address,
      offerId: offers.id,
      expiresAt: offers.expiresAt,
    })
    .from(offers)
    .innerJoin(jobs, and(eq(jobs.businessId, offers.businessId), eq(jobs.id, offers.jobId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.contractorPartyId, partyId),
        isNull(offers.response),
        // An offer that asks him to pick his days has no day yet: it is not on his day.
        eq(offers.awaitingDays, false),
        gt(offers.expiresAt, now),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
      ),
    );
  const held = await scope.tx
    .select({
      jobId: jobs.id,
      customerTimeframe: jobs.customerTimeframe,
      title: objectives.title,
      postcode: properties.postcode,
      latitude: properties.latitude,
      longitude: properties.longitude,
      address: properties.address,
    })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
      ),
    );

  const byJob = new Map<string, OpenJob>();
  const remember = (
    row: {
      jobId: string;
      customerTimeframe: CustomerTimeframe | null;
      title: string;
      postcode: string | null;
      latitude: number | null;
      longitude: number | null;
      address: unknown;
    },
    state: OpenJob['state'],
    offerId: string | null,
    expiresAt: Date | null,
  ) => {
    if (row.jobId === except) return;
    byJob.set(row.jobId, {
      jobId: row.jobId,
      customerTimeframe: row.customerTimeframe,
      title: row.title,
      postcode: row.postcode,
      latitude: row.latitude,
      longitude: row.longitude,
      town: townOf(row.address),
      durationMinutes: 0,
      payPence: 0,
      state,
      offerId,
      expiresAt,
      bookedDays: [],
      bookedHalf: null,
    });
  };
  for (const row of offered) remember(row, 'offer', row.offerId, row.expiresAt);
  for (const row of held) remember(row, 'accepted', null, null);

  const ids = [...byJob.keys()];
  const minutes = await durations(scope, ids);
  const recorded = new Map<string, number>();
  const agreedOf = await liveAgreedPay(scope, ids, partyId);
  if (ids.length) {
    const rows = await scope.tx
      .select({ jobId: payouts.jobId, netPence: payouts.netPence })
      .from(payouts)
      .where(
        and(
          eq(payouts.businessId, scope.businessId),
          eq(payouts.contractorPartyId, partyId),
          inArray(payouts.jobId, ids),
        ),
      );
    for (const row of rows) recorded.set(row.jobId!, row.netPence);
    const booked = await scope.tx
      .select({
        jobId: bookings.jobId,
        days: bookings.days,
        slot: bookings.slot,
        status: bookings.status,
        startsAt: bookings.startsAt,
      })
      .from(bookings)
      .where(
        and(
          eq(bookings.businessId, scope.businessId),
          eq(bookings.contractorPartyId, partyId),
          inArray(bookings.jobId, ids),
          isNull(bookings.changeOfBookingId),
          or(
            eq(bookings.status, 'confirmed'),
            and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
          ),
        ),
      );
    for (const row of booked) {
      const job = byJob.get(row.jobId);
      if (!job) continue;
      if (row.startsAt) {
        const clock = ukParts(row.startsAt);
        job.bookedStartDay = ukDay(row.startsAt);
        job.bookedStartMinute = clock.hour * 60 + clock.minute;
      }
      job.bookedDays = row.days;
      job.bookedHalf = row.slot === 'full_day' ? 'day' : row.slot;
      job.bookingStatus = row.status === 'held' ? 'held' : 'confirmed';
    }
    const paidArrivals = !withTold
      ? []
      : await scope.tx
          .select({ jobId: schema.checkouts.jobId, arrival: schema.checkouts.arrival })
          .from(schema.checkouts)
          .where(
            and(
              eq(schema.checkouts.businessId, scope.businessId),
              inArray(schema.checkouts.jobId, ids),
              eq(schema.checkouts.status, 'paid'),
            ),
          )
          .orderBy(schema.checkouts.paidAt);
    // The newest paid checkout is the one the customer was last told; a later row replaces an earlier.
    for (const row of paidArrivals) {
      const job = byJob.get(row.jobId);
      if (!job || job.bookingStatus !== 'confirmed') continue;
      if (row.arrival?.kind === 'window') {
        const [hour, minute] = row.arrival.start.split(':').map(Number);
        const from = hour! * 60 + minute!;
        job.told = { from, to: from + ARRIVAL_WINDOW_HOURS * 60 };
      } else job.told = undefined;
    }
    for (const visit of await heldExtraVisits(scope, partyId)) {
      const job = byJob.get(visit.jobId);
      if (job) job.extraVisits = [...(job.extraVisits ?? []), visit];
    }
  }
  for (const job of byJob.values()) {
    job.durationMinutes = minutes.get(job.jobId) ?? 0;
    const payout = recorded.get(job.jobId);
    // His agreed pay once the job is his; the day's estimate only for work he has not taken.
    const agreed = agreedOf.get(job.jobId);
    job.payPence =
      payout !== undefined
        ? payout
        : agreed?.contractorPartyId === partyId
          ? agreed.totalPence
          : estimatedPayPence(job.durationMinutes, aimPence);
  }
  return [...byJob.values()];
}

/**
 * His booked home visits as work on their days, for his own suggested day, each paying what Work shows
 * it pays, so his day's total against the aim counts it as his week's pay does. Matching reads their
 * time off the resolver instead.
 */
async function homeVisitWork(scope: BusinessScope, partyId: string, now: Date): Promise<OpenJob[]> {
  const today = ukDay(now);
  const held = (await heldHomeVisits(scope, partyId)).filter((visit) => visit.day >= today);
  if (!held.length) return [];
  const homes = await scope.tx
    .select({
      visitId: homeVisits.id,
      postcode: properties.postcode,
      latitude: properties.latitude,
      longitude: properties.longitude,
      address: properties.address,
      payPence: homeVisits.payPence,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        inArray(
          homeVisits.id,
          held.map((visit) => visit.visitId),
        ),
      ),
    );
  return held.flatMap((visit) => {
    const home = homes.find((row) => row.visitId === visit.visitId);
    if (!home) return [];
    return [
      {
        customerTimeframe: null,
        jobId: visit.visitId,
        visitId: visit.visitId,
        title: 'Home visit',
        postcode: home.postcode,
        latitude: home.latitude,
        longitude: home.longitude,
        town: townOf(home.address),
        durationMinutes: visit.minutes,
        payPence: home.payPence ?? HOME_VISIT_PAY_PENCE,
        state: 'accepted' as const,
        offerId: null,
        expiresAt: null,
        bookedDays: [visit.day],
        bookedHalf: visit.slot,
        bookingStatus: 'confirmed' as const,
      },
    ];
  });
}

async function diaryOf(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  ignoreBookingId?: string,
): Promise<DayCapacity[]> {
  return capacityOverDays(
    scope,
    {
      contractorPartyId: partyId,
      from: ukDay(now),
      days: MATCH_HORIZON_DAYS,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
}

/** How far ahead "how full is his diary" looks when choosing fill-first or shared weights. */
export const FORWARD_UTILISATION_DAYS = 14;

/**
 * How full his next fortnight is, 0 to 1: the minutes booked or held on the days he works, with his
 * accepted work that is not booked yet, over the minutes those days hold. A day booked solid counts
 * as full; a day he does not work, and a half of today already past its cut-off, count as nothing.
 * Null when he works no day in the fortnight. Offers he has not answered are not work.
 */
export function forwardUtilisation(
  diary: readonly DayCapacity[],
  others: readonly Pick<OpenJob, 'state' | 'bookedDays' | 'durationMinutes'>[],
  now: Date,
): number | null {
  const today = ukDay(now);
  const hour = ukParts(now).hour;
  const cutoff: Record<HalfDay, number> = { am: SAME_DAY_AM_CUTOFF_HOUR, pm: SAME_DAY_PM_CUTOFF_HOUR };
  let open = 0;
  let taken = 0;
  for (const day of diary.slice(0, FORWARD_UTILISATION_DAYS)) {
    if (!day.window) continue;
    const room = halfCapacity(day.window);
    for (const half of HALF_DAYS) {
      if (day.day === today && hour >= cutoff[half]) continue;
      open += room[half];
    }
    // The resolver's count of the work, not what is left free: room kept between jobs is not work.
    taken += day.bookedMinutes ?? 0;
  }
  if (open <= 0) return null;
  const unbooked = others
    .filter((job) => job.state === 'accepted' && !job.bookedDays.length)
    .reduce((sum, job) => sum + job.durationMinutes, 0);
  return Math.min(1, (taken + unbooked) / open);
}

/** What the packer reads of one handyman's best day for a job. */
export interface BestFit {
  aimGapPence: number;
  addedDriveMinutes: number;
  utilisation: number | null;
  /** The route band of that day (`bandRankOf`); an empty day is 2. Null when no day fits. */
  bandRank: RouteBandRank | null;
  firstDay: string | null;
  /** Every day he could take the job on, each as the packer weighs it; empty off the packer. */
  places: PackerPlace[];
}

/** Which days a fit reads: one day, a window of them, and the part of the day the work must sit in. */
export interface PlaceWindow {
  onDay?: string;
  from?: string;
  through?: string;
  excluded?: readonly string[];
  slot?: HalfDay;
  /**
   * Keep only a place the booking check itself accepts for this part of the day (any part that fits
   * when none is named), the check claiming and transferring run, with the job's own hold set aside.
   */
  accept?: boolean | DiarySlot;
  /** The minutes the place needs where they differ from the job's (a claim's own minutes). */
  minutes?: number;
  /** The strategy the caller already read, so one decision never mixes two settings reads. */
  strategy?: PackerStrategy;
  /** The arrival window already sold for the place being moved: the new start stays inside it. */
  told?: { from: number; to: number };
}

type PackerStrategy = Exclude<AllocationStrategy, 'as_built'>;

/** The arrival window the customer paid for on this job, from its newest paid checkout; undefined when none. */
export async function toldWindowOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ from: number; to: number } | undefined> {
  const [paid] = await scope.tx
    .select({ arrival: schema.checkouts.arrival })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    )
    .orderBy(desc(schema.checkouts.paidAt))
    .limit(1);
  if (paid?.arrival?.kind !== 'window') return undefined;
  const [hour, minute] = paid.arrival.start.split(':').map(Number);
  const from = hour! * 60 + minute!;
  return { from, to: from + ARRIVAL_WINDOW_HOURS * 60 };
}

async function ownBookingOf(scope: BusinessScope, jobId: string): Promise<string | undefined> {
  const [own] = await scope.tx
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.businessId, scope.businessId),
        eq(schema.bookings.jobId, jobId),
        inArray(schema.bookings.status, ['held', 'confirmed']),
      ),
    );
  return own?.id;
}

/**
 * Whether the booking check accepts `minutes` on `day` for him: in the named part of the day, or in
 * any whole part that can hold them. The job's own held or confirmed booking is set aside, as it is
 * when that same place is claimed or transferred. Work past one day is left to the diary's own read.
 */
export async function resolverAccepts(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  day: string,
  minutes: number,
  slot: DiarySlot | undefined,
  now: Date,
): Promise<boolean> {
  const own = await ownBookingOf(scope, jobId);
  // Work past a day is the writer's own sequence: his next working days from `day`,
  // within its length plus four days, each a whole day, read as one booking.
  if (minutes > SLOT_CAPACITY_MIN.full_day) {
    const run = await capacityOverDays(
      scope,
      {
        contractorPartyId: partyId,
        from: day,
        days: daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS,
        ...(own ? { ignoreBookingId: own } : {}),
      },
      now,
    );
    const days = workingDaysFrom(run, minutes);
    return (
      !!days &&
      !!(await bookingFits(
        scope,
        { id: own ?? randomUUID(), days, firstDay: day, slot: 'full_day', minutes },
        partyId,
        now,
      ))
    );
  }
  const slots: DiarySlot[] = slot
    ? [slot]
    : minutes > SLOT_CAPACITY_MIN.am
      ? ['full_day']
      : ['am', 'pm', 'evening'];
  for (const one of slots)
    if (
      await bookingFits(
        scope,
        { id: own ?? randomUUID(), days: [day], firstDay: day, slot: one, minutes },
        partyId,
        now,
      )
    )
      return true;
  return false;
}

/**
 * His best day for this job: the smallest gap to the aim, then the smaller added drive. With a
 * `strategy` it reads every day he could take it on and keeps the one that strategy would book
 * (`bestPlace`), an empty day weighed by its whole round trip. `window` narrows the days and the part
 * of the day.
 */
async function bestFit(
  scope: BusinessScope,
  partyId: string,
  candidate: OpenJob,
  now: Date,
  settings: RoutingSettings,
  options: DayOptions,
  strategy?: PackerStrategy,
  window: PlaceWindow = {},
): Promise<BestFit> {
  const others = await loadOpenWork(
    scope,
    partyId,
    now,
    settings.dayAimPence,
    candidate.jobId,
    strategy !== undefined,
  );
  // His booked home visits are stops on his days too: the placer drives to and from them.
  if (strategy) others.push(...(await homeVisitWork(scope, partyId, now)));
  // Placing this job's own held or confirmed place is not asked to leave room it was made without.
  const own =
    window.accept !== undefined && window.accept !== false
      ? await ownBookingOf(scope, candidate.jobId)
      : undefined;
  const diary = await diaryOf(scope, partyId, now, own);
  const utilisation = forwardUtilisation(diary, others, now);
  const none: BestFit = {
    aimGapPence: Number.MAX_SAFE_INTEGER,
    addedDriveMinutes: 0,
    utilisation,
    bandRank: null,
    firstDay: null,
    places: [],
  };
  // A job past one working day is placed by its first day here; the rest of its sequence is the
  // booking check's (`resolverAccepts`), which the caller's `accept` asks.
  // As built the fit keeps the job's whole length and the daytime shape, as before the placer.
  const firstDay = strategy
    ? Math.min(candidate.durationMinutes, FULL_DAY_WORK_MINUTES)
    : candidate.durationMinutes;
  const evening = !!strategy && window.accept === 'evening';
  if (!evening && !diary.some((day) => canTake(day, firstDay, 0))) return none;
  // His base joins the table so an empty day is weighed by its whole round trip, as suggestSlots does.
  const base = strategy ? await handymanBase(scope, partyId) : null;
  const drive = await driveMinutes(scope, [...placesOf([...others, candidate]), ...(base ? [base] : [])], {
    provider: options.provider,
    persist: options.persist ?? true,
    deadline: options.deadline,
  });
  const packedDays = pack(others, diary, drive, settings, now);
  const used = new Map(packedDays.map((day) => [day.day, day.used]));
  const bands = strategy ? await pickADayBands(scope) : null;
  // Under a strategy, and only when the business named Google for it, each day it is asked about is
  // checked against traffic: a drive Google finds slower makes the day fit less or cost more.
  const trafficCheck =
    strategy && settings.outsideProvider === 'google_traffic'
      ? options.traffic === undefined
        ? configuredTrafficCheck()
        : options.traffic
      : null;
  let best: BestFit | null = null;
  const places: PackerPlace[] = [];
  for (const day of diary) {
    if (window.onDay !== undefined && day.day !== window.onDay) continue;
    if (window.from !== undefined && day.day < window.from) continue;
    if (window.through !== undefined && day.day > window.through) continue;
    if (window.excluded?.includes(day.day)) continue;
    if (!evening && !canTake(day, firstDay, used.get(day.day) ?? 0)) continue;
    // The resolver's room in that half, after the work already booked or held in it.
    if (window.slot && day.freeMinutes[window.slot] < candidate.durationMinutes) continue;
    const packedDay = packedDays.find((item) => item.day === day.day);
    // The packer's own order of the day. Under a strategy the job goes in by ordered insertion, pinned
    // to the half it was asked for, so no paid or told visit on the day is moved to make room.
    const order = packedDay
      ? packedDay.plan.stops.flatMap((stop) => {
          const job = packedDay.jobs.find((item) => item.jobId === stop.id);
          return job ? [job] : [];
        })
      : [];
    const existing = packedDay?.jobs.map(toStop) ?? [];
    // Only a day that already holds a booked job is checked: on an empty day there is no booked route
    // to check, and the matrix would carry only a customer who has not booked.
    const dayDrive =
      trafficCheck && order.length > 0
        ? await trafficCheckedDrive(
            drive,
            [...placesOf([...order, candidate]), ...(base ? [base] : [])],
            day.day,
            now,
            trafficCheck,
            trafficBudgetOf(scope),
          )
        : drive;
    // An evening takes no part of the daytime route: the booking check alone says whether it fits.
    const placed = strategy
      ? insertOrdered(
          order.map((job) => toTimelineStop(job, day.day)),
          {
            ...toTimelineStop(candidate),
            durationMinutes: firstDay,
            ...(window.told ? { told: window.told } : {}),
            ...(window.slot ? { withinHalf: window.slot } : {}),
          },
          dayDrive,
          settings.maxDriveMinutes,
          shapeOf(day, now),
        )
      : null;
    const score = strategy
      ? {
          fits: evening || (placed !== null && order.length === existing.length),
          addedDriveMinutes: placed?.addedDriveMinutes ?? 0,
          aimGapPence: Math.abs(
            order.reduce((sum, job) => sum + job.payPence, 0) + candidate.payPence - settings.dayAimPence,
          ),
        }
      : insertionScore(existing, toStop(candidate), drive, settings, shapeOf(day, now));
    if (!score.fits) continue;
    if (
      strategy &&
      window.accept !== undefined &&
      window.accept !== false &&
      !(await resolverAccepts(
        scope,
        partyId,
        candidate.jobId,
        day.day,
        candidate.durationMinutes,
        window.accept === true ? undefined : window.accept,
        now,
      ))
    )
      continue;
    // An empty day adds the whole round trip, not nothing.
    const added = existing.length
      ? score.addedDriveMinutes
      : base
        ? Math.round(
            (dayDrive.minutes(base.id, candidate.jobId) ?? 0) +
              (dayDrive.minutes(candidate.jobId, base.id) ?? 0),
          )
        : score.addedDriveMinutes;
    if (strategy) {
      places.push({
        day: day.day,
        bandRank: bandRankOf(bands ?? PICK_A_DAY_BANDS, {
          jobsThatDay: existing.length,
          addedDriveMinutes: added,
        }),
        aimGapPence: score.aimGapPence,
        addedDriveMinutes: added,
      });
      continue;
    }
    const better =
      !best ||
      score.aimGapPence < best.aimGapPence ||
      (score.aimGapPence === best.aimGapPence && score.addedDriveMinutes < best.addedDriveMinutes);
    if (better)
      best = {
        aimGapPence: score.aimGapPence,
        addedDriveMinutes: score.addedDriveMinutes,
        utilisation,
        bandRank: null,
        firstDay: day.day,
        places: [],
      };
  }
  if (strategy) {
    const chosen = bestPlace(places, strategy);
    return chosen
      ? {
          aimGapPence: chosen.aimGapPence,
          addedDriveMinutes: chosen.addedDriveMinutes,
          utilisation,
          bandRank: chosen.bandRank,
          firstDay: chosen.day,
          places,
        }
      : none;
  }
  return best ?? none;
}

/** Pick a Day's band thresholds as shipped in flex-tiers.json, for a day with nothing set. */
const PICK_A_DAY_BANDS = { nearbyMaxAddedMinutes: 10, farRoundTripMinutes: 40 };

export async function pickADayBands(scope: BusinessScope) {
  const rule = (await loadFlexConfig(scope)).tiers.find((tier) => tier.tier === 'pick_a_day');
  return rule?.routeBands ?? PICK_A_DAY_BANDS;
}

/**
 * What the packer reads of each of these handymen for a job: his best day (or, with `onDay`, that
 * day alone) by route band, gap to the day aim and drive added. A handyman no day takes the job on
 * has `bandRank` null.
 */
export async function packerFits(
  scope: BusinessScope,
  jobId: string,
  partyIds: readonly string[],
  now: Date,
  options: DayOptions & PlaceWindow = {},
): Promise<Map<string, BestFit>> {
  const fits = new Map<string, BestFit>();
  const facts = await loadJobFacts(scope, jobId);
  if (!facts) return fits;
  const settings = await readDayPlanSettings(scope);
  const pays = await paysFor(scope, jobId, partyIds, facts.durationMinutes, settings.dayAimPence);
  const shared = { ...options, deadline: options.deadline ?? routingDeadline() };
  const { onDay, from, through, excluded, slot, accept } = options;
  const window: PlaceWindow = { onDay, from, through, excluded, slot, accept, told: options.told };
  const strategy = options.strategy ?? (await packerSettings(scope))?.strategy;
  if (!strategy) return fits;
  for (const partyId of partyIds) {
    const work: OpenJob = {
      ...facts,
      ...(options.minutes ? { durationMinutes: options.minutes } : {}),
      payPence: pays.get(partyId) ?? 0,
      state: 'offer',
      offerId: null,
      expiresAt: null,
      bookedDays: [],
      bookedHalf: null,
    };
    fits.set(partyId, await bestFit(scope, partyId, work, now, settings, shared, strategy, window));
  }
  return fits;
}

const diarySlotOf = (slot: string | undefined): DiarySlot | undefined =>
  slot === 'am' || slot === 'pm' || slot === 'full_day' || slot === 'evening' ? slot : undefined;

/**
 * Candidate places (a day and a part of it) in the order the active strategy would book them: each
 * place weighed by the best fit any of these handymen has on its day, a day none can take last. The
 * given order keeps equal places in it. `strategy` is the packer's, read once by the caller.
 */
export async function packedPlaceOrder<P extends { day: string; slot?: string; minutes?: number }>(
  scope: BusinessScope,
  jobId: string,
  partyIds: readonly string[],
  places: readonly P[],
  now: Date,
  strategy: PackerStrategy,
): Promise<P[]> {
  if (places.length < 2) return [...places];
  const NONE: PackerPlace = {
    day: '9999-12-31',
    bandRank: 3,
    aimGapPence: Number.MAX_SAFE_INTEGER,
    addedDriveMinutes: Number.MAX_SAFE_INTEGER,
  };
  const halves = (place: P): 'am' | 'pm' | undefined =>
    place.slot === 'am' || place.slot === 'pm' ? place.slot : undefined;
  let weighed: Array<PackerPlace & { place: P; feasible: boolean }>;
  if (places.every((place) => !halves(place) && place.minutes === undefined)) {
    const days = places.map((place) => place.day).sort();
    const fits = await packerFits(scope, jobId, partyIds, now, {
      persist: false,
      from: days[0]!,
      through: days[days.length - 1]!,
      strategy,
      accept: true,
    });
    weighed = places.map((place) => {
      const here = [...fits.values()].flatMap((fit) => fit.places.filter((p) => p.day === place.day));
      const best = bestPlace(here, strategy);
      return { ...(best ?? NONE), day: place.day, place, feasible: best !== null };
    });
  } else {
    // Each half and length of a day is its own place: a half that cannot take the work is last, whatever
    // the other half of that day scores.
    const cache = new Map<string, PackerPlace & { feasible: boolean }>();
    weighed = [];
    for (const place of places) {
      const key = `${place.day}|${halves(place) ?? ''}|${place.minutes ?? ''}`;
      if (!cache.has(key)) {
        const fits = await packerFits(scope, jobId, partyIds, now, {
          persist: false,
          onDay: place.day,
          slot: halves(place),
          minutes: place.minutes,
          strategy,
          accept: diarySlotOf(place.slot) ?? true,
        });
        const here = [...fits.values()].flatMap((fit) => fit.places);
        const best = bestPlace(here, strategy);
        cache.set(key, { ...(best ?? NONE), day: place.day, feasible: best !== null });
      }
      weighed.push({ ...cache.get(key)!, place });
    }
  }
  // A place nobody can take is last under every strategy: Soonest would otherwise sort its early day
  // ahead of a later place a handyman can really take.
  const ordered = placeOrder(
    weighed.filter((item) => item.feasible),
    strategy,
  );
  return [...ordered, ...weighed.filter((item) => !item.feasible)].map((item) => item.place);
}

/** The handymen among `partyIds` offered no job at all since `since`: the floor puts them first. */
async function unofferedSince(
  scope: BusinessScope,
  partyIds: readonly string[],
  since: Date,
): Promise<Set<string>> {
  if (!partyIds.length) return new Set();
  const rows = await scope.tx
    .selectDistinct({ partyId: offers.contractorPartyId })
    .from(offers)
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        inArray(offers.contractorPartyId, [...partyIds]),
        gt(offers.offeredAt, since),
      ),
    );
  const offered = new Set(rows.map((row) => row.partyId));
  return new Set(partyIds.filter((partyId) => !offered.has(partyId)));
}

/**
 * Who the job is offered to. Nearest-first when the day does not separate them, including when
 * nobody's day can take it. The grouped-day rule is for the customer's dates, not for this order.
 *
 * While the forward diaries of the handymen who could take it are under the business's fill-first
 * threshold (60%), fairness weighs nothing: the job goes to the one whose open day it fills. Two
 * things come before that score:
 *   the floor     an active handyman offered no job in `matching.offer_floor_days` (7) is asked
 *                 first, so filling one man's days never leaves another with nothing; it reads
 *                 offers made to him, never how he answered them;
 *   the radius    everyone inside his own radius is asked before anyone a little past it.
 * The customer's timeframe has the last word, as before.
 */
export async function routedDayMatch(
  scope: BusinessScope,
  query: MatchQuery,
  now: Date,
  options: DayOptions = {},
): Promise<MatchCandidate[]> {
  const matched = await matchJob(scope, query, now);
  // Handymen who must pick their days have no day to fit the job into: they keep the matcher's
  // order, after everyone with a free day in the window.
  const waiting = matched.filter((candidate) => candidate.awaitingDays);
  const ranked = matched.filter((candidate) => !candidate.awaitingDays);
  if (ranked.length <= 1) return [...ranked, ...waiting];
  const settings = await readDayPlanSettings(scope);
  const matching = await readMatchingSettings(scope);
  const facts = await loadJobFacts(scope, query.jobId);
  if (!facts) return [...ranked, ...waiting];
  const pays = await paysFor(
    scope,
    facts.jobId,
    ranked.map((candidate) => candidate.contractorPartyId),
    facts.durationMinutes,
    settings.dayAimPence,
  );
  const shared = { ...options, deadline: options.deadline ?? routingDeadline() };
  const packer = await packerSettings(scope);
  const fits = [];
  for (let index = 0; index < ranked.length; index++) {
    const candidate = ranked[index]!;
    const work: OpenJob = {
      ...facts,
      payPence: pays.get(candidate.contractorPartyId) ?? 0,
      state: 'offer',
      offerId: null,
      expiresAt: null,
      bookedDays: [],
      bookedHalf: null,
    };
    const fit = await bestFit(
      scope,
      candidate.contractorPartyId,
      work,
      now,
      settings,
      shared,
      packer?.strategy,
    );
    fits.push({ ...fit, matcherRank: index, candidate });
  }
  if (packer) {
    const packed = await packedOrder(
      scope,
      query.jobId,
      ranked.map((c) => ({ partyId: c.contractorPartyId, rating: c.rating ?? null, miles: c.distanceMiles })),
      new Map(fits.map((fit) => [fit.candidate.contractorPartyId, fit])),
      await holderOf(scope, query.jobId, now),
      now,
      packer,
    );
    const byId = new Map(ranked.map((c) => [c.contractorPartyId, c]));
    return [...packed!.map((h) => byId.get(h.partyId)!), ...waiting];
  }
  // Fill first while their diaries are thin, shared once they are fuller (PRD requirement 15).
  const known = fits.flatMap((fit) => (fit.utilisation === null ? [] : [fit.utilisation]));
  const utilisation = known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : 0;
  const weights = rankingWeights(utilisation, matching.fillFirstBelowPercent);
  // The routed-day order, then rating and fairness weighed against route fit.
  const scored = rankForOffer(
    rankByAim(fits),
    (fit) => ({
      routeFit: routeFit({ ...fit, fits: fit.aimGapPence !== Number.MAX_SAFE_INTEGER }, settings),
      rating: fit.candidate.rating ?? null,
      daysSinceLastJob: fit.candidate.daysSinceLastJob ?? null,
    }),
    weights,
  ).map(({ item }) => item.candidate);
  const floored =
    matching.offerFloorDays > 0
      ? await unofferedSince(
          scope,
          scored.map((candidate) => candidate.contractorPartyId),
          new Date(now.getTime() - matching.offerFloorDays * 86_400_000),
        )
      : new Set<string>();
  const result = insideRadiusFirst([
    ...scored.filter((candidate) => floored.has(candidate.contractorPartyId)),
    ...scored.filter((candidate) => !floored.has(candidate.contractorPartyId)),
  ]);
  return [
    ...result.sort((a, b) => compareTimeframeDays(facts.customerTimeframe, a.firstFreeDay, b.firstFreeDay)),
    ...waiting,
  ];
}

/** The handyman who already holds the job: its live lead, else the one with the open offer. */
async function holderOf(scope: BusinessScope, jobId: string, now: Date): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (lead) return lead.partyId;
  const [offer] = await scope.tx
    .select({ partyId: offers.contractorPartyId })
    .from(offers)
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.jobId, jobId),
        isNull(offers.response),
        gt(offers.expiresAt, now),
      ),
    );
  return offer?.partyId ?? null;
}

/** A day his diary can take the job, with what is already on it: the route reason's facts. */
export interface RoutedDate extends Required<SuggestedDate> {
  /** Driving the job adds to that day, in minutes. */
  addedDriveMinutes: number;
  /** His other jobs packed onto that day. */
  jobsThatDay: number;
  /** The areas (town and postcode district, never a door) of those jobs. */
  areas: string[];
}

/** The days one handyman's diary can take the job, best first: grouped days first. */
async function routedDates(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  now: Date,
  options: Pick<DayOptions, 'provider' | 'deadline'>,
): Promise<RoutedDate[]> {
  const settings = await readDayPlanSettings(scope);
  const facts = await loadJobFacts(scope, jobId);
  if (!facts) return [];
  const pays = await paysFor(scope, jobId, [partyId], facts.durationMinutes, settings.dayAimPence);
  const candidate: OpenJob = {
    ...facts,
    payPence: pays.get(partyId) ?? 0,
    state: 'offer',
    offerId: null,
    expiresAt: null,
    bookedDays: [],
    bookedHalf: null,
  };
  const others = await loadOpenWork(scope, partyId, now, settings.dayAimPence, jobId);
  const diary = await diaryOf(scope, partyId, now);
  const drive = await driveMinutes(scope, placesOf([...others, candidate]), {
    provider: options.provider,
    persist: false,
    deadline: options.deadline ?? routingDeadline(),
  });
  const packed = pack(others, diary, drive, settings, now);
  const used = new Map(packed.map((day) => [day.day, day.used]));
  const dates: RoutedDate[] = [];
  for (const day of diary) {
    if (!canTake(day, candidate.durationMinutes, used.get(day.day) ?? 0)) continue;
    const there = packed.find((item) => item.day === day.day)?.jobs ?? [];
    const score = insertionScore(there.map(toStop), toStop(candidate), drive, settings, shapeOf(day, now));
    if (!score.fits) continue;
    dates.push({
      day: day.day,
      grouped: score.grouped,
      aimGapPence: score.aimGapPence,
      payPence: score.plan.totalPayPence,
      addedDriveMinutes: score.addedDriveMinutes,
      jobsThatDay: there.length,
      areas: [...new Set(there.map((job) => areaOf(job.town, job.postcode)).filter((a): a is string => !!a))],
    });
  }
  // With the packer on, the strategy orders the dates (Soonest by date, Short drives by the drive the job
  // adds, Full days by the day's pay toward the aim); as built keeps the grouped-first order.
  const packer = await packerSettings(scope);
  const ordered = packer
    ? await packedPlaceOrder(scope, jobId, [partyId], dates, now, packer.strategy)
    : orderSuggestedDays(dates, settings);
  return ordered.sort((a, b) => compareTimeframeDays(candidate.customerTimeframe, a.day, b.day));
}

/**
 * Dates from the diary of the handyman who holds the job, or, for a job nobody holds yet, of the
 * one it would be offered to. Grouped days first. Empty when nobody can take it.
 */
export async function suggestedDates(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  options: Pick<DayOptions, 'provider' | 'deadline'> = {},
): Promise<Required<SuggestedDate>[]> {
  const deadline = options.deadline ?? routingDeadline();
  const partyId =
    (await holderOf(scope, jobId, now)) ??
    (await routedDayMatch(scope, { jobId }, now, { provider: options.provider, persist: false, deadline }))[0]
      ?.contractorPartyId;
  if (!partyId) return [];
  const dates = await routedDates(scope, jobId, partyId, now, { ...options, deadline });
  return dates.map(({ day, grouped, aimGapPence, payPence }) => ({ day, grouped, aimGapPence, payPence }));
}

/**
 * The days a handyman who has been offered a job could do it, best first, each with why in route
 * terms (PRD requirement 16): near work he already has that day, or a day it would start. The straight-
 * line drive estimate stands in until WP5's routing sidecar answers through the same provider seam.
 */
export async function offerDays(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string },
  now: Date,
  options: Pick<DayOptions, 'provider' | 'deadline'> = {},
): Promise<Array<{ day: string; grouped: boolean; reason: string }>> {
  const dates = await routedDates(scope, input.jobId, input.contractorPartyId, now, options);
  return dates.slice(0, OFFER_DAYS).map((date) => ({
    day: date.day,
    grouped: date.grouped,
    reason: routeReason(date),
  }));
}

/** How many days the offer pack suggests. */
export const OFFER_DAYS = 3;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why a day, in route terms: the jobs already near it, and the driving the job adds. Never a door. */
export function routeReason(
  date: Pick<RoutedDate, 'grouped' | 'jobsThatDay' | 'areas' | 'addedDriveMinutes'>,
): string {
  const drive = date.addedDriveMinutes > 0 ? `, about ${date.addedDriveMinutes} min extra driving` : '';
  if (date.jobsThatDay === 0) return 'A clear day: this would be your first job';
  const where = date.areas.length ? ` in ${date.areas.join(' and ')}` : '';
  if (date.grouped) return `Near your ${plural(date.jobsThatDay, 'job', 'jobs')}${where} that day${drive}`;
  return `${plural(date.jobsThatDay, 'other job', 'other jobs')}${where} that day${drive}`;
}

const clearDay = (day: string, settings: RoutingSettings): SuggestedDayView => ({
  day,
  aimPence: settings.dayAimPence,
  totalPayPence: 0,
  jobCount: 0,
  workMinutes: 0,
  withinDriveLimit: true,
  maxDriveMinutes: settings.maxDriveMinutes,
  stops: [],
});

/**
 * The soonest day that already holds some of his work, with the jobs in visit order and his pay
 * against the aim. A handyman with nothing packed is shown today, empty: the aim chooses where a
 * new job joins, not which of his days to hide.
 */
export async function suggestedDay(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  options: DayOptions = {},
): Promise<SuggestedDayView> {
  const settings = await readDayPlanSettings(scope);
  const today = ukDay(now);
  const open = await loadOpenWork(scope, partyId, now, settings.dayAimPence);
  const visits = await homeVisitWork(scope, partyId, now);
  const work = [...open, ...visits];
  const diary = await diaryOf(scope, partyId, now);
  // A booked visit is on its day whether or not any day of his still has room.
  if (!work.length || (!visits.length && !diary.some((day) => day.offered))) return clearDay(today, settings);
  const drive = await driveMinutes(scope, placesOf(work), {
    provider: options.provider,
    persist: options.persist ?? false,
    deadline: options.deadline,
  });
  const [shown] = pack(work, diary, drive, settings, now);
  if (!shown) return clearDay(today, settings);
  const byId = new Map(shown.jobs.map((job) => [job.jobId, job]));
  const stops = shown.plan.stops.flatMap((stop) => {
    const job = byId.get(stop.id);
    if (!job) return [];
    return [
      {
        jobId: job.visitId ? null : job.jobId,
        ...(job.visitId ? { visitId: job.visitId } : {}),
        title: job.title,
        area: areaOf(job.town, job.postcode),
        state: job.state,
        offerId: job.offerId,
        expiresAt: job.expiresAt ? job.expiresAt.toISOString() : null,
        startAt: ukWallToUtc(shown.day, stop.startMinute).toISOString(),
        durationMinutes: stop.durationMinutes,
        driveMinutesBefore: stop.driveMinutesBefore,
        payPence: stop.payPence,
        booking: job.bookingStatus ?? null,
      },
    ];
  });
  return {
    day: shown.day,
    aimPence: settings.dayAimPence,
    totalPayPence: shown.plan.totalPayPence,
    jobCount: stops.length,
    workMinutes: shown.plan.totalWorkMinutes,
    withinDriveLimit: shown.plan.withinDriveLimit,
    maxDriveMinutes: settings.maxDriveMinutes,
    stops,
  };
}

/** A job already on one of his days, as `workOnDays` places it. Area and location only, never the door. */
export interface DayWorkJob {
  jobId: string;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  durationMinutes: number;
}

/**
 * The work already on each of these days of his diary, placed as his suggested day places it: a
 * booked job on its booked days, the rest of his open offers and lead jobs where they fit best.
 * `used` is the minutes of unbooked work packed onto a day, which the resolver does not know about.
 * `except` is the job being suggested days for. Read only: nothing is measured into the cache.
 */
export async function workOnDays(
  scope: BusinessScope,
  partyId: string,
  diary: readonly DayCapacity[],
  now: Date,
  options: Pick<DayOptions, 'provider' | 'deadline'> & { except?: string } = {},
): Promise<Map<string, { jobs: DayWorkJob[]; used: number; stops: DayStop[]; order: string[] }>> {
  const settings = await readDayPlanSettings(scope);
  const work = await loadOpenWork(scope, partyId, now, settings.dayAimPence, options.except);
  const byDay = new Map<string, { jobs: DayWorkJob[]; used: number; stops: DayStop[]; order: string[] }>();
  if (!work.length) return byDay;
  const drive = await driveMinutes(scope, placesOf(work), {
    provider: options.provider,
    persist: false,
    deadline: options.deadline,
  });
  for (const packed of pack(work, diary, drive, settings, now))
    byDay.set(packed.day, {
      used: packed.used,
      stops: packed.jobs.map(toStop),
      order: packed.plan.stops.map((stop) => stop.id),
      jobs: packed.jobs.map((job) => ({
        jobId: job.jobId,
        postcode: job.postcode,
        latitude: job.latitude,
        longitude: job.longitude,
        durationMinutes: job.durationMinutes,
      })),
    });
  return byDay;
}

/**
 * The handyman a quote is priced for before anyone holds the job: the first the matcher would offer
 * it to, which is the packer's pick (the one whose day it fills) while the packer is on, else the
 * nearest, as built.
 */
export async function firstToPrice(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  options: DayOptions = {},
): Promise<string | null> {
  const ordered = (await packerSettings(scope))
    ? await routedDayMatch(scope, { jobId }, now, { persist: false, ...options })
    : await matchJob(scope, { jobId }, now);
  return ordered[0]?.contractorPartyId ?? null;
}

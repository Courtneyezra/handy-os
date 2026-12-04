/**
 * Suggested days for a quote's date tiers: `suggest_slots(handyman, address, tier)`, the quote
 * agent's diary call (docs/handover/EVALS.md section 2; WP5). Each day comes with the reason it
 * suits his route, in plain words and never a price.
 *
 * Every day here is one the one resolver offers (`capacityOverDays`): a day it does not offer, or
 * one too full for the job, is never suggested. Travel is not capacity; it only orders the days.
 * The order comes from the routing sidecar (`./vroom.ts`) when one is configured: one problem for
 * the whole window, two routes a day, his day as it stands and his day with this job in it, and the
 * difference is the drive the job adds. Without a sidecar, or when it fails, the same difference is
 * measured along the existing planner’s feasible visit orders. Either way the
 * drive times come from the travel provider (the self-hosted OSRM table, else the local estimate).
 *
 * Pick a Day lists the days in date order, for the customer to choose; Flex and Relax put the days
 * that add least drive first, then the day with most of his work already on it, then the sooner.
 * Opening a day he has no work on counts as `routing.new_day_cost_minutes` (40) more driving, so a
 * day he already works comes first: fill first (hos-day-packer-strategy, step 1). The cost orders
 * the days only; each day still reports the drive the job really adds.
 * The tiers' windows are config (`packages/quoting`); the caller passes the window.
 *
 * A job longer than one working day is not suggested a day here: booking across days comes later.
 */
import type { FlexTier } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { insertionScore, postcodeDistrict, type DayStop } from '@handy-os/domain';
import {
  addDays,
  bookedStart,
  capacityOverDays,
  dayFits,
  dayHalves,
  SLOT_CAPACITY_MIN,
  SLOT_TIMES,
  ukDay,
  type DayCapacity,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { minuteOf, shapeOf, workOnDays, type DayWorkJob } from './day';
import { readDayPlanSettings } from './settings';
import { driveMinutes, routingDeadline, type TravelPlace, type TravelTimeProvider } from './travel';
import type { VroomJob, VroomProblem, VroomSolver, VroomVehicle } from './vroom';

const { contractorProfiles } = schema;

/** A drive nothing can measure or estimate (no coordinates, different districts): counted as this. */
const UNKNOWN_DRIVE_MINUTES = 45;
/** How many days a tier offers unless asked otherwise. */
const DEFAULT_LIMIT = 3;
/** Job ids in a day's block: a block is a thousand ids, so a day holds at most 999 jobs of his. */
const IDS_PER_VEHICLE = 1000;

const BASE = '__base';
const NEW = '__new';

export interface SuggestSlotsInput {
  handymanPartyId: string;
  /** Where the job is. A postcode and, when placed, its coordinates. */
  place: { postcode?: string | null; latitude?: number | null; longitude?: number | null };
  tier: FlexTier;
  /** How many days the tier's window spans, from its first day. */
  windowDays: number;
  /** How many days after today the window opens. Tomorrow unless given. */
  startOffsetDays?: number;
  /** Time on site. */
  jobMinutes: number;
  limit?: number;
  /** The job the days are for, when it already exists: its own offer is not work already on a day. */
  excludeJobId?: string;
  /** The job's own place in the diary, read past. */
  ignoreBookingId?: string;
  /** Days read as if he had opened them (`CapacityQuery.openingDays`). */
  openingDays?: readonly string[];
  /** Only a part of a day that starts at this instant or later is suggested. */
  notBefore?: Date;
}

export interface SuggestedSlot {
  /** A UK calendar day, `YYYY-MM-DD`. */
  date: string;
  slot: 'am' | 'pm' | 'full_day';
  /** What the day still has free once his work on it is counted. */
  freeMinutes: number;
  addedDriveMinutes: number;
  jobsThatDay: number;
  routeReason: string;
}

export interface SuggestedSlots {
  tier: FlexTier;
  /** Where the ordering came from: the routing sidecar, or the estimate on this machine. */
  source: 'vroom' | 'estimate';
  days: SuggestedSlot[];
}

export interface SuggestSlotsOptions {
  vroom?: VroomSolver | null;
  provider?: TravelTimeProvider;
  deadline?: AbortSignal;
}

interface Candidate {
  capacity: DayCapacity;
  jobs: DayWorkJob[];
  used: number;
  stops: DayStop[];
  order: string[];
}

/**
 * The ids of one VROOM problem for the window. Day `i` has two vehicles: `2i` is his day as it
 * stands and `2i + 1` his day with this job, each with that number as its only skill, so a job is
 * served only by the vehicle it was copied for. Existing job `k` of day `i` appears on vehicle `v`
 * as `v * 1000 + k + 1`; this job appears once a day, as `(2i + 1) * 1000`.
 */
export const vroomIds = {
  baseline: (day: number) => 2 * day,
  withJob: (day: number) => 2 * day + 1,
  existing: (vehicle: number, k: number) => vehicle * IDS_PER_VEHICLE + k + 1,
  newJob: (day: number) => (2 * day + 1) * IDS_PER_VEHICLE,
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `Tue 10 Nov`: the day as the handyman and the customer read it. */
function shortDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

const minutesWords = (minutes: number): string => `${minutes} minute${minutes === 1 ? '' : 's'}`;

function reasonFor(day: string, jobs: readonly DayWorkJob[], added: number, fromBase: number | null): string {
  const when = shortDay(day);
  if (!jobs.length) {
    return fromBase === null
      ? `${when}: a free day`
      : `${when}: a free day, about ${minutesWords(fromBase)} from his base`;
  }
  const districts = [
    ...new Set(
      jobs
        .map((job) => (job.postcode ? postcodeDistrict(job.postcode) : null))
        .filter((d): d is string => !!d),
    ),
  ];
  const count = `${jobs.length} job${jobs.length === 1 ? '' : 's'} already`;
  const where = districts.length ? ` nearby in ${districts.join(' and ')}` : ' that day';
  const drive = added === 1 ? "1 minute's" : `${added} minutes'`;
  return `${when}: ${count}${where}, adds about ${drive} drive`;
}

/** Minutes from row to column over the places, with an unknown drive counted at a fixed figure. */
type Drive = (from: string, to: string) => number;

function plannedDrive(drive: Drive, order: readonly string[], base: string | null): number {
  if (!order.length) return 0;
  const route = base ? [base, ...order, base] : order;
  return route.slice(1).reduce((total, id, index) => total + drive(route[index]!, id), 0);
}

/** When a slot of his day runs, in seconds from midnight: his own morning or afternoon (`dayHalves`). */
function timeWindows(
  slot: SuggestedSlot['slot'],
  service: number,
  window: DayCapacity['window'],
): Array<[number, number]> {
  const halves = dayHalves(window);
  const fixed = (part: SuggestedSlot['slot']) => ({
    start: minuteOf(SLOT_TIMES[part].start),
    end: minuteOf(SLOT_TIMES[part].end),
  });
  const am = halves.am ?? fixed('am');
  const pm = halves.pm ?? fixed('pm');
  const period = slot === 'am' ? am : slot === 'pm' ? pm : { start: am.start, end: pm.end };
  return [[period.start * 60, period.end * 60 - service]];
}

/** One problem for the whole window: two routes a day (see `vroomIds`). */
export function windowProblem(
  candidates: readonly (Candidate & { slot: SuggestedSlot['slot'] })[],
  index: ReadonlyMap<string, number>,
  matrix: number[][],
  jobMinutes: number,
): VroomProblem {
  const vehicles: VroomVehicle[] = [];
  const jobs: VroomJob[] = [];
  const baseIndex = index.get(BASE)!;
  candidates.forEach((candidate, i) => {
    const occupied = new Set(candidate.stops.flatMap((stop) => (stop.half ? [stop.half] : [])));
    for (const vehicle of [vroomIds.baseline(i), vroomIds.withJob(i)]) {
      vehicles.push({ id: vehicle, start_index: baseIndex, end_index: baseIndex, skills: [vehicle] });
      candidate.jobs.forEach((job, k) =>
        jobs.push({
          id: vroomIds.existing(vehicle, k),
          location_index: index.get(job.jobId)!,
          service: job.durationMinutes * 60,
          skills: [vehicle],
          time_windows: (() => {
            const half = candidate.stops.find((stop) => stop.id === job.jobId)?.half;
            if (half === 'am' || half === 'pm')
              return timeWindows(half, job.durationMinutes * 60, candidate.capacity.window);
            if (half === 'day')
              return timeWindows('full_day', job.durationMinutes * 60, candidate.capacity.window);
            if (!occupied.size)
              return timeWindows('full_day', job.durationMinutes * 60, candidate.capacity.window);
            return (['am', 'pm'] as const).flatMap((slot) =>
              occupied.has(slot) || occupied.has('day')
                ? []
                : timeWindows(slot, job.durationMinutes * 60, candidate.capacity.window),
            );
          })(),
        }),
      );
    }
    jobs.push({
      id: vroomIds.newJob(i),
      location_index: index.get(NEW)!,
      service: jobMinutes * 60,
      skills: [vroomIds.withJob(i)],
      time_windows: timeWindows(candidate.slot, jobMinutes * 60, candidate.capacity.window),
    });
  });
  return { vehicles, jobs, matrices: { car: { durations: matrix } } };
}

async function baseOf(scope: BusinessScope, partyId: string): Promise<TravelPlace | null> {
  const [row] = await scope.tx
    .select({ latitude: contractorProfiles.baseLatitude, longitude: contractorProfiles.baseLongitude })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (row?.latitude == null || row.longitude == null) return null;
  return { id: BASE, latitude: row.latitude, longitude: row.longitude };
}

/**
 * The days of the tier's window that suit his route, best first for the tier, at most `limit`.
 * Every day is one the resolver offers with room for the job.
 */
export async function suggestSlots(
  scope: BusinessScope,
  input: SuggestSlotsInput,
  now: Date,
  options: SuggestSlotsOptions = {},
): Promise<SuggestedSlots> {
  const empty: SuggestedSlots = { tier: input.tier, source: 'estimate', days: [] };
  const minutes = input.jobMinutes;
  if (minutes <= 0 || minutes > SLOT_CAPACITY_MIN.full_day || input.windowDays <= 0) return empty;
  const deadline = options.deadline ?? routingDeadline();

  const from = addDays(ukDay(now), input.startOffsetDays ?? 1);
  const diary = await capacityOverDays(
    scope,
    {
      contractorPartyId: input.handymanPartyId,
      from,
      days: input.windowDays,
      ...(input.ignoreBookingId ? { ignoreBookingId: input.ignoreBookingId } : {}),
      ...(input.openingDays ? { openingDays: input.openingDays } : {}),
    },
    now,
  );
  const work = await workOnDays(scope, input.handymanPartyId, diary, now, {
    provider: options.provider,
    deadline,
    ...(input.excludeJobId ? { except: input.excludeJobId } : {}),
  });
  const candidates: Candidate[] = diary.flatMap((capacity) => {
    const onDay = work.get(capacity.day);
    const used = onDay?.used ?? 0;
    if (!capacity.offered || !dayFits(capacity, minutes)) return [];
    if (used + minutes > capacity.freeMinutes.am + capacity.freeMinutes.pm) return [];
    return [
      { capacity, jobs: onDay?.jobs ?? [], used, stops: onDay?.stops ?? [], order: onDay?.order ?? [] },
    ];
  });
  if (!candidates.length) return empty;

  const base = await baseOf(scope, input.handymanPartyId);
  const existing = [...new Map(candidates.flatMap((c) => c.jobs).map((job) => [job.jobId, job])).values()];
  const places: TravelPlace[] = [
    ...(base ? [base] : []),
    { id: NEW, ...input.place },
    ...existing.map((job) => ({
      id: job.jobId,
      postcode: job.postcode,
      latitude: job.latitude,
      longitude: job.longitude,
    })),
  ];
  const table = await driveMinutes(scope, places, { provider: options.provider, persist: false, deadline });
  const drive: Drive = (a, b) => table.minutes(a, b) ?? UNKNOWN_DRIVE_MINUTES;

  const settings = await readDayPlanSettings(scope);
  const feasible = candidates.flatMap((candidate) => {
    const slots: SuggestedSlot['slot'][] = minutes <= SLOT_CAPACITY_MIN.am ? ['am', 'pm'] : ['full_day'];
    for (const slot of slots) {
      if (slot !== 'full_day' && candidate.capacity.freeMinutes[slot] < minutes) continue;
      if (input.notBefore && bookedStart(candidate.capacity.day, slot) < input.notBefore) continue;
      const score = insertionScore(
        candidate.stops,
        {
          id: NEW,
          district: input.place.postcode ? postcodeDistrict(input.place.postcode) : null,
          durationMinutes: minutes,
          payPence: 0,
          kept: false,
          withinHalf: slot === 'full_day' ? undefined : slot,
        },
        table,
        settings,
        shapeOf(candidate.capacity, now),
      );
      if (score.fits) return [{ ...candidate, slot, insertedOrder: score.plan.stops.map((stop) => stop.id) }];
    }
    return [];
  });
  if (!feasible.length) return empty;

  let added = feasible.map((candidate) =>
    Math.max(
      0,
      Math.round(
        plannedDrive(drive, candidate.insertedOrder, base ? BASE : null) -
          plannedDrive(drive, candidate.order, base ? BASE : null),
      ),
    ),
  );
  let source: SuggestedSlots['source'] = 'estimate';
  if (options.vroom && base) {
    const index = new Map(places.map((place, i) => [place.id, i]));
    const matrix = places.map((a) => places.map((b) => drive(a.id, b.id) * 60));
    const solved = await options.vroom
      .solve(windowProblem(feasible, index, matrix, minutes), deadline)
      .catch(() => null);
    if (solved) {
      const routeOf = new Map(solved.routes.map((route) => [route.vehicle, route.duration]));
      const unassigned = new Set(solved.unassigned.map((item) => item.id));
      const fromVroom = feasible.map((_, i) => {
        if (unassigned.has(vroomIds.newJob(i))) return null;
        const withJob = routeOf.get(vroomIds.withJob(i));
        if (withJob === undefined) return null;
        const baseline = routeOf.get(vroomIds.baseline(i)) ?? 0;
        return Math.max(0, Math.round((withJob - baseline) / 60));
      });
      if (fromVroom.every((value) => value !== null)) {
        added = fromVroom as number[];
        source = 'vroom';
      }
    }
  }

  const fromBase = base ? drive(BASE, NEW) : null;
  const days: SuggestedSlot[] = feasible.map((c, i) => ({
    date: c.capacity.day,
    slot: c.slot,
    freeMinutes: c.capacity.freeMinutes.am + c.capacity.freeMinutes.pm - c.used,
    addedDriveMinutes: added[i]!,
    jobsThatDay: c.jobs.length,
    routeReason: reasonFor(
      c.capacity.day,
      c.jobs,
      added[i]!,
      fromBase === null ? null : Math.round(fromBase),
    ),
  }));
  const cost = (day: SuggestedSlot) =>
    day.addedDriveMinutes + (day.jobsThatDay === 0 ? settings.newDayCostMinutes : 0);
  const ordered =
    input.tier === 'pick_a_day'
      ? days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      : days.sort(
          (a, b) =>
            cost(a) - cost(b) ||
            b.jobsThatDay - a.jobsThatDay ||
            (a.date < b.date ? -1 : a.date > b.date ? 1 : 0),
        );
  return { tier: input.tier, source, days: ordered.slice(0, input.limit ?? DEFAULT_LIMIT) };
}

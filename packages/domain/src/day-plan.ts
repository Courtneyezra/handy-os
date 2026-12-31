/**
 * The suggested day, as pure arithmetic. No map, no clock and no IO.
 *
 * A handyman-day is a handful of jobs, so six or fewer are ordered exactly. The home commute is
 * not part of the day; the drive between two jobs is. Two jobs share a day only when that drive is
 * within the limit. The area they cluster by is the postcode district (NG2, SW1A): the group a
 * handyman already thinks in. The one- or two-letter postcode area (NG) would put a whole city in
 * one cluster, so it is not the group.
 *
 * His pay for the day is compared with the aim. Until pay tiers exist, a job's pay is the aim
 * spread across a full working day (`estimatedPayPence`): eight hours of work is the aim. A payout
 * that has been recorded replaces that estimate; this function only does the arithmetic.
 */
export const DEFAULT_DAY_AIM_PENCE = 20_000;
/** At most this long between two jobs on the same day. */
export const DEFAULT_MAX_DRIVE_MINUTES = 25;
/** The customer is offered days he is already nearby before the other days. */
export const DEFAULT_GROUPED_DAYS_FIRST = true;
/**
 * A full working day: the morning and the afternoon, lunch between them not given to work.
 * 09:00–13:00 and 14:00–18:00.
 */
export const FULL_DAY_WORK_MINUTES = 480;

/**
 * The named rule: a customer's location is not sent to an outside routing company, with one
 * exception the captain allowed (HAO-876): `google_traffic`, Google's Routes API, asked only for the
 * traffic times of a booked day and only with coordinates rounded to a one-kilometre cell.
 */
export const OUTSIDE_ROUTING_PROVIDER = 'none' as const;
export const OUTSIDE_ROUTING_PROVIDERS = ['none', 'google_traffic'] as const;
export type OutsideRoutingProvider = (typeof OUTSIDE_ROUTING_PROVIDERS)[number];

/** A stretch of a day given to work, in minutes from midnight, UK wall time. */
export interface WorkPeriod {
  start: number;
  end: number;
}

/**
 * The shape of one of his days: the part of each half his working window opens (null when it opens
 * none of it), and whether that half has minutes still free. Unbooked work is only placed inside it.
 */
export interface DayShape {
  /** Today's clock floor for unbooked work only; the working halves remain untrimmed. */
  earliestMinute?: number;
  am: WorkPeriod | null;
  pm: WorkPeriod | null;
  free: Readonly<Record<'am' | 'pm', boolean>>;
}

/** 09:00–13:00 and 14:00–18:00, both free: a whole working day with nothing in it. */
export const FULL_WORKING_DAY: DayShape = {
  am: { start: 9 * 60, end: 13 * 60 },
  pm: { start: 14 * 60, end: 18 * 60 },
  free: { am: true, pm: true },
};
/** Exact search. Past this, the day is ordered nearest-first. */
const EXACT_STOPS = 6;

export interface DayPlanSettings {
  dayAimPence: number;
  maxDriveMinutes: number;
  groupedDaysFirst: boolean;
}

export const DEFAULT_DAY_PLAN_SETTINGS: DayPlanSettings = {
  dayAimPence: DEFAULT_DAY_AIM_PENCE,
  maxDriveMinutes: DEFAULT_MAX_DRIVE_MINUTES,
  groupedDaysFirst: DEFAULT_GROUPED_DAYS_FIRST,
};

const POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d)[A-Z]{2}$/i;

/** The district and the sector of a full UK postcode. Null when it is not one. */
export function parsePostcode(postcode: string): { district: string; sector: string } | null {
  const match = postcode.trim().toUpperCase().match(POSTCODE);
  if (!match?.[1] || !match[2]) return null;
  return { district: match[1], sector: `${match[1]} ${match[2]}` };
}

/** The postcode district a day is clustered by. `NG1 1AA` is `NG1`. */
export function postcodeDistrict(postcode: string): string | null {
  return parsePostcode(postcode)?.district ?? null;
}

/**
 * The cache key for a drive: the postcode sector when we have one (`NG1 1`), otherwise a
 * coordinate cell of about a kilometre. Never a full postcode, so the key is not a door.
 */
export function locationKey(
  postcode: string | null | undefined,
  point?: { latitude: number; longitude: number } | null,
): string | null {
  const parsed = postcode ? parsePostcode(postcode) : null;
  if (parsed) return parsed.sector;
  if (!point || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return null;
  const lat = Math.round(point.latitude * 100) / 100;
  const lng = Math.round(point.longitude * 100) / 100;
  return `${lat.toFixed(2)},${lng.toFixed(2)}`;
}

/** His pay for this many minutes of work, at the aim spread over a full day. */
export function estimatedPayPence(
  minutes: number,
  aimPence: number = DEFAULT_DAY_AIM_PENCE,
  fullDayMinutes: number = FULL_DAY_WORK_MINUTES,
): number {
  if (!Number.isFinite(minutes) || minutes <= 0 || fullDayMinutes <= 0) return 0;
  return Math.round((minutes * aimPence) / fullDayMinutes);
}

export interface DayStop {
  id: string;
  /** The postcode district, when the job has a full postcode. */
  district: string | null;
  durationMinutes: number;
  payPence: number;
  /** Already accepted: the plan keeps it even when the drive limit cannot hold the whole set. */
  kept: boolean;
  /** The part of the day a booking holds it to (`day` for both halves). Nothing else is put there. */
  half?: 'am' | 'pm' | 'day' | null;
  bookedStartMinute?: number;
  withinHalf?: 'am' | 'pm';
}

/** Directed drive minutes between two stops. Null when the drive is not known. The same stop is 0. */
export interface DriveTable {
  minutes(fromId: string, toId: string): number | null;
}

export interface PlannedStop {
  id: string;
  /** Minutes from midnight, UK wall time, when the work starts. */
  startMinute: number;
  /** When it ends. Lunch is not worked through. */
  endMinute: number;
  durationMinutes: number;
  payPence: number;
  /** The drive from the previous job. The first job has none: the run from home is not in the day. */
  driveMinutesBefore: number;
}

export interface DayPlan {
  stops: PlannedStop[];
  omitted: string[];
  totalPayPence: number;
  totalDriveMinutes: number;
  totalWorkMinutes: number;
  aimGapPence: number;
  /** Every job that was asked for is on the day, and every drive between them is within the limit. */
  withinDriveLimit: boolean;
}

export interface InsertionScore {
  /** He already has a job this day, and this one sits within the drive limit of that day. */
  grouped: boolean;
  aimGapPence: number;
  addedDriveMinutes: number;
  /** The job can sit on this day without breaking the drive limit or the working day. */
  fits: boolean;
  plan: DayPlan;
}

export interface DatedDay {
  day: string;
  grouped: boolean;
  aimGapPence: number;
}

export interface HandymanFit {
  aimGapPence: number;
  addedDriveMinutes: number;
  /** The matcher's own order, so a tie stays nearest-first. */
  matcherRank: number;
}

/** Jobs that share a postcode district. A job with no district stands alone. */
export function clusterByDistrict<T extends { district: string | null }>(stops: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  const alone: T[][] = [];
  for (const stop of stops) {
    if (!stop.district) {
      alone.push([stop]);
      continue;
    }
    const list = groups.get(stop.district);
    if (list) list.push(stop);
    else groups.set(stop.district, [stop]);
  }
  return [...groups.values(), ...alone];
}

const gap = (pay: number, aim: number) => Math.abs(pay - aim);

interface Placement {
  stops: PlannedStop[];
  omitted: string[];
  totalDriveMinutes: number;
  totalPayPence: number;
  legal: boolean;
  orderKey: string;
}

/**
 * Where a block of work sits in the periods it may use, in order, skipping the gap between them.
 * Null when it cannot end inside them.
 */
export function placeWork(
  ready: number,
  duration: number,
  periods: readonly WorkPeriod[],
): { start: number; end: number } | null {
  for (let first = 0; first < periods.length; first++) {
    const start = Math.max(ready, periods[first]!.start);
    if (start >= periods[first]!.end) continue;
    let at = start;
    let remaining = Math.max(0, duration);
    for (let index = first; index < periods.length; index++) {
      if (index > first) at = periods[index]!.start;
      const room = periods[index]!.end - at;
      if (remaining <= room) return { start, end: at + remaining };
      remaining -= room;
    }
    return null;
  }
  return null;
}

const HALVES = ['am', 'pm'] as const;

/**
 * Booked work uses its recorded start when supplied, otherwise his untrimmed half start; only a
 * missing half falls back to the standard start. Retain enough span to keep a booking whole after
 * narrowing. Any other stop needs an open, free, unbooked half and observes the clock floor.
 */
export function placeInHalf(
  ready: number,
  stop: DayStop,
  booked: ReadonlySet<DayStop['half']>,
  shape: DayShape,
): { start: number; end: number } | null {
  const half = stop.half ?? null;
  const periods = HALVES.flatMap((name) => {
    if (stop.withinHalf && stop.withinHalf !== name) return [];
    if (half !== null) {
      if (half !== 'day' && half !== name) return [];
      const standard = FULL_WORKING_DAY[name]!;
      const own = shape[name];
      const start =
        (half === name || (half === 'day' && name === 'am') ? stop.bookedStartMinute : undefined) ??
        own?.start ??
        standard.start;
      return [{ start, end: Math.max(own?.end ?? standard.end, standard.end, start + 240) }];
    }
    const period = shape[name];
    if (!period || !shape.free[name] || booked.has(name) || booked.has('day')) return [];
    return [period];
  });
  return placeWork(
    half === null ? Math.max(ready, shape.earliestMinute ?? 0) : ready,
    stop.durationMinutes,
    periods,
  );
}

function place(
  order: readonly DayStop[],
  drive: DriveTable,
  settings: DayPlanSettings,
  requireLegal: boolean,
  shape: DayShape,
): Placement | null {
  let cursor = 0;
  let previous: string | null = null;
  const stops: PlannedStop[] = [];
  const omitted: string[] = [];
  let totalDrive = 0;
  let legal = true;
  const booked = new Set(order.map((stop) => stop.half).filter(Boolean));
  for (const stop of order) {
    let driveMinutes = 0;
    if (previous) {
      const minutes = drive.minutes(previous, stop.id);
      if (minutes === null || minutes > settings.maxDriveMinutes) {
        if (requireLegal) return null;
        legal = false;
        driveMinutes = minutes ?? 0;
      } else {
        driveMinutes = minutes;
      }
    }
    const ready = previous ? cursor + driveMinutes : 0;
    const slot = placeInHalf(ready, stop, booked, shape);
    if (!slot) {
      if (stop.kept && requireLegal) return null;
      if (stop.kept) legal = false;
      omitted.push(stop.id);
      continue;
    }
    stops.push({
      id: stop.id,
      startMinute: slot.start,
      endMinute: slot.end,
      durationMinutes: stop.durationMinutes,
      payPence: stop.payPence,
      driveMinutesBefore: previous ? driveMinutes : 0,
    });
    totalDrive += previous ? driveMinutes : 0;
    cursor = slot.end;
    previous = stop.id;
  }
  const totalPay = stops.reduce((sum, stop) => sum + stop.payPence, 0);
  return {
    stops,
    omitted,
    totalDriveMinutes: totalDrive,
    totalPayPence: totalPay,
    legal,
    orderKey: stops.map((stop) => stop.id).join(','),
  };
}

function better(candidate: Placement, best: Placement | null, settings: DayPlanSettings): boolean {
  if (!best) return true;
  if (candidate.legal !== best.legal) return candidate.legal;
  // Keep every job that can legally sit on the day. The aim chooses among days, not which job to drop
  // while another legal order still holds it.
  if (candidate.stops.length !== best.stops.length) return candidate.stops.length > best.stops.length;
  const candidateGap = gap(candidate.totalPayPence, settings.dayAimPence);
  const bestGap = gap(best.totalPayPence, settings.dayAimPence);
  if (candidateGap !== bestGap) return candidateGap < bestGap;
  if (candidate.totalDriveMinutes !== best.totalDriveMinutes)
    return candidate.totalDriveMinutes < best.totalDriveMinutes;
  return candidate.orderKey < best.orderKey;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  for (let index = 0; index < items.length; index++) {
    const head = items[index];
    if (head === undefined) continue;
    const rest = items.slice(0, index).concat(items.slice(index + 1));
    for (const tail of permutations(rest)) out.push([head, ...tail]);
  }
  return out;
}

function search(
  stops: readonly DayStop[],
  drive: DriveTable,
  settings: DayPlanSettings,
  requireLegal: boolean,
  shape: DayShape,
): Placement | null {
  let best: Placement | null = null;
  for (const order of permutations(stops)) {
    const placed = place(order, drive, settings, requireLegal, shape);
    if (placed && better(placed, best, settings)) best = placed;
  }
  return best;
}

function nearestOrder(stops: readonly DayStop[], drive: DriveTable): DayStop[] {
  const remaining = [...stops].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const order: DayStop[] = [];
  while (remaining.length) {
    if (!order.length) {
      const first = remaining.shift();
      if (first) order.push(first);
      continue;
    }
    const last = order[order.length - 1];
    if (!last) break;
    let bestAt = 0;
    let bestMinutes = Number.POSITIVE_INFINITY;
    for (let index = 0; index < remaining.length; index++) {
      const next = remaining[index];
      if (!next) continue;
      const minutes = drive.minutes(last.id, next.id);
      const score = minutes === null ? Number.POSITIVE_INFINITY : minutes;
      if (score < bestMinutes || (score === bestMinutes && next.id < (remaining[bestAt]?.id ?? next.id))) {
        bestMinutes = score;
        bestAt = index;
      }
    }
    const chosen = remaining.splice(bestAt, 1)[0];
    if (chosen) order.push(chosen);
  }
  return order;
}

function toPlan(placed: Placement, asked: number, settings: DayPlanSettings): DayPlan {
  const work = placed.stops.reduce((sum, stop) => sum + stop.durationMinutes, 0);
  return {
    stops: placed.stops,
    omitted: placed.omitted,
    totalPayPence: placed.totalPayPence,
    totalDriveMinutes: placed.totalDriveMinutes,
    totalWorkMinutes: work,
    aimGapPence: gap(placed.totalPayPence, settings.dayAimPence),
    withinDriveLimit: placed.legal && placed.omitted.length === 0 && placed.stops.length === asked,
  };
}

function subsets<T>(items: readonly T[]): T[][] {
  const out: T[][] = [[]];
  for (const item of items) {
    const grown = out.map((set) => [...set, item]);
    out.push(...grown);
  }
  return out;
}

/**
 * Order one day. Every job is kept when a legal order exists. A job is left out only when no order
 * can hold it inside the drive limit and the working day, and an accepted job is left out only when
 * the clock cannot hold it.
 */
export function planDay(
  stops: readonly DayStop[],
  drive: DriveTable,
  settings: DayPlanSettings = DEFAULT_DAY_PLAN_SETTINGS,
  shape: DayShape = FULL_WORKING_DAY,
): DayPlan {
  if (!stops.length)
    return toPlan(
      { stops: [], omitted: [], totalDriveMinutes: 0, totalPayPence: 0, legal: true, orderKey: '' },
      0,
      settings,
    );
  if (stops.length > EXACT_STOPS) {
    const placed = place(nearestOrder(stops, drive), drive, settings, false, shape);
    return toPlan(
      placed ?? {
        stops: [],
        omitted: stops.map((stop) => stop.id),
        totalDriveMinutes: 0,
        totalPayPence: 0,
        legal: false,
        orderKey: '',
      },
      stops.length,
      settings,
    );
  }

  const legal = search(stops, drive, settings, true, shape);
  if (legal) return toPlan(legal, stops.length, settings);

  const kept = stops.filter((stop) => stop.kept);
  const optional = stops.filter((stop) => !stop.kept);
  let best: Placement | null = null;
  for (const dropped of subsets(optional)) {
    if (dropped.length === optional.length) continue;
    const placed = search([...kept, ...dropped], drive, settings, true, shape);
    if (placed && better(placed, best, settings)) best = placed;
  }
  if (best) {
    const seen = new Set([...best.stops.map((stop) => stop.id), ...best.omitted]);
    const leftOut = stops.flatMap((stop) => (seen.has(stop.id) ? [] : [stop.id]));
    return toPlan({ ...best, omitted: [...best.omitted, ...leftOut] }, stops.length, settings);
  }

  const fallback = place(
    [...stops].sort((a, b) => (a.id < b.id ? -1 : 1)),
    drive,
    settings,
    false,
    shape,
  );
  return toPlan(
    fallback ?? {
      stops: [],
      omitted: stops.map((stop) => stop.id),
      totalDriveMinutes: 0,
      totalPayPence: 0,
      legal: false,
      orderKey: '',
    },
    stops.length,
    settings,
  );
}

/** How a job would sit on a day that already holds `existing`. An empty day is not grouped. */
export function insertionScore(
  existing: readonly DayStop[],
  candidate: DayStop,
  drive: DriveTable,
  settings: DayPlanSettings = DEFAULT_DAY_PLAN_SETTINGS,
  shape: DayShape = FULL_WORKING_DAY,
): InsertionScore {
  if (!existing.length) {
    const plan = planDay([candidate], drive, settings, shape);
    return {
      grouped: false,
      aimGapPence: plan.aimGapPence,
      addedDriveMinutes: 0,
      fits: plan.stops.some((stop) => stop.id === candidate.id),
      plan,
    };
  }
  const before = planDay(existing, drive, settings, shape);
  const plan = planDay([...existing, candidate], drive, settings, shape);
  const included = plan.stops.some((stop) => stop.id === candidate.id);
  const othersStay = existing.every((stop) => plan.stops.some((placed) => placed.id === stop.id));
  const fits = plan.withinDriveLimit && included && othersStay;
  return {
    grouped: fits,
    aimGapPence: fits ? plan.aimGapPence : gap(candidate.payPence, settings.dayAimPence),
    addedDriveMinutes: fits ? Math.max(0, plan.totalDriveMinutes - before.totalDriveMinutes) : 0,
    fits,
    plan: fits ? plan : planDay([candidate], drive, settings, shape),
  };
}

/**
 * The customer's dates: days he is already nearby first, then the day closest to the aim, then the
 * sooner day.
 */
export function orderSuggestedDays<T extends DatedDay>(
  days: readonly T[],
  settings: Pick<DayPlanSettings, 'groupedDaysFirst'> = DEFAULT_DAY_PLAN_SETTINGS,
): T[] {
  return [...days].sort((a, b) => {
    if (settings.groupedDaysFirst && a.grouped !== b.grouped) return a.grouped ? -1 : 1;
    if (a.aimGapPence !== b.aimGapPence) return a.aimGapPence - b.aimGapPence;
    return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
  });
}

/**
 * Who the job is offered to: the handyman it brings closest to the aim, then the smaller added
 * drive, then the matcher's own order.
 */
export function rankByAim<T extends HandymanFit>(fits: readonly T[]): T[] {
  return [...fits].sort((a, b) => {
    if (a.aimGapPence !== b.aimGapPence) return a.aimGapPence - b.aimGapPence;
    if (a.addedDriveMinutes !== b.addedDriveMinutes) return a.addedDriveMinutes - b.addedDriveMinutes;
    return a.matcherRank - b.matcherRank;
  });
}

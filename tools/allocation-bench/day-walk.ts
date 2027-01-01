/**
 * One handyman's day walked twice: as the diary believes it (each job takes its estimate, each drive
 * the one the day was booked with) and as it really runs (the drawn overrun, a stop at a merchant's
 * counter before a job that needs parts, the real drive with a traffic factor on it). The gap between the two is
 * what running late and an early finish are about. Nothing here reads a database or a clock.
 */
import type { SuggestedDayView } from '@handy-os/contracts';
import { ukParts, type LatLng } from '@handy-os/scheduling';

/** Weekday peaks in minutes from midnight: 07:30 to 09:30 and 16:00 to 18:30 (the plan's windows). */
export const PEAKS = [
  [450, 570],
  [960, 1110],
] as const;
export const SLOT_HOURS = { am: [540, 780], pm: [840, 1080], full_day: [540, 780] } as const;
export type WalkSlot = keyof typeof SLOT_HOURS;
/** The drive to a merchant and back to the road, before the counter's own wait. */
export const MERCHANT_DETOUR_MINUTES = 15;

export interface WalkVisit {
  jobIndex: number;
  slot: WalkSlot;
  place: LatLng;
  /** The estimate the diary holds for this day of the job. */
  minutes: number;
  /** How far past the estimate the work really runs. */
  overrun: number;
  /** Minutes kept at a merchant's counter before this job; 0 when it needs no parts. */
  counterDelay: number;
}

export interface WalkedVisit {
  visit: WalkVisit;
  /** What the diary expects: the arrival, and the end of the work. */
  scheduledArrival: number;
  scheduledEnd: number;
  /** What happens. */
  arrival: number;
  end: number;
  /** Minutes past the diary's arrival he really gets there; 0 when he is on time or early. */
  lateBy: number;
  /** Minutes before the diary's end he really finishes; 0 when he is on time or late. */
  earlyBy: number;
}

export type Leg = (from: LatLng, to: LatLng, departs: number) => number;
export type Drive = (from: LatLng, to: LatLng) => number;

/** A place as a drive's legs name it. */
export const placeKey = (place: LatLng) => `${place.latitude},${place.longitude}`;

/** A drive read from its legs, each `[from, to, minutes]` between two places named by `placeKey`. */
export function legsDrive(legs: ReadonlyArray<readonly [string, string, number]>): Drive {
  const minutes = new Map(legs.map(([from, to, value]) => [`${from}>${to}`, value]));
  return (from, to) => {
    if (placeKey(from) === placeKey(to)) return 0;
    const value = minutes.get(`${placeKey(from)}>${placeKey(to)}`);
    if (value === undefined) throw new Error(`no drive is known from ${placeKey(from)} to ${placeKey(to)}`);
    return value;
  };
}

/**
 * Walks the day's visits part by part, in booking order, each part's first visit expected as the part
 * opens and each later one as the drive from the one before allows.
 */
export function walkDay(home: LatLng, visits: readonly WalkVisit[], drive: Drive, leg: Leg = drive) {
  const ordered = [...visits].sort(
    (a, b) => SLOT_HOURS[a.slot][0] - SLOT_HOURS[b.slot][0] || a.jobIndex - b.jobIndex,
  );
  let driven = 0;
  let late = 0;
  let at = home;
  // The day starts in time to reach the first visit as its part of the day opens.
  let scheduled = SLOT_HOURS[ordered[0]!.slot][0] - drive(home, ordered[0]!.place);
  let real = scheduled;
  const walked: WalkedVisit[] = [];
  for (const visit of ordered) {
    const [opens, closes] = SLOT_HOURS[visit.slot];
    const scheduledArrival = Math.max(scheduled + drive(at, visit.place), opens);
    const scheduledEnd = scheduledArrival + visit.minutes;
    const stop = visit.counterDelay > 0 ? visit.counterDelay + MERCHANT_DETOUR_MINUTES : 0;
    const minutes = leg(at, visit.place, real + stop);
    const arrival = Math.max(real + stop + minutes, opens);
    const end = arrival + visit.minutes * visit.overrun;
    driven += minutes;
    if (arrival > closes) late += 1;
    walked.push({
      visit,
      scheduledArrival,
      scheduledEnd,
      arrival,
      end,
      lateBy: Math.max(0, arrival - scheduledArrival),
      earlyBy: Math.max(0, scheduledEnd - end),
    });
    scheduled = scheduledEnd;
    real = end;
    at = visit.place;
  }
  driven += leg(at, home, real);
  return { driven, late, walked };
}

/** One stop of the handyman's Day, as the app returned it. */
export interface PlannedStop {
  /** The month's job at this stop; null for a stop that is none of its jobs. */
  jobIndex: number | null;
  /** When the Day starts the work, in minutes from midnight on the UK wall clock. */
  startMinute: number;
  durationMinutes: number;
  /** The Day's drive from the stop before; 0 for the first, as the Day holds no drive from home. */
  driveMinutesBefore: number;
}

/** A handyman's Day as the app returned it: its day, and its stops in its own order. */
export interface CapturedDay {
  day: string;
  stops: PlannedStop[];
}

/** The Day the app returned (`handymanDay`), kept stop for stop: nothing reordered and nothing retimed. */
export function captureDay(
  view: Pick<SuggestedDayView, 'day' | 'stops'>,
  jobIndexOf: (jobId: string) => number | undefined,
): CapturedDay {
  return {
    day: view.day,
    stops: view.stops.map((stop) => {
      const at = new Date(stop.startAt);
      const wall = ukParts(at);
      return {
        jobIndex: (stop.jobId === null ? undefined : jobIndexOf(stop.jobId)) ?? null,
        // UK offsets are whole hours, so the part of a minute past it is the same on either clock.
        startMinute: wall.hour * 60 + wall.minute + (at.getTime() % 60_000) / 60_000,
        durationMinutes: stop.durationMinutes,
        driveMinutesBefore: stop.driveMinutesBefore,
      };
    }),
  };
}

/**
 * The Day's stops when they are exactly the day's visits, each once. Null when the Day showed the day
 * only in part, held a stop that is not one of its visits, or was never shown: such a day is walked in
 * booking order (`walkDay`) and is never counted as planned.
 */
export function planFor(
  captured: CapturedDay | undefined,
  visits: readonly { jobIndex: number }[],
): PlannedStop[] | null {
  if (!captured) return null;
  const shown = captured.stops.map((stop) => stop.jobIndex);
  const worked = new Set(visits.map((visit) => visit.jobIndex));
  if (shown.length !== visits.length || worked.size !== visits.length || new Set(shown).size !== shown.length)
    return null;
  return shown.every((index) => index !== null && worked.has(index)) ? captured.stops : null;
}

/**
 * Walks a day as the app's Day planned it (`planFor`): its stops in its order, each expected at the
 * Day's own start for the Day's own minutes. The handyman sets off for each stop when the Day says to
 * leave, its start less its drive before (`homeDrive` for the first, the one drive the Day does not
 * hold), or when the visit before really ends if that is later. So a real drive longer than the Day's
 * shows as a late arrival, and no visit starts before the Day's time for it.
 */
export function walkPlan(
  home: LatLng,
  visits: readonly WalkVisit[],
  stops: readonly PlannedStop[],
  homeDrive: number,
  leg: Leg,
) {
  const byIndex = new Map(visits.map((visit) => [visit.jobIndex, visit]));
  let driven = 0;
  let late = 0;
  let at = home;
  let free = -Infinity;
  const walked: WalkedVisit[] = [];
  for (const [position, stop] of stops.entries()) {
    const visit = stop.jobIndex === null ? undefined : byIndex.get(stop.jobIndex);
    if (!visit) throw new Error(`the Day's stop for job ${stop.jobIndex} is not one of the day's visits`);
    const real = Math.max(free, stop.startMinute - (position === 0 ? homeDrive : stop.driveMinutesBefore));
    const counter = visit.counterDelay > 0 ? visit.counterDelay + MERCHANT_DETOUR_MINUTES : 0;
    const minutes = leg(at, visit.place, real + counter);
    const arrival = Math.max(real + counter + minutes, stop.startMinute);
    const end = arrival + visit.minutes * visit.overrun;
    const scheduledEnd = stop.startMinute + stop.durationMinutes;
    driven += minutes;
    if (arrival > SLOT_HOURS[visit.slot][1]) late += 1;
    walked.push({
      visit,
      scheduledArrival: stop.startMinute,
      scheduledEnd,
      arrival,
      end,
      lateBy: Math.max(0, arrival - stop.startMinute),
      earlyBy: Math.max(0, scheduledEnd - end),
    });
    free = end;
    at = visit.place;
  }
  driven += leg(at, home, free);
  return { driven, late, walked };
}

/** How a day is believed to run: on `planned` in booking order, or as the app's Day planned it. */
export interface DayBelief {
  planned: Drive;
  stops?: readonly PlannedStop[] | null;
}

/** Walks a day as it is believed to run (`DayBelief`) against `leg`, its real drives. */
export function walkBelieved(home: LatLng, visits: readonly WalkVisit[], belief: DayBelief, leg: Leg) {
  if (!belief.stops) return walkDay(home, visits, belief.planned, leg);
  const first = visits.find((visit) => visit.jobIndex === belief.stops![0]!.jobIndex)!;
  return walkPlan(home, visits, belief.stops, belief.planned(home, first.place), leg);
}

/**
 * One handyman's day walked twice: as the diary believes it (each job takes its estimate, each drive
 * the one the day was booked with) and as it really runs (the drawn overrun, a stop at a merchant's
 * counter before a job that needs parts, the real drive with a traffic factor on it). The gap between the two is
 * what running late and an early finish are about. Nothing here reads a database or a clock.
 */
import type { LatLng } from '@handy-os/scheduling';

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
 * Walks the day's visits part by part. `order` is the app's own visit order, as job indexes, when the
 * day is walked as the app plans it: within a part, a visit it shows goes in its place, and one it
 * does not goes after those it does. Without it, a part's visits go in booking order.
 */
export function walkDay(
  home: LatLng,
  visits: readonly WalkVisit[],
  drive: Drive,
  leg: Leg = drive,
  order?: readonly number[],
) {
  const position = (visit: WalkVisit) => {
    const at = order ? order.indexOf(visit.jobIndex) : -1;
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const ordered = [...visits].sort(
    (a, b) =>
      SLOT_HOURS[a.slot][0] - SLOT_HOURS[b.slot][0] || position(a) - position(b) || a.jobIndex - b.jobIndex,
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

/**
 * A played month's scores, as arithmetic over what ended in the diary. Nothing here reads a database
 * or a clock, so a traffic factor is applied afterwards: it changes what a day takes, not what was
 * booked, because today's rules do not see traffic.
 */
import type { LatLng } from '@handy-os/scheduling';
import { addDays, weekdayOf } from './scenario';

export const DAY_AIM_PENCE = 20_000;
export const TRAFFIC_FACTORS = [1, 1.3, 1.6] as const;
/** Weekdays, in minutes from midnight: 07:30 to 09:30 and 16:00 to 18:30 (the plan's windows). */
const PEAKS = [
  [450, 570],
  [960, 1110],
] as const;
const SLOT_HOURS = { am: [540, 780], pm: [840, 1080], full_day: [540, 780] } as const;

export interface Visit {
  handyman: string;
  day: string;
  slot: keyof typeof SLOT_HOURS;
  place: LatLng;
  /** The estimate this day holds, and how far past it the work really runs. */
  minutes: number;
  overrun: number;
  /** The handyman's pay for this day of the job, its date premium included. */
  payPence: number;
  /** This day's share of the route band the booking charged, as he keeps it: net of its VAT. */
  premiumPence: number;
  jobIndex: number;
}

export interface Outcome {
  /** Every enquiry that arrived. */
  enquiries: number;
  booked: number;
  /** `category district`, once for each job no handyman fits. */
  nobodyCouldTake: string[];
  /** `category district`, once for each price held for Ben under the contribution floor: she is sent none. */
  heldForBen: string[];
  /** Quoted, and the page offered nothing in the customer's window. */
  noDayInWindow: number;
  /** Paid, and nobody holds it at the end. */
  paidWithoutHandyman: number;
  /** Days from the quote to the first date offered, one per job that was offered a date. */
  daysToFirstDate: number[];
  /** Bookings moved to another day after a handyman fell ill, and at the customer's asking. */
  movedAfterSickness: number;
  movedByCustomer: number;
  handedBackLate: number;
  /** Things the app refused or failed that the bench expected to work. */
  problems: string[];
  visits: Visit[];
  homes: Record<string, LatLng>;
}

export interface Scores {
  jobsBooked: number;
  nobodyCouldTake: number;
  heldForBen: number;
  noDayInWindow: number;
  paidWithoutHandyman: number;
  daysToFirstDate: number | null;
  poundsPerHandymanDay: number | null;
  daysUnderAim: number;
  loneVisits: number;
  loneVisitPremiumPounds: number;
  movedAfterSickness: number;
  movedByCustomer: number;
  handedBackLate: number;
  jobsPerHandymanLowest: number;
  jobsPerHandymanHighest: number;
  lowestWeeklyPayPounds: number;
  [atFactor: `driveMinutesPerJob@${number}`]: number | null;
  [arrivalsAtFactor: `lateArrivals@${number}`]: number;
}

export type Drive = (from: LatLng, to: LatLng) => number;

/** One handyman's day driven in booking order: its drive, and the arrivals past the part told. */
export function driveDay(home: LatLng, visits: readonly Visit[], factor: number, drive: Drive) {
  const ordered = [...visits].sort(
    (a, b) => SLOT_HOURS[a.slot][0] - SLOT_HOURS[b.slot][0] || a.jobIndex - b.jobIndex,
  );
  const weekday = ![0, 6].includes(weekdayOf(ordered[0]!.day));
  const leg = (from: LatLng, to: LatLng, departs: number) =>
    drive(from, to) * (weekday && PEAKS.some(([a, b]) => departs >= a && departs < b) ? factor : 1);
  let driven = 0;
  let late = 0;
  let at = home;
  // The day starts in time to reach the first visit as its part of the day opens.
  let free = SLOT_HOURS[ordered[0]!.slot][0] - drive(home, ordered[0]!.place);
  for (const visit of ordered) {
    const [opens, closes] = SLOT_HOURS[visit.slot];
    const minutes = leg(at, visit.place, free);
    const arrives = Math.max(free + minutes, opens);
    driven += minutes;
    if (arrives > closes) late += 1;
    free = arrives + visit.minutes * visit.overrun;
    at = visit.place;
  }
  driven += leg(at, home, free);
  return { driven, late };
}

const mean = (values: readonly number[]): number | null =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const round = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);

export function score(outcome: Outcome, period: { start: string; weeks: number }, drive: Drive): Scores {
  const days = new Map<string, Visit[]>();
  for (const visit of outcome.visits) {
    const key = `${visit.handyman}\n${visit.day}`;
    days.set(key, [...(days.get(key) ?? []), visit]);
  }
  const pay = [...days.values()].map((visits) => visits.reduce((sum, v) => sum + v.payPence, 0));
  const lone = [...days.values()].filter((visits) => visits.length === 1);
  const jobsEach = Object.keys(outcome.homes).map(
    (name) => new Set(outcome.visits.filter((v) => v.handyman === name).map((v) => v.jobIndex)).size,
  );
  // Weeks run to the last visit, so work booked past the month still counts against a week.
  const last =
    outcome.visits
      .map((v) => v.day)
      .sort()
      .at(-1) ?? period.start;
  let weeks = period.weeks;
  while (addDays(period.start, weeks * 7) <= last) weeks += 1;
  const weekly = Object.keys(outcome.homes).map(
    (name) => outcome.visits.filter((v) => v.handyman === name).reduce((s, v) => s + v.payPence, 0) / weeks,
  );
  const jobsDriven = new Set(outcome.visits.map((v) => v.jobIndex)).size;
  const traffic: Record<string, number | null> = {};
  for (const factor of TRAFFIC_FACTORS) {
    const driven = [...days.values()].map((visits) =>
      driveDay(outcome.homes[visits[0]!.handyman]!, visits, factor, drive),
    );
    traffic[`driveMinutesPerJob@${factor}`] = jobsDriven
      ? round(driven.reduce((sum, d) => sum + d.driven, 0) / jobsDriven)
      : null;
    traffic[`lateArrivals@${factor}`] = driven.reduce((sum, d) => sum + d.late, 0);
  }
  const pounds = mean(pay);
  return {
    jobsBooked: outcome.booked,
    nobodyCouldTake: outcome.nobodyCouldTake.length,
    heldForBen: outcome.heldForBen.length,
    noDayInWindow: outcome.noDayInWindow,
    paidWithoutHandyman: outcome.paidWithoutHandyman,
    daysToFirstDate: round(mean(outcome.daysToFirstDate)),
    poundsPerHandymanDay: round(pounds === null ? null : pounds / 100),
    daysUnderAim: pay.filter((p) => p < DAY_AIM_PENCE).length,
    loneVisits: lone.length,
    loneVisitPremiumPounds: round(lone.reduce((sum, [v]) => sum + v!.premiumPence, 0) / 100)!,
    movedAfterSickness: outcome.movedAfterSickness,
    movedByCustomer: outcome.movedByCustomer,
    handedBackLate: outcome.handedBackLate,
    jobsPerHandymanLowest: Math.min(...jobsEach),
    jobsPerHandymanHighest: Math.max(...jobsEach),
    lowestWeeklyPayPounds: round(Math.min(...weekly) / 100)!,
    ...traffic,
  } as Scores;
}

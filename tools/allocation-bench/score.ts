/**
 * A played month's scores, as arithmetic over what ended in the diary. Nothing here reads a database
 * or a clock, so a traffic factor is applied afterwards: it changes what a day takes, not what was
 * booked, because today's rules do not see traffic. A day is believed on the drive it was booked with
 * and driven on the real one (`ScoreDrives`); with no road table the two are the same estimate, and
 * with one each day is believed as the app itself planned it (`Itinerary`).
 */
import type { LatLng } from '@handy-os/scheduling';
import {
  legsDrive,
  PEAKS,
  SLOT_HOURS,
  walkBelieved,
  type DayBelief,
  type Drive,
  type PlannedStop,
  type WalkSlot,
} from './day-walk';
import type { MoneyReadout } from './readout';
import type { RoadBackedCall } from './road-quote';
import { addDays, weekdayOf } from './scenario';

export const DAY_AIM_PENCE = 20_000;
/** A handyman who is this many minutes behind the diary is one the app can only tell by his tap. */
export const LATE_REPORT_MINUTES = 15;
/** His day ends at 18:00. */
const DAY_ENDS = 1080;
export const TRAFFIC_FACTORS = [1, 1.3, 1.6] as const;
export interface Visit {
  handyman: string;
  day: string;
  slot: WalkSlot;
  place: LatLng;
  /** The estimate this day holds, and how far past it the work really runs. */
  minutes: number;
  overrun: number;
  /** Minutes kept at a merchant's counter before this visit; 0 when it needs no parts. */
  counterDelay: number;
  /** The handyman's pay for this day of the job, its date premium included. */
  payPence: number;
  /** This day's share of the route band the booking charged, as he keeps it: net of its VAT. */
  premiumPence: number;
  /** This day's share of Handy's top-up of a lone Let us pick visit: part of `payPence`, read from live agreed pay. */
  topUpPence?: number;
  jobIndex: number;
}

/**
 * What the same-day asks and the day's changes did, counted as they were played. A job index names a
 * customer; `Scores` turns these into the numbers the engine is judged on.
 */
export interface DayChanges {
  /** Asked for today, or for Priority's soonest day, and what came of it. */
  sameDayAsked: number;
  sameDaySold: number;
  /** A reschedule's new hold that nobody confirmed, and those after which the original stood alone. */
  lapsedReschedules: number;
  originalKept: number;
  /** Date changes confirmed with no fee, and with one. */
  feeFreeMoves: number;
  paidMoves: number;
  /** A booking whose day an illness shut kept its day with another handyman. */
  qualifiedCoverUsed: number;
  sickTodayCovered: number;
  sickTodayMoved: number;
  sickTodayTold: number;
  benMoves: number;
  extraHeldForBen: number;
  extraNoDay: number;
  extraSameDay: number;
  extraReturnVisits: number;
  extraWaitDays: number[];
  extraWindowsBroken: number;
  extraRetimed: number;
  routeBandsPence: number;
  flexibleSavingsPence: number;
  /** Visits that ended well before the diary said, in the world; whether or not anyone used the time. */
  earlyFinishes: number;
  gapsOffered: number;
  gapsFilled: number;
  gapFilledJobs: number[];
  /** Running late, said by the handyman: the jobs, and the messages the customers were sent for them. */
  tappedJobs: number[];
  /** The minutes late each tap told, in the order made. */
  tappedMinutes: number[];
  arrivalUpdatesSent: number;
  cancelledByBen: number;
  /** Cancels whose refund the provider did not confirm: the card stays on Ben's list. */
  cancelRefundsOnList: number;
  duplicateCharges: number;
  doubleHolds: number;
  /** Bookings whose day or part changed with no word from the customer: the jobs that did, and which were told. */
  changes: Array<{
    jobIndex: number;
    at: number;
    cause: Cause;
    dayChanged: boolean;
    to: { day: string; slot: string };
    told: boolean;
  }>;
  /** What the customer was promised against what Work, Feed and Day show of it. */
  promiseMismatches: number;
}
export type Cause = 'system' | 'customer' | 'illness';

export const noChanges = (): DayChanges => ({
  sameDayAsked: 0,
  sameDaySold: 0,
  lapsedReschedules: 0,
  originalKept: 0,
  feeFreeMoves: 0,
  paidMoves: 0,
  qualifiedCoverUsed: 0,
  sickTodayCovered: 0,
  sickTodayMoved: 0,
  sickTodayTold: 0,
  benMoves: 0,
  extraHeldForBen: 0,
  extraNoDay: 0,
  extraSameDay: 0,
  extraReturnVisits: 0,
  extraWaitDays: [],
  extraWindowsBroken: 0,
  extraRetimed: 0,
  routeBandsPence: 0,
  flexibleSavingsPence: 0,
  earlyFinishes: 0,
  gapsOffered: 0,
  gapsFilled: 0,
  gapFilledJobs: [],
  tappedJobs: [],
  tappedMinutes: [],
  arrivalUpdatesSent: 0,
  cancelledByBen: 0,
  cancelRefundsOnList: 0,
  duplicateCharges: 0,
  doubleHolds: 0,
  changes: [],
  promiseMismatches: 0,
});

/** One handyman's day as the app itself plans it, read while the month played on a road table. */
export interface Itinerary {
  /**
   * The handyman's Day for this day as the app returned it (`planFor`); null when it never showed this
   * day, showed it only in part, or held other stops.
   */
  stops: PlannedStop[] | null;
  /** `[from, to, minutes]` between the handyman's home and the visits' places (`placeKey`), from the app's own drive reader. */
  legs: Array<[string, string, number]>;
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
  /** Jobs paid for that nobody holds at the end. */
  unplacedJobs: number[];
  changes: DayChanges;
  visits: Visit[];
  homes: Record<string, LatLng>;
  /** Each placed job's money at the end, by its index: what the customer settled and its live agreed pay. */
  readouts: Record<number, MoneyReadout>;
  /** Each handyman's day as the app planned it, by `handyman\nday`; none with no road table. */
  itineraries: Record<string, Itinerary>;
  /** The quote tools' tier reads (`suggest_slots`) that offered a day VROOM placed. */
  vroomReads: number;
  /**
   * A diagnostic, unverified: of those reads, the ones whose every VROOM call looks fed by its own
   * table request (`roadBackedRead`), by job index and tier with each call's drives and answer. It
   * claims nothing about the prices and stops nothing.
   */
  unverifiedRoadTraces: Array<{ job: number; tier: string; calls: RoadBackedCall[] }>;
}

/** The known route-band floor failure is a real worker outcome, not a playback refusal. */
export const flexRefreshFailed = (problem: string): boolean =>
  problem.startsWith(
    'queued quote.refresh_flex failed for good: QuoteEconomicsError: Quote economics exception: contribution_floor',
  );

export interface Scores {
  flexRefreshFailures: number;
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
  /** What Handy topped lone Let us pick visits up by, in pounds, from live agreed pay. */
  loneTopUpsPounds: number;
  movedAfterSickness: number;
  movedByCustomer: number;
  handedBackLate: number;
  jobsPerHandymanLowest: number;
  jobsPerHandymanHighest: number;
  lowestWeeklyPayPounds: number;
  sameDayAsked: number;
  sameDaySold: number;
  sameDayTurnedAway: number;
  paidPromisesBroken: number;
  arrivalUpdatesSent: number;
  lateUnannounced: number;
  feeFreeMoves: number;
  paidMoves: number;
  qualifiedCoverUsed: number;
  sickTodayCovered: number;
  sickTodayMoved: number;
  sickTodayTold: number;
  benMoves: number;
  extraHeldForBen: number;
  extraNoDay: number;
  extraSameDay: number;
  extraReturnVisits: number;
  daysToExtraVisit: number | null;
  extraLaterRetimed: number;
  extraWindowsBroken: number;
  routeBandsPounds: number;
  flexibleSavingsPounds: number;
  jobsOnQuietDaysShare: number | null;
  earlyFinishes: number;
  gapsOffered: number;
  gapsFilled: number;
  unsafeGapFills: number;
  lapsedReschedules: number;
  originalKeptOnLapse: number;
  duplicateCharges: number;
  silentMoves: number;
  doubleHolds: number;
  promiseMismatches: number;
  cancelledByBen: number;
  [atFactor: `driveMinutesPerJob@${number}`]: number | null;
  [arrivalsAtFactor: `lateArrivals@${number}`]: number;
}

export type { Drive } from './day-walk';

/**
 * What a month's days are believed to take (`planned`) and really take before traffic (`real`).
 * `planned` is null when every day is believed as its itinerary says.
 */
export interface ScoreDrives {
  planned: Drive | null;
  real: Drive;
}

/** One handyman's day driven as it is believed to run: its real drive, and the arrivals past the part told. */
export function driveDay(
  home: LatLng,
  visits: readonly Visit[],
  factor: number,
  real: Drive,
  belief: DayBelief,
) {
  const weekday = ![0, 6].includes(weekdayOf(visits[0]!.day));
  const { driven, late } = walkBelieved(
    home,
    visits,
    belief,
    (from, to, departs) =>
      real(from, to) * (weekday && PEAKS.some(([a, b]) => departs >= a && departs < b) ? factor : 1),
  );
  return { driven, late };
}

const mean = (values: readonly number[]): number | null =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const round = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);

export function score(
  outcome: Outcome,
  period: { start: string; weeks: number },
  drives: ScoreDrives,
): Scores {
  const days = new Map<string, Visit[]>();
  for (const visit of outcome.visits) {
    const key = `${visit.handyman}\n${visit.day}`;
    days.set(key, [...(days.get(key) ?? []), visit]);
  }
  const beliefs = new Map(
    [...days.keys()].map((key): [string, DayBelief] => {
      const plan = outcome.itineraries[key];
      if (plan) return [key, { planned: legsDrive(plan.legs), stops: plan.stops }];
      if (!drives.planned)
        throw new Error(`the day ${key.replace('\n', ' ')} has no itinerary to be believed on`);
      return [key, { planned: drives.planned }];
    }),
  );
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
    const driven = [...days].map(([key, visits]) =>
      driveDay(outcome.homes[visits[0]!.handyman]!, visits, factor, drives.real, beliefs.get(key)!),
    );
    traffic[`driveMinutesPerJob@${factor}`] = jobsDriven
      ? round(driven.reduce((sum, d) => sum + d.driven, 0) / jobsDriven)
      : null;
    traffic[`lateArrivals@${factor}`] = driven.reduce((sum, d) => sum + d.late, 0);
  }
  const pounds = mean(pay);
  const changes = outcome.changes;
  // The real day at no traffic: where a customer is kept waiting past the part told, or he runs late.
  const walked = [...days].flatMap(([key, visits]) => {
    const belief = beliefs.get(key)!;
    return walkBelieved(outcome.homes[visits[0]!.handyman]!, visits, belief, drives.real).walked;
  });
  const lateJobs = new Set(
    walked.filter((w) => w.arrival > SLOT_HOURS[w.visit.slot][1]).map((w) => w.visit.jobIndex),
  );
  const unannounced = walked.filter(
    (w) => w.lateBy >= LATE_REPORT_MINUTES && !changes.tappedJobs.includes(w.visit.jobIndex),
  );
  const unsafe = walked.filter(
    (w) =>
      changes.gapFilledJobs.includes(w.visit.jobIndex) &&
      (w.arrival > SLOT_HOURS[w.visit.slot][1] || w.end > DAY_ENDS),
  );
  // A customer moved by Handy keeps what she was promised only if she was told: a day or part changed
  // with no word from her is a promise broken, and any change nobody told her of is a silent move.
  const broken = new Set<number>([
    ...outcome.unplacedJobs,
    ...lateJobs,
    ...changes.changes.filter((c) => c.cause !== 'customer' && c.dayChanged).map((c) => c.jobIndex),
  ]);
  return {
    flexRefreshFailures: outcome.problems.filter(flexRefreshFailed).length,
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
    loneTopUpsPounds: round(outcome.visits.reduce((sum, v) => sum + (v.topUpPence ?? 0), 0) / 100)!,
    movedAfterSickness: outcome.movedAfterSickness,
    movedByCustomer: outcome.movedByCustomer,
    handedBackLate: outcome.handedBackLate,
    jobsPerHandymanLowest: Math.min(...jobsEach),
    jobsPerHandymanHighest: Math.max(...jobsEach),
    lowestWeeklyPayPounds: round(Math.min(...weekly) / 100)!,
    sameDayAsked: changes.sameDayAsked,
    sameDaySold: changes.sameDaySold,
    sameDayTurnedAway: changes.sameDayAsked - changes.sameDaySold,
    paidPromisesBroken: broken.size,
    arrivalUpdatesSent: changes.arrivalUpdatesSent,
    lateUnannounced: unannounced.length,
    feeFreeMoves: changes.feeFreeMoves,
    paidMoves: changes.paidMoves,
    qualifiedCoverUsed: changes.qualifiedCoverUsed,
    sickTodayCovered: changes.sickTodayCovered,
    sickTodayMoved: changes.sickTodayMoved,
    sickTodayTold: changes.sickTodayTold,
    benMoves: changes.benMoves,
    extraHeldForBen: changes.extraHeldForBen,
    extraNoDay: changes.extraNoDay,
    extraSameDay: changes.extraSameDay,
    extraReturnVisits: changes.extraReturnVisits,
    daysToExtraVisit: round(mean(changes.extraWaitDays)),
    extraLaterRetimed: changes.extraRetimed,
    routeBandsPounds: round(changes.routeBandsPence / 100)!,
    flexibleSavingsPounds: round(changes.flexibleSavingsPence / 100)!,
    jobsOnQuietDaysShare: jobsDriven
      ? Math.round((10_000 * new Set(lone.flat().map((visit) => visit.jobIndex)).size) / jobsDriven) / 10_000
      : null,
    extraWindowsBroken: changes.extraWindowsBroken,
    earlyFinishes: changes.earlyFinishes,
    gapsOffered: changes.gapsOffered,
    gapsFilled: changes.gapsFilled,
    unsafeGapFills: unsafe.length,
    lapsedReschedules: changes.lapsedReschedules,
    originalKeptOnLapse: changes.originalKept,
    duplicateCharges: changes.duplicateCharges,
    silentMoves: changes.changes.filter((c) => c.cause === 'system' && !c.told).length,
    doubleHolds: changes.doubleHolds,
    promiseMismatches: changes.promiseMismatches,
    cancelledByBen: changes.cancelledByBen,
    ...traffic,
  } as Scores;
}

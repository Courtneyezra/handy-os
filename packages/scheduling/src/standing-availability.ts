/**
 * The standing week: the one place that decides whether a handyman's weekly pattern may be offered,
 * and what a hand-typed day does to it. Lifted from handyservices-app
 * (`server/lib/standing-availability.ts`), where it was written after the picker went empty on
 * 19 September 2026. Two rules carry the weight:
 *
 *   1. A PATTERN THAT IS WRONG SELLS A DAY NOBODY CAN WORK, and that reaches a customer who is then
 *      let down. Nothing in the data can tell a right pattern from a wrong one; only a person can
 *      vouch for it. So a day is offered only when it is active AND somebody confirmed it: who, and
 *      when. Every edit of a day is a confirmation by whoever made it, so a stale vouch can never
 *      ride under a fresh edit.
 *
 *   2. A VOUCH LAPSES. A day is offered only while its confirmation is recent (the business's
 *      `availability.vouch_days`): prices go to customers with nobody checking them, so an old week
 *      may not sell a day. A hand-typed day is a statement about that date and does not lapse.
 *
 * Pure: no database, no clock of its own.
 */
import { daytimeHours } from '@handy-os/domain';
import type { DayWindow } from './slot-times';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days a confirmation opens a standing day for, unless the business says otherwise. */
export const DEFAULT_VOUCH_DAYS = 14;

/** When the week is read, and for how many days a confirmation lasts. */
export interface VouchClock {
  now: Date;
  /** Null reads the week as it was vouched, whatever its age: for work already sold on it. */
  vouchDays: number | null;
}

/** One weekday of a standing week: the fields the rules read. */
export interface StandingDayRow {
  dayOfWeek: number | null;
  startTime: string | null;
  endTime: string | null;
  isActive: boolean;
  evening?: boolean;
  confirmedBy: string | null;
  confirmedAt: Date | string | null;
}

/** Whether the handyman is still working with the business. Unknown is treated as still engaged. */
export interface StandingHolder {
  engaged?: boolean | null;
}

export type StandingRefusal =
  /** The day is switched off. */
  | 'day_inactive'
  /** Active, but nobody vouched for it: never offered. */
  | 'not_confirmed'
  /** Vouched for, but too long ago. */
  | 'lapsed'
  /** The handyman no longer works with the business. */
  | 'contractor_retired';

export interface StandingDayVerdict {
  publishable: boolean;
  refusal?: StandingRefusal;
  /** The daytime hours it opens. Absent on a weekday that opens its evening alone. */
  window?: DayWindow;
  /** Whether it opens its evening. */
  evening?: boolean;
}

const asDate = (v: Date | string | null | undefined): Date | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
};

/** Whether one weekday of a standing week may be offered. */
export function standingDayPublishable(
  row: StandingDayRow,
  holder: StandingHolder | undefined,
  clock: VouchClock,
): StandingDayVerdict {
  if (holder?.engaged === false) return { publishable: false, refusal: 'contractor_retired' };
  if (!row.isActive && !row.evening) return { publishable: false, refusal: 'day_inactive' };
  // A named person, at a known time. Both, or it is not offered.
  const confirmedAt = asDate(row.confirmedAt);
  if (!row.confirmedBy || !confirmedAt) return { publishable: false, refusal: 'not_confirmed' };
  if (clock.vouchDays !== null && clock.now.getTime() - confirmedAt.getTime() > clock.vouchDays * DAY_MS)
    return { publishable: false, refusal: 'lapsed' };
  const window = row.isActive
    ? daytimeHours({ startTime: row.startTime, endTime: row.endTime }, Boolean(row.evening))
    : null;
  return { publishable: true, ...(window ? { window } : {}), evening: Boolean(row.evening) };
}

/** The state of a standing week, for the people who keep it honest. */
export type StandingWeekState =
  /** At least one confirmed active day: days can be offered. */
  | 'published'
  /** Days were vouched for, and every confirmation has lapsed: nothing is offered. */
  | 'lapsed'
  /** Active days exist but nobody vouched for them: nothing is offered. */
  | 'unconfirmed'
  /** Rows exist and every one is inactive. */
  | 'switched_off'
  /** No rows at all. */
  | 'never_published'
  /** The handyman no longer works with the business. */
  | 'retired';

export interface StandingWeek {
  state: StandingWeekState;
  /** Weekday (0 is Sunday) to the daytime window it opens. Only publishable days appear. */
  publishableDays: Map<number, DayWindow>;
  /** The weekdays whose evening is on and publishable. */
  publishableEvenings: Set<number>;
  /** The oldest confirmation among publishable days: the age of the weakest vouch. */
  oldestConfirmedAt: Date | null;
  /** The age of that confirmation in whole days; null when nothing is published. */
  ageDays: number | null;
  /** Weekdays that are on and vouched for, but shut because the confirmation lapsed. */
  lapsedDays: number[];
  /** The most recent vouch on any row, inactive ones included: who last touched this week. */
  lastConfirmedBy: string | null;
  lastConfirmedAt: Date | null;
}

/** Read a whole standing week: what may be offered, and what to report. */
export function readStandingWeek(
  rows: readonly StandingDayRow[],
  holder: StandingHolder | undefined,
  clock: VouchClock,
): StandingWeek {
  const publishableDays = new Map<number, DayWindow>();
  const publishableEvenings = new Set<number>();
  let oldestConfirmedAt: Date | null = null;
  let lastConfirmedAt: Date | null = null;
  let lastConfirmedBy: string | null = null;
  let anyActive = false;
  const lapsedDays: number[] = [];

  for (const row of rows) {
    const confirmedAt = asDate(row.confirmedAt);
    if (confirmedAt && (!lastConfirmedAt || confirmedAt > lastConfirmedAt)) {
      lastConfirmedAt = confirmedAt;
      lastConfirmedBy = row.confirmedBy ?? null;
    }
    if (row.isActive || row.evening) anyActive = true;
    if (row.dayOfWeek === null || row.dayOfWeek === undefined) continue;
    const verdict = standingDayPublishable(row, holder, clock);
    if (verdict.refusal === 'lapsed') lapsedDays.push(row.dayOfWeek);
    if (!verdict.publishable) continue;
    if (verdict.window) publishableDays.set(row.dayOfWeek, verdict.window);
    if (verdict.evening) publishableEvenings.add(row.dayOfWeek);
    if (confirmedAt && (!oldestConfirmedAt || confirmedAt < oldestConfirmedAt))
      oldestConfirmedAt = confirmedAt;
  }

  const state: StandingWeekState =
    holder?.engaged === false
      ? 'retired'
      : publishableDays.size + publishableEvenings.size > 0
        ? 'published'
        : rows.length === 0
          ? 'never_published'
          : lapsedDays.length > 0
            ? 'lapsed'
            : anyActive
              ? 'unconfirmed'
              : 'switched_off';

  const ageDays = oldestConfirmedAt
    ? Math.floor((clock.now.getTime() - oldestConfirmedAt.getTime()) / DAY_MS)
    : null;

  return {
    state,
    publishableDays,
    publishableEvenings,
    oldestConfirmedAt,
    ageDays,
    lapsedDays: holder?.engaged === false ? [] : lapsedDays.sort((a, b) => a - b),
    lastConfirmedBy,
    lastConfirmedAt,
  };
}

/** Where a day's offer came from. */
export type DayBasis =
  /** A hand-typed day says no: final, with no fall-through to the pattern. */
  | 'holiday'
  /** A hand-typed day says yes. */
  | 'typed_day'
  /** No hand-typed day; the published standing week opens it. */
  | 'standing_pattern'
  /** Neither path opens it. */
  | 'nothing';

export interface DayOffer {
  /** Whether this path opens the day at all. The caller still applies its slot and time rules. */
  offered: boolean;
  basis: DayBasis;
  /** The window the winning path opens. Absent when the day is not offered. */
  window?: DayWindow;
}

/** One hand-typed day: the fields the rules read. */
export interface TypedDay {
  isAvailable: boolean;
  evening?: boolean;
  startTime: string | null;
  endTime: string | null;
}

/**
 * The precedence of a day's daytime, in one place (the evening follows the same winning path, in
 * `capacity.ts`): A HAND-TYPED DAY ALWAYS WINS, INCLUDING WHEN IT SAYS NO. A holiday
 * is a typed day that says no, and it removes a day the standing week offers; it does not fall
 * through to the pattern.
 */
export function offerForDay(input: { typed?: TypedDay | null; standing?: DayWindow | null }): DayOffer {
  const { typed, standing } = input;
  if (typed) {
    if (!typed.isAvailable) return { offered: false, basis: 'holiday' };
    return {
      offered: true,
      basis: 'typed_day',
      window: { startTime: typed.startTime, endTime: typed.endTime },
    };
  }
  if (standing) return { offered: true, basis: 'standing_pattern', window: standing };
  return { offered: false, basis: 'nothing' };
}

/**
 * What one day of one handyman's diary can take: the rules of the one availability resolver, with
 * no database. `resolver.ts` loads the facts and calls this; nothing else decides a day.
 *
 * The precedence, lifted from the picker read of handyservices-app (`server/quote-availability.ts`),
 * the only one of its ten availability computations that applied every rule:
 *
 *   1. a day already gone offers nothing, and today's halves shut at their cut-off hours;
 *   2. a handyman who no longer works with the business offers nothing;
 *   3. a blocked date offers nothing, whoever is free;
 *   4. a hand-typed day wins, including when it says no (`offerForDay`);
 *   5. a bank holiday shuts a day only the standing week would have opened: he works one by typing
 *      the day in;
 *   6. the standing week opens a day only where somebody vouched for it;
 *   7. the window must cover a half day for that half to count.
 */
import { isEnglandBankHoliday } from './bank-holidays';
import {
  HALF_DAYS,
  SLOT_CAPACITY_MIN,
  timeRangeCoversSlot,
  type DayWindow,
  type HalfDay,
} from './slot-times';
import { offerForDay, type DayBasis, type TypedDay } from './standing-availability';
import { ukDay, ukParts } from './uk-time';

/** Today's morning cannot be taken from this hour (UK), nor a full day. */
export const SAME_DAY_AM_CUTOFF_HOUR = 12;
/** Today's afternoon cannot be taken from this hour (UK). */
export const SAME_DAY_PM_CUTOFF_HOUR = 15;

/** Why a day is open, or why it is not. */
export type CapacityBasis = DayBasis | 'past' | 'not_engaged' | 'blocked' | 'bank_holiday';

export interface DayCapacity {
  day: string;
  /** Whether any of the day can be given to work. */
  offered: boolean;
  basis: CapacityBasis;
  /** The hours the winning path opens. Absent when no path opens the day. */
  window?: DayWindow;
  /** The minutes still free in each half of the day. */
  freeMinutes: Readonly<Record<HalfDay, number>>;
}

/** Everything known about one day of one handyman's diary. */
export interface DayFacts {
  day: string;
  /** Whether he works with the business now. */
  engaged: boolean;
  /** Whether the business has blocked the date. */
  blocked: boolean;
  typed?: TypedDay | null;
  /** The window his standing week opens on this weekday, when it is published. */
  standing?: DayWindow | null;
}

const NOTHING_FREE: Readonly<Record<HalfDay, number>> = { am: 0, pm: 0 };
const closed = (day: string, basis: CapacityBasis): DayCapacity => ({
  day,
  offered: false,
  basis,
  freeMinutes: NOTHING_FREE,
});

/** What a day can take, from the facts about it. */
export function resolveDay(facts: DayFacts, now: Date): DayCapacity {
  const { day } = facts;
  const today = ukDay(now);
  if (day < today) return closed(day, 'past');
  if (!facts.engaged) return closed(day, 'not_engaged');
  if (facts.blocked) return closed(day, 'blocked');

  const holiday = !facts.typed && isEnglandBankHoliday(day);
  const offer = offerForDay({ typed: facts.typed, standing: holiday ? null : facts.standing });
  if (!offer.offered || !offer.window)
    return closed(day, holiday && facts.standing ? 'bank_holiday' : offer.basis);

  const { window } = offer;
  const hour = day === today ? ukParts(now).hour : -1;
  const cutoff: Record<HalfDay, number> = { am: SAME_DAY_AM_CUTOFF_HOUR, pm: SAME_DAY_PM_CUTOFF_HOUR };
  const freeMinutes = { am: 0, pm: 0 };
  for (const half of HALF_DAYS) {
    if (hour >= cutoff[half]) continue;
    if (!timeRangeCoversSlot(window.startTime, window.endTime, half)) continue;
    // Booked work, held slots and diary items come off here when those tables exist (plan 3.5).
    // Nothing can be booked yet, so a half the window covers is wholly free.
    freeMinutes[half] = SLOT_CAPACITY_MIN[half];
  }
  return { day, offered: freeMinutes.am + freeMinutes.pm > 0, basis: offer.basis, window, freeMinutes };
}

/** How many working days a piece of work of this length takes. */
export function daysNeeded(minutes: number): number {
  return Math.max(1, Math.ceil(minutes / SLOT_CAPACITY_MIN.full_day));
}

/**
 * Whether one day can take a piece of work: up to a half day fits either half; anything longer
 * needs the whole day.
 */
export function dayFits(capacity: DayCapacity, minutes: number): boolean {
  const { am, pm } = capacity.freeMinutes;
  if (minutes <= SLOT_CAPACITY_MIN.am) return am >= minutes || pm >= minutes;
  return am >= SLOT_CAPACITY_MIN.am && pm >= SLOT_CAPACITY_MIN.pm;
}

/** How far a job of several days may stretch past its own length to skip days he does not work. */
export const MULTI_DAY_SLACK_DAYS = 4;

/**
 * The days a piece of work could start on, from a run of consecutive days' capacities. A job of
 * several days takes his next working days from the start: a day he does not work (a weekend, a
 * bank holiday) is skipped, never required, within a bounded stretch so it cannot drift over a long
 * gap.
 */
export function startDays(capacities: readonly DayCapacity[], minutes: number): string[] {
  const required = daysNeeded(minutes);
  const perDay = required > 1 ? SLOT_CAPACITY_MIN.full_day : minutes;
  const fits = capacities.map((c) => dayFits(c, perDay));
  const starts: string[] = [];
  capacities.forEach((capacity, i) => {
    if (!fits[i]) return;
    let collected = 1;
    for (let k = 1; k < required + MULTI_DAY_SLACK_DAYS && collected < required; k++)
      if (fits[i + k]) collected++;
    if (collected >= required) starts.push(capacity.day);
  });
  return starts;
}

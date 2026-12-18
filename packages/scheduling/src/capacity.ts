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
 *   7. his hours are split into a morning and an afternoon (`dayHalves`), each holding what its
 *      length allows, up to a half day;
 *   8. what is already booked, or under a live hold, comes off the half it takes, and so does the
 *      room a newcomer must leave between itself and each job there;
 *   9. the evening is open only where the winning path (the typed day, else the standing week) has
 *      it switched on. What shuts the day above shuts it too, and today's goes at the afternoon's
 *      cut-off. With it on, the day's own hours count only up to where it starts (`daytimeHours`).
 *      It is counted apart from the daytime and is no demand. A customer is offered it only where a
 *      caller asks for evenings (`openDays`), which makes a day with only an evening an open day.
 */
import { daytimeHours } from '@handy-os/domain';
import { isEnglandBankHoliday } from './bank-holidays';
import {
  HALF_DAYS,
  SLOT_CAPACITY_MIN,
  dayHalves,
  halfCapacity,
  type DayWindow,
  type HalfDay,
  type SlotType,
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
  /** Whether any of the daytime can be given to work. */
  offered: boolean;
  /** Where the daytime's answer came from. */
  basis: CapacityBasis;
  /** The daytime hours the winning path opens. Absent when no path opens the daytime. */
  window?: DayWindow;
  /** The longest work each half of the day can still take, the room between jobs already left. */
  freeMinutes: Readonly<Record<HalfDay, number>>;
  /** The same for the evening: 0 where it is not switched on. */
  eveningMinutes: number;
  /** Resolver capacity before bookings, including fully booked days; present on new measurements. */
  availableMinutes?: number;
  /** The share of it that work is booked or held in: the room between jobs is not work. */
  bookedMinutes?: number;
}

/** Everything known about one day of one handyman's diary. */
export interface DayFacts {
  day: string;
  /** Whether he works with the business now. */
  engaged: boolean;
  /** Whether the business has blocked the date. */
  blocked: boolean;
  typed?: TypedDay | null;
  /** The daytime window his standing week opens on this weekday, when it is published. */
  standing?: DayWindow | null;
  /** Whether his standing week opens this weekday's evening, when it is published. */
  standingEvening?: boolean;
  /** The minutes of each part of the day already booked, or under a live hold. */
  taken?: Readonly<Record<HalfDay, number> & { evening?: number }> | null;
  /** The minutes of each part a newcomer must leave clear between itself and the jobs there. */
  between?: Readonly<Record<HalfDay, number> & { evening?: number }> | null;
  /** The day is asked about for a visit already given: today's cut-offs, which stop new work, do not apply. */
  visitUnderWay?: boolean;
}

const NOTHING_FREE: Readonly<Record<HalfDay, number>> = { am: 0, pm: 0 };
const closed = (day: string, basis: CapacityBasis): DayCapacity => ({
  day,
  offered: false,
  basis,
  freeMinutes: NOTHING_FREE,
  eveningMinutes: 0,
  availableMinutes: 0,
  bookedMinutes: 0,
});

/** What a day can take, from the facts about it. */
export function resolveDay(facts: DayFacts, now: Date): DayCapacity {
  const { day } = facts;
  const today = ukDay(now);
  if (day < today) return closed(day, 'past');
  if (!facts.engaged) return closed(day, 'not_engaged');
  if (facts.blocked) return closed(day, 'blocked');

  const holiday = !facts.typed && isEnglandBankHoliday(day);
  const eveningOn = facts.typed ? Boolean(facts.typed.evening) : !holiday && Boolean(facts.standingEvening);
  const offer = offerForDay({ typed: facts.typed, standing: holiday ? null : facts.standing });
  const window = offer.window ? daytimeHours(offer.window, eveningOn) : null;
  const hour = day === today && !facts.visitUnderWay ? ukParts(now).hour : -1;
  const evening =
    eveningOn && hour < SAME_DAY_PM_CUTOFF_HOUR
      ? Math.max(0, SLOT_CAPACITY_MIN.evening - (facts.taken?.evening ?? 0) - (facts.between?.evening ?? 0))
      : 0;
  if (!window) {
    const shut = holiday && (facts.standing || facts.standingEvening) ? 'bank_holiday' : offer.basis;
    // Hours that all fall in the evening leave a daytime nothing opens.
    return { ...closed(day, offer.offered ? 'nothing' : shut), eveningMinutes: evening };
  }

  const cutoff: Record<HalfDay, number> = { am: SAME_DAY_AM_CUTOFF_HOUR, pm: SAME_DAY_PM_CUTOFF_HOUR };
  const room = halfCapacity(window);
  const freeMinutes = { am: 0, pm: 0 };
  let availableMinutes = 0;
  let bookedMinutes = 0;
  for (const half of HALF_DAYS) {
    if (hour >= cutoff[half]) continue;
    availableMinutes += room[half];
    // What is booked or held comes off the half it takes. Diary items of his own come off here too
    // when that table exists (plan 3.5).
    const taken = Math.min(room[half], facts.taken?.[half] ?? 0);
    bookedMinutes += taken;
    freeMinutes[half] = Math.max(0, room[half] - taken - (facts.between?.[half] ?? 0));
  }
  return {
    day,
    offered: freeMinutes.am + freeMinutes.pm > 0,
    basis: offer.basis,
    window,
    freeMinutes,
    eveningMinutes: evening,
    availableMinutes,
    bookedMinutes,
  };
}

/** What a part of one day can still take: the evening is counted apart from the two halves. */
export function freeIn(capacity: DayCapacity, part: Exclude<SlotType, 'full_day'>): number {
  return part === 'evening' ? capacity.eveningMinutes : capacity.freeMinutes[part];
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
 * The working days a piece of work takes when it starts on the first of a run of consecutive days'
 * capacities, or null when it cannot start there. A job of several days takes his next working days
 * from the start: a day he does not work (a weekend, a bank holiday) is skipped, never required,
 * within a bounded stretch so it cannot drift over a long gap.
 */
export function workingDaysFrom(capacities: readonly DayCapacity[], minutes: number): string[] | null {
  const required = daysNeeded(minutes);
  const perDay = required > 1 ? SLOT_CAPACITY_MIN.full_day : minutes;
  const days: string[] = [];
  for (let k = 0; k < required + MULTI_DAY_SLACK_DAYS && days.length < required; k++) {
    const capacity = capacities[k];
    if (capacity && dayFits(capacity, perDay)) days.push(capacity.day);
    // The work starts on the day it is said to start on, or not at all.
    else if (k === 0) return null;
  }
  return days.length === required ? days : null;
}

/** The days a piece of work could start on, from a run of consecutive days' capacities. */
export function startDays(capacities: readonly DayCapacity[], minutes: number): string[] {
  return capacities.filter((_, i) => workingDaysFrom(capacities.slice(i), minutes)).map((c) => c.day);
}

/** A day a customer can pick for a piece of work, and the parts of it they can pick. */
export interface OpenDay {
  day: string;
  slots: SlotType[];
}

/**
 * What a customer can pick for a piece of work, from a run of consecutive days' capacities: up to a
 * half day is offered the morning or the afternoon, whichever has the room; anything longer is
 * offered whole days to start on. With `evenings`, work that fits the evening's length is offered
 * the evening too, where a handyman has it open and clear. A day with only an evening is an open day.
 */
export function openDays(
  capacities: readonly DayCapacity[],
  minutes: number,
  options: { evenings?: boolean } = {},
): OpenDay[] {
  if (minutes > SLOT_CAPACITY_MIN.am)
    return startDays(capacities, minutes).map((day) => ({ day, slots: ['full_day'] }));
  return capacities
    .map((c) => {
      const slots: SlotType[] = HALF_DAYS.filter((half): half is HalfDay => c.freeMinutes[half] >= minutes);
      if (options.evenings && minutes <= SLOT_CAPACITY_MIN.evening && c.eveningMinutes >= minutes)
        slots.push('evening');
      return { day: c.day, slots };
    })
    .filter((d) => d.slots.length > 0);
}

/**
 * The halves of today a piece of work can still be done in, booked now. Up to a half day only: a
 * longer job cannot start today and finish in its day. The resolver's cut-offs still decide
 * whether a half is open (a shut half has no free minutes). Inside an open half the job must fit
 * between the moment he can arrive and the half's end, with the work already in that half also
 * counted as lying after now, since a half's free minutes do not say where its work sits.
 * `leadMinutes` is how long he needs to get there; callers pass the room kept between jobs, the
 * same drive a newcomer is allowed for.
 */
export function sameDayHalves(
  capacity: DayCapacity,
  minutes: number,
  now: Date,
  leadMinutes: number,
): HalfDay[] {
  if (capacity.day !== ukDay(now) || minutes <= 0 || minutes > SLOT_CAPACITY_MIN.am) return [];
  const { hour, minute } = ukParts(now);
  const arrives = hour * 60 + minute + leadMinutes;
  const halves = dayHalves(capacity.window);
  const room = halfCapacity(capacity.window);
  return HALF_DAYS.filter((half) => {
    const period = halves[half];
    const free = capacity.freeMinutes[half];
    if (!period || free < minutes) return false;
    return period.end - Math.max(period.start, arrives) - (room[half] - free) >= minutes;
  });
}

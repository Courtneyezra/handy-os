/**
 * Which days belong to which date tier, read by the quote page when it offers days, by the worker
 * when it suggests them, so a day the route suggests is always one the page can show, and by the
 * desk when it says what the page offers.
 */
import type { DiarySlot, QuoteDateTier } from '@handy-os/contracts';
import type { FlexTierRule, RouteBand } from '@handy-os/domain';
import { addDays, isEnglandBankHoliday, weekdayOf } from '@handy-os/scheduling';

/** Whether a day is a working day of the business's week: Monday to Friday, not a bank holiday. */
const isWorkingDay = (day: string): boolean => {
  const weekday = weekdayOf(day);
  return weekday !== 0 && weekday !== 6 && !isEnglandBankHoliday(day);
};

/**
 * The last day of Priority's reach where the quote offers Priority, else null: its horizon from the
 * first bookable day (within 48 hours), or the handyman's next working day where that is later and
 * no working day of the week comes between (a Friday's Priority is Monday, or Tuesday after a bank
 * holiday). A handyman whose next day is further off than that has no Priority day: his next day
 * is an ordinary one, at the ordinary price, never a premium. A day in the reach is Priority's:
 * Pick a Day and Flex offer the customer none of it, so the premium is never the dearer way to the
 * same day.
 */
export function priorityReachEnds(
  rules: readonly Pick<FlexTierRule, 'premium' | 'horizonDays'>[],
  firstDay: string,
  nextWorkingDay: string | null = null,
): string | null {
  const priority = rules.find((rule) => rule.premium);
  if (!priority) return null;
  const horizon = addDays(firstDay, priority.horizonDays - 1);
  if (!nextWorkingDay || nextWorkingDay <= horizon) return horizon;
  let weekNext = horizon;
  while (!isWorkingDay(weekNext)) weekNext = addDays(weekNext, 1);
  return nextWorkingDay <= weekNext ? nextWorkingDay : horizon;
}

/**
 * Priority sold with no day picked, as a faster Handy's price: every open place in its reach, soonest
 * first, and the last day it promises. Null where the quote offers no Priority, or no day in the reach
 * is open. `dates` and `nextWorkingDay` are the diary kept to the customer's window, and `windowEnds`
 * its last day: the promise never runs past it. Only daytime places are offered: a Priority evening
 * needs a named handyman, so first-available Priority never carries one.
 */
export function priorityPlaces(
  rules: readonly Pick<FlexTierRule, 'premium' | 'horizonDays'>[],
  dates: readonly { day: string; slots: DiarySlot[] }[],
  firstDay: string,
  nextWorkingDay: string | null = null,
  windowEnds: string | null = null,
): { through: string; places: Array<{ day: string; slot: DiarySlot }> } | null {
  const reach = priorityReachEnds(rules, firstDay, nextWorkingDay);
  if (!reach) return null;
  const through = windowEnds && windowEnds < reach ? windowEnds : reach;
  const places = dates
    .filter((date) => date.day >= firstDay && date.day <= through)
    .flatMap(({ day, slots }) => slots.filter((slot) => slot !== 'evening').map((slot) => ({ day, slot })));
  return places.length ? { through, places } : null;
}

/** A tier's rule as far as it decides the days on offer: its reach, chooser and the route's days. */
export type TierDaysRule = Pick<FlexTierRule, 'premium' | 'horizonDays' | 'chooser' | 'routeBands'> & {
  /** The days the route suggests, best first; on a tier with route bands, each day's band and how it reads. */
  days: ReadonlyArray<{
    date: string;
    routeReason: string;
    /** The day's route band and how it reads, with its busy or quiet price where it was priced. */
    band?: Omit<RouteBand, 'date'> & { label: string; date?: { pence: number; reason: string } };
  }>;
};

/** A tier's parts of a day: Priority keeps the evening; Flex and Relax never hold one. */
export const daytimeOnly = (rule: Pick<TierDaysRule, 'premium'>, slots: DiarySlot[]): DiarySlot[] =>
  rule.premium ? slots : slots.filter((slot) => slot !== 'evening');

/**
 * The days a tier offers on the page: the diary's days within the tier's reach, each with the
 * route's reason where the route suggested it. Pick a Day and Priority offer every such day; Flex
 * only the days the route suggested, best first; Relax the route's days, for the customer to see the
 * window. Past `priorityEnds`, the days of every tier but Priority begin: no cheaper choice offers a
 * day Priority charges extra for.
 */
export function tierDays(
  rule: TierDaysRule,
  dates: readonly { day: string; slots: DiarySlot[] }[],
  firstDay: string,
  priorityEnds: string | null = null,
): QuoteDateTier['days'] {
  const lastDay = rule.premium && priorityEnds ? priorityEnds : addDays(firstDay, rule.horizonDays - 1);
  const reserved = (day: string) => !rule.premium && priorityEnds !== null && day <= priorityEnds;
  const inReach = dates.filter((date) => date.day >= firstDay && date.day <= lastDay && !reserved(date.day));
  const reasons = new Map(rule.days.map((d) => [d.date, d.routeReason]));
  if (rule.chooser === 'exact_date' && rule.routeBands) {
    // Pick a Day's route bands: a day is offered only with the band the version holds for it.
    const bands = new Map(rule.days.flatMap((d) => (d.band ? [[d.date, d.band] as const] : [])));
    return inReach.flatMap((date) => {
      const band = bands.get(date.day);
      return band ? [{ ...date, reason: reasons.get(date.day) ?? null, band }] : [];
    });
  }
  if (rule.chooser === 'exact_date')
    return inReach.map((date) => ({ ...date, reason: reasons.get(date.day) ?? null }));
  // Flex and Relax name no time of day, so a day open only in the evening is not theirs to offer.
  const diary = new Map(inReach.map((date) => [date.day, daytimeOnly(rule, date.slots)]));
  return rule.days.flatMap((suggested) => {
    const slots = diary.get(suggested.date);
    return slots?.length ? [{ day: suggested.date, slots, reason: suggested.routeReason }] : [];
  });
}

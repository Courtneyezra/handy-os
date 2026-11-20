/**
 * Which days belong to which date tier, read by the quote page when it offers days and by the worker
 * when it suggests them, so a day the route suggests is always one the page can show.
 */
import type { FlexTierRule } from '@handy-os/domain';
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

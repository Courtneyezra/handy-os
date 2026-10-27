/**
 * Which days belong to which date tier, read by the quote page when it offers days and by the worker
 * when it suggests them, so a day the route suggests is always one the page can show.
 */
import type { FlexTierRule } from '@handy-os/domain';
import { addDays } from '@handy-os/scheduling';

/**
 * The last day of Priority's reach where the quote offers Priority, else null: its horizon from the
 * first bookable day (within 48 hours), or the handyman's next working day where that is later (a
 * Friday's Priority is Monday). A day in it is Priority's: Pick a Day and Flex offer the customer
 * none of it, so the premium is never the dearer way to the same day.
 */
export function priorityReachEnds(
  rules: readonly Pick<FlexTierRule, 'premium' | 'horizonDays'>[],
  firstDay: string,
  nextWorkingDay: string | null = null,
): string | null {
  const priority = rules.find((rule) => rule.premium);
  if (!priority) return null;
  const horizon = addDays(firstDay, priority.horizonDays - 1);
  return nextWorkingDay && nextWorkingDay > horizon ? nextWorkingDay : horizon;
}

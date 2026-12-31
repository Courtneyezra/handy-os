/**
 * Whether a booking needs the customer's express request to start inside the 14-day cancellation
 * period (Consumer Contracts Regulations 2013, reg 36).
 *
 * A homeowner, or a customer nothing is known about, needs it when the visit falls on or before the
 * 14th day after paying, and always for Priority, Today and Let us pick, whose visit lands soon or
 * on a day the customer does not name. A landlord at a home they let, an agent or a business books as
 * a business and is not asked.
 */
export type EarlyStartWay = 'priority' | 'today' | 'let_us_pick' | 'day';
export type EarlyStartAudience = 'home' | 'neutral' | 'letting' | 'agent' | 'business';

export const CANCELLATION_PERIOD_DAYS = 14;

const DAY_MS = 86_400_000;

/** The 14th day after `paidOn`, as a calendar day (`YYYY-MM-DD`). */
export function cancellationPeriodEnds(paidOn: string): string {
  return new Date(Date.parse(`${paidOn}T00:00:00Z`) + CANCELLATION_PERIOD_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function needsEarlyStartYes(input: {
  way: EarlyStartWay;
  audience: EarlyStartAudience;
  /** The calendar day the customer paid. */
  paidOn: string;
  /** The first day of the visit; null where none is named yet. */
  visitDay: string | null;
}): boolean {
  if (input.audience === 'letting' || input.audience === 'agent' || input.audience === 'business')
    return false;
  if (input.way !== 'day') return true;
  return input.visitDay !== null && input.visitDay <= cancellationPeriodEnds(input.paidOn);
}

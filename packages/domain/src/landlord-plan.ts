/**
 * The dates of a landlord plan. All days are UK calendar days written `YYYY-MM-DD`.
 */

const parts = (day: string) => day.split('-').map(Number) as [number, number, number];

export function daysAfter(day: string, days: number): string {
  const [year, month, date] = parts(day);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

/**
 * The day period `number` of a plan begins: that many months after the day of joining. Always counted
 * from the joining day, so a plan joined on the 31st is back on the 31st after a short month.
 */
export function planPeriodStart(joinedOn: string, number: number): string {
  const [year, month, date] = parts(joinedOn);
  const last = new Date(Date.UTC(year, month - 1 + number + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + number, Math.min(date, last))).toISOString().slice(0, 10);
}

/** The number of the period `day` falls in. A day before joining is in the first. */
export function planPeriodAt(joinedOn: string, day: string): number {
  const [fromYear, fromMonth] = parts(joinedOn);
  const [year, month] = parts(day);
  let number = Math.max(0, (year - fromYear) * 12 + month - fromMonth);
  while (number > 0 && planPeriodStart(joinedOn, number) > day) number -= 1;
  return number;
}

export interface PlanTerm {
  minimumMonths: number;
  coolingOffDays: number;
}

/**
 * What asking to leave on `today` does: inside the cooling-off days the plan ends today and every fee
 * goes back; before the minimum term is up it ends with the term; after that, with the month already
 * paid for. `endsOn` is the first day the plan no longer covers, so no period starting on it is charged.
 */
export function leavingOn(
  joinedOn: string,
  today: string,
  term: PlanTerm,
): { endsOn: string; coolingOff: boolean } {
  if (today <= daysAfter(joinedOn, term.coolingOffDays)) return { endsOn: today, coolingOff: true };
  const termEnds = planPeriodStart(joinedOn, term.minimumMonths);
  if (today < termEnds) return { endsOn: termEnds, coolingOff: false };
  return { endsOn: planPeriodStart(joinedOn, planPeriodAt(joinedOn, today) + 1), coolingOff: false };
}

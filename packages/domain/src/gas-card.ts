/**
 * What a checked Gas Safe card covers on a day. Days are UK days, 'YYYY-MM-DD', and an end date is
 * the last day covered.
 */

/** How long before an end date on his card a handyman is asked for the new one. */
export const GAS_RENEWAL_NOTICE_DAYS = 28;

export interface GasCardCover {
  registrationEndsOn: string;
  /** Each kind of gas work on the card, to the last day it covers. */
  kindEnds: Readonly<Partial<Record<string, string>>>;
}

/** The kinds of gas work the card covers on the day: none once the registration has ended. */
export function gasKindsOn(card: GasCardCover, day: string): string[] {
  if (day > card.registrationEndsOn) return [];
  return Object.entries(card.kindEnds).flatMap(([kind, ends]) => (ends && day <= ends ? [kind] : []));
}

/** The last day the card covers any gas work at all. */
export function gasCoverEndsOn(card: GasCardCover): string {
  const lastKind = Object.values(card.kindEnds)
    .flatMap((ends) => (ends ? [ends] : []))
    .sort()
    .at(-1);
  return lastKind && lastKind < card.registrationEndsOn ? lastKind : card.registrationEndsOn;
}

const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The nearest end date on the card that is still to come and within the notice days; else null. */
export function gasRenewalDue(card: GasCardCover, today: string): string | null {
  const until = daysAfter(today, GAS_RENEWAL_NOTICE_DAYS);
  const due = [card.registrationEndsOn, ...Object.values(card.kindEnds)]
    .flatMap((ends) => (ends && ends >= today && ends <= until ? [ends] : []))
    .sort();
  return due[0] ?? null;
}

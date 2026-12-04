/** Who Ben rings next among his landlords: after joining, after the first finished repair, then quarterly. */

export const LANDLORD_CALL_REASONS = ['joined', 'first_repair', 'quarterly'] as const;
export type LandlordCallReason = (typeof LANDLORD_CALL_REASONS)[number];

export interface LandlordContact {
  joinedAt: Date;
  /** When the first repair at one of their homes was finished; null while none has been. */
  firstRepairDoneAt: Date | null;
  /** When Ben last spoke to them; null while he never has. */
  lastSpokeAt: Date | null;
}

export interface LandlordCall {
  dueAt: Date;
  why: LandlordCallReason;
}

const MONTHS_BETWEEN_CALLS = 3;

function monthsAfter(date: Date, months: number): Date {
  const later = new Date(date);
  later.setUTCMonth(later.getUTCMonth() + months);
  // 30 November plus three months is the end of February, not early March.
  if (later.getUTCDate() !== date.getUTCDate()) later.setUTCDate(0);
  return later;
}

export function nextLandlordCall(contact: LandlordContact): LandlordCall {
  const { joinedAt, firstRepairDoneAt, lastSpokeAt } = contact;
  if (!lastSpokeAt) return { dueAt: joinedAt, why: 'joined' };
  if (firstRepairDoneAt && firstRepairDoneAt > lastSpokeAt)
    return { dueAt: firstRepairDoneAt, why: 'first_repair' };
  return { dueAt: monthsAfter(lastSpokeAt, MONTHS_BETWEEN_CALLS), why: 'quarterly' };
}

/** Those to ring now come first, the longest waiting at the top; then the rest by when theirs falls due. */
export function byNextCall(a: LandlordCall, b: LandlordCall): number {
  return a.dueAt.getTime() - b.dueAt.getTime();
}

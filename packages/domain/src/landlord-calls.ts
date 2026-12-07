/**
 * Who Ben rings next among his landlords: one who has not answered a tenant's repair, then after
 * joining, after the first finished repair, and quarterly.
 */

export const LANDLORD_CALL_REASONS = ['unanswered_price', 'joined', 'first_repair', 'quarterly'] as const;
export type LandlordCallReason = (typeof LANDLORD_CALL_REASONS)[number];

export interface LandlordContact {
  joinedAt: Date;
  /** When the first repair at one of their homes was finished; null while none has been. */
  firstRepairDoneAt: Date | null;
  /** When Ben last spoke to them; null while he never has. */
  lastSpokeAt: Date | null;
  /** When the longest unanswered price of a tenant's repair became Ben's to ring about; null with none. */
  unansweredSince?: Date | null;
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
  const { joinedAt, firstRepairDoneAt, lastSpokeAt, unansweredSince } = contact;
  if (unansweredSince && (!lastSpokeAt || unansweredSince > lastSpokeAt))
    return { dueAt: unansweredSince, why: 'unanswered_price' };
  if (!lastSpokeAt) return { dueAt: joinedAt, why: 'joined' };
  if (firstRepairDoneAt && firstRepairDoneAt > lastSpokeAt)
    return { dueAt: firstRepairDoneAt, why: 'first_repair' };
  return { dueAt: monthsAfter(lastSpokeAt, MONTHS_BETWEEN_CALLS), why: 'quarterly' };
}

/** Those to ring now come first, the longest waiting at the top; then the rest by when theirs falls due. */
export function byNextCall(a: LandlordCall, b: LandlordCall): number {
  // A repair is waiting on this one, so it leads whatever has been waiting longer.
  const waiting = (call: LandlordCall) => Number(call.why === 'unanswered_price');
  return waiting(b) - waiting(a) || a.dueAt.getTime() - b.dueAt.getTime();
}

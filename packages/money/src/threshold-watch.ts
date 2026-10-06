import { addDays, addMonths, formatDate, isoDate, withinSpan, type DateSpan } from './dates';
import { formatPounds, pence, portion } from './pence';

/**
 * The threshold watch: a handyman's last twelve months of pay from the business, set against the
 * turnover figures that would change what he has to do. Pure.
 *
 * As a subcontractor his turnover is only his pay, so these are far away for most. The watch exists
 * so that the one who is getting close hears it from the business first, in plain words.
 */

/** Taxable turnover in any rolling twelve months above which he must register for VAT. */
export const VAT_REGISTRATION_THRESHOLD_PENCE = 9_000_000;

/**
 * Making Tax Digital for Income Tax: the turnover (before expenses) above which it becomes
 * compulsory, and the date it does. HMRC tests each on a tax year's return; the watch compares the
 * rolling twelve months against all three so he sees it coming.
 */
export const MTD_INCOME_TAX_THRESHOLDS = [
  { limitPence: 5_000_000, appliesFrom: '2026-04-06' },
  { limitPence: 3_000_000, appliesFrom: '2027-04-06' },
  { limitPence: 2_000_000, appliesFrom: '2028-04-06' },
] as const;

/** How near a threshold counts as close: four fifths of the way there. */
export const APPROACHING_BPS = 8000;

export const THRESHOLD_LEVELS = ['clear', 'approaching', 'over'] as const;
export type ThresholdLevel = (typeof THRESHOLD_LEVELS)[number];

export interface ThresholdReading {
  threshold: 'vat_registration' | 'mtd_income_tax';
  limitPence: number;
  /** The date the rule applies from, where it is not already in force for everyone. */
  appliesFrom: string | null;
  level: ThresholdLevel;
  /** How far under the limit he is; nothing once he is over. */
  headroomPence: number;
  message: string;
}

export interface ThresholdWatch {
  document: 'threshold_watch';
  asOf: string;
  /** The twelve months counted, ending on `asOf`. */
  period: DateSpan;
  /** His labour and repaid materials from the business in the period, before deductions and VAT. */
  turnoverPence: number;
  readings: ThresholdReading[];
  /** The business sees only what it paid him. Every warning says so. */
  caveat: string;
}

/** What the watch counts: a payment to him and the UK date it was paid. */
export interface WatchedPayment {
  paidOn: string | null;
  labourPence: number;
  materialsPence: number;
}

export const THRESHOLD_CAVEAT =
  'This counts only what we have paid you. Add your other work: the limits apply to everything you earn from your trade.';

const levelOf = (turnoverPence: number, limitPence: number): ThresholdLevel =>
  turnoverPence > limitPence
    ? 'over'
    : turnoverPence >= portion(limitPence, APPROACHING_BPS)
      ? 'approaching'
      : 'clear';

function reading(
  threshold: ThresholdReading['threshold'],
  limitPence: number,
  appliesFrom: string | null,
  turnoverPence: number,
): ThresholdReading {
  const level = levelOf(turnoverPence, limitPence);
  const rule =
    threshold === 'vat_registration'
      ? `the ${formatPounds(limitPence)} at which you must register for VAT`
      : `the ${formatPounds(limitPence)} at which Making Tax Digital for Income Tax applies from ${formatDate(appliesFrom!)}`;
  const paid = `We have paid you ${formatPounds(turnoverPence)} in the last twelve months`;
  const message =
    level === 'over'
      ? `${paid}, which is over ${rule}.`
      : level === 'approaching'
        ? `${paid}, which is close to ${rule}.`
        : `${paid}, well under ${rule}.`;
  return {
    threshold,
    limitPence,
    appliesFrom,
    level,
    headroomPence: Math.max(0, limitPence - turnoverPence),
    message,
  };
}

/** Read a handyman's rolling twelve months, ending on `asOf`, against every threshold. */
export function thresholdWatch(payments: readonly WatchedPayment[], asOf: string): ThresholdWatch {
  const period: DateSpan = { startsOn: addDays(addMonths(isoDate(asOf), -12), 1), endsOn: asOf };
  const turnoverPence = payments
    .filter((p) => p.paidOn !== null && withinSpan(period, p.paidOn))
    .reduce((sum, p) => sum + pence(p.labourPence) + pence(p.materialsPence), 0);
  return {
    document: 'threshold_watch',
    asOf,
    period,
    turnoverPence,
    readings: [
      reading('vat_registration', VAT_REGISTRATION_THRESHOLD_PENCE, null, turnoverPence),
      ...MTD_INCOME_TAX_THRESHOLDS.map((t) =>
        reading('mtd_income_tax', t.limitPence, t.appliesFrom, turnoverPence),
      ),
    ],
    caveat: THRESHOLD_CAVEAT,
  };
}

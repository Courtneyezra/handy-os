import { commercialBounds } from './commercial-pricing';

/**
 * Quiet date discounts (HAO-1822 part 7). The booking engine reports how full a date is; a quiet
 * date earns the customer a discount, inside the confirmed commercial bounds: at most 5% of the
 * labour and 30 pounds. A date is never made dearer for being busy. Pure: no reads, no writes.
 */

/** A date's frozen discount beside its route band: negative pence, always whole pounds. */
export interface DatePrice {
  pence: number;
  reason: string;
  /** How full the date was when it was priced, in basis points of the open minutes. */
  fullnessBps: number;
}

/** Fullness at and under which a date is quiet, and the discount each mark asks for (basis points of labour). */
export const DATE_PRICE_QUIET_MARKS: ReadonlyArray<{ atMostBps: number; moveBps: number }> = [
  { atMostBps: 2000, moveBps: -500 },
  { atMostBps: 4000, moveBps: -250 },
];

/**
 * How full the days of the handymen who could take the job are: booked minutes over open minutes,
 * in basis points. Null where none of them has open time that day, so no fullness is claimed.
 */
export function dayFullnessBps(
  days: ReadonlyArray<{ availableMinutes: number; bookedMinutes: number }>,
): number | null {
  const available = days.reduce((sum, d) => sum + Math.max(0, d.availableMinutes), 0);
  if (available <= 0) return null;
  const booked = days.reduce((sum, d) => sum + Math.min(Math.max(0, d.bookedMinutes), d.availableMinutes), 0);
  return Math.round((booked * 10_000) / available);
}

/**
 * The discount for a date `fullnessBps` full on a job of `labourPence`: whole pounds, toward zero,
 * clamped to the initial commercial bounds. Null for a date that is not quiet.
 */
export function datePriceFor(labourPence: number, fullnessBps: number): DatePrice | null {
  const quiet = DATE_PRICE_QUIET_MARKS.find((mark) => fullnessBps <= mark.atMostBps);
  if (!quiet || labourPence <= 0) return null;
  const bounds = commercialBounds(labourPence, 'initial');
  const wanted = Math.round((labourPence * quiet.moveBps) / 10_000);
  const pence = Math.trunc(Math.max(bounds.minPence, wanted) / 100) * 100;
  if (pence >= 0) return null;
  return { pence, fullnessBps, reason: 'A quiet day: our handymen have plenty of room' };
}

/** A stored date price, when it is whole. */
export function datePriceOf(stored: unknown): DatePrice | undefined {
  if (!stored || typeof stored !== 'object') return undefined;
  const { pence, reason, fullnessBps } = stored as Partial<DatePrice>;
  return Number.isInteger(pence) &&
    pence! < 0 &&
    typeof reason === 'string' &&
    Number.isInteger(fullnessBps) &&
    fullnessBps! >= 0 &&
    fullnessBps! <= 10_000
    ? { pence: pence!, reason, fullnessBps: fullnessBps! }
    : undefined;
}

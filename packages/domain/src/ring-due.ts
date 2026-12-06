/**
 * When Ben rings a customer who has opened a big quote and not booked (HAO-544, part 2). The rule is
 * pure: the caller says what the record holds and gives the call-hours calendar, so the rule reads no
 * clock of its own.
 *
 * A customer who already spoke to us is rung like any other (the captain's choice), so that fact
 * does not enter the rule; it is shown to Ben on the item.
 */

/** How long after Book is tapped without paying a ring falls due. */
export const RING_AFTER_BOOK_MS = 60 * 60_000;

/** Call hours, read by the caller from the one working-hours implementation. */
export interface CallCalendar {
  /** `from` itself when it is inside call hours, otherwise the next opening. */
  nextOpening(from: Date): Date;
  /** The first opening on a later call-hours day than the one `from` is on. */
  nextMorning(from: Date): Date;
  /** The end of the call-hours day `at` is in (`at` is inside call hours). */
  closeOfDay(at: Date): Date;
}

export interface RingInput {
  /** The quote total with VAT; the ring line is measured against it. */
  totalPence: number;
  /** The ring line; 0 means nobody is rung. */
  ringLinePence: number;
  /** When the customer first opened the quote; null while they have not. */
  firstOpenedAt: Date | null;
  /** When they tapped Book; null while they have not. */
  bookTappedAt: Date | null;
  /** Booked and paid, declined the quote, or said no to a call: nothing is left to ring for. */
  settled: boolean;
  now: Date;
}

/**
 * `off`: no ring is owed, because of the line, a quote not opened, or a customer who is done.
 * `waiting`: a ring will fall due. `due`: Ben is to ring. `lapsed`: the call-hours day it fell due
 * has ended with no ring, so the desk's follow-up offers the call instead.
 */
export type RingState = { state: 'off' | 'waiting' } | { state: 'due' | 'lapsed'; dueAt: Date };

/**
 * An hour after Book is tapped without paying, otherwise the next working morning after the quote was
 * opened; in either case no earlier than call hours open.
 */
export function ringDueAt(
  input: Pick<RingInput, 'firstOpenedAt' | 'bookTappedAt'>,
  calendar: CallCalendar,
): Date | null {
  if (input.bookTappedAt)
    return calendar.nextOpening(new Date(input.bookTappedAt.getTime() + RING_AFTER_BOOK_MS));
  if (input.firstOpenedAt) return calendar.nextMorning(input.firstOpenedAt);
  return null;
}

export function ringState(input: RingInput, calendar: CallCalendar): RingState {
  if (input.ringLinePence <= 0 || input.totalPence < input.ringLinePence || input.settled)
    return { state: 'off' };
  const dueAt = ringDueAt(input, calendar);
  if (!dueAt || input.now < dueAt) return { state: 'waiting' };
  return { state: input.now >= calendar.closeOfDay(dueAt) ? 'lapsed' : 'due', dueAt };
}

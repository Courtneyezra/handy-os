/**
 * When Ben rings a customer who has opened a big quote and not booked (HAO-544, part 2). The rule is
 * pure: the caller says what the record holds and gives the call-hours calendar, so the rule reads no
 * clock of its own.
 *
 * A customer who already spoke to us is rung like any other (the captain's choice), so that fact
 * does not enter the rule; it is shown to Ben on the item.
 */

/** How long after Book is tapped without paying a ring falls due. */
const RING_AFTER_BOOK_MS = 60 * 60_000;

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
  /**
   * The price is complex (`keepAnEyeOf`'s reading). Ben rings a stalled complex quote under the line
   * too (captain, HAO-1136); the line still switches ringing off at 0.
   */
  complex?: boolean;
  /** When the customer first opened the quote; null while they have not. */
  firstOpenedAt: Date | null;
  /** When they tapped Book; null while they have not. */
  bookTappedAt: Date | null;
  /**
   * When the customer asked, out of hours, for a call at another time; null when they did not. Ben
   * rings at the next opening, with no hesitation needed.
   */
  askedAt?: Date | null;
  /** Nothing is left to ring for: they said no to a call, prefer text or opted out of calls, or the ring item is closed. */
  settled: boolean;
  now: Date;
}

/**
 * `off`: no ring is owed, because of the line or a customer who is done. `waiting`: a ring will fall
 * due. `due`: Ben is to ring. `lapsed`: the first call-hours day after the hesitation has ended with
 * no ring, so the desk's follow-up offers the call instead.
 */
export type RingState = { state: 'off' | 'waiting' } | { state: 'due' | 'lapsed'; dueAt: Date };

/**
 * An hour after Book is tapped without paying, otherwise the next working morning after the quote was
 * opened; in either case no earlier than call hours open.
 */
function ringDueAt(
  input: Pick<RingInput, 'firstOpenedAt' | 'bookTappedAt' | 'askedAt'>,
  calendar: CallCalendar,
): Date | null {
  const asked = input.askedAt ? calendar.nextOpening(input.askedAt) : null;
  let hesitated: Date | null = null;
  if (input.bookTappedAt)
    hesitated = calendar.nextOpening(new Date(input.bookTappedAt.getTime() + RING_AFTER_BOOK_MS));
  else if (input.firstOpenedAt) hesitated = calendar.nextMorning(input.firstOpenedAt);
  return asked && hesitated ? (asked < hesitated ? asked : hesitated) : (asked ?? hesitated);
}

/**
 * The end of the next call-hours day after the hesitation, which is the Book tap when there was one,
 * otherwise the first open. Measured from the hesitation, not the due time, so a tap just before close
 * still leaves Ben a working day.
 */
export function ringLapsesAt(
  input: Pick<RingInput, 'firstOpenedAt' | 'bookTappedAt' | 'askedAt'>,
  calendar: CallCalendar,
): Date | null {
  const lapse = (from: Date | null | undefined): Date | null =>
    from ? calendar.closeOfDay(calendar.nextMorning(from)) : null;
  const hesitated = lapse(input.bookTappedAt ?? input.firstOpenedAt);
  const asked = lapse(input.askedAt);
  return asked && hesitated ? (asked > hesitated ? asked : hesitated) : (asked ?? hesitated);
}

export function ringState(input: RingInput, calendar: CallCalendar): RingState {
  const underLine = input.totalPence < input.ringLinePence && !input.complex;
  if (input.ringLinePence <= 0 || underLine || input.settled) return { state: 'off' };
  const dueAt = ringDueAt(input, calendar);
  const lapsesAt = ringLapsesAt(input, calendar);
  if (!dueAt || !lapsesAt || input.now < dueAt) return { state: 'waiting' };
  return { state: input.now >= lapsesAt ? 'lapsed' : 'due', dueAt };
}

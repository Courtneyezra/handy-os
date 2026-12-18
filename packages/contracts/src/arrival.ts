import type { DiarySlot } from './vocabulary';

/**
 * The hours the customer paid to have a visit start in (the "Guaranteed 2-hour arrival window"
 * extra): each starts on the hour and lasts two, so the window is its start. A window sits inside
 * the part of the day the customer picked: the morning's 9am to 1pm holds 9, 10 and 11; the
 * afternoon's 2pm to 6pm holds 2, 3 and 4pm; a full day holds all six; an evening holds none.
 */
export const ARRIVAL_WINDOW_STARTS = ['09:00', '10:00', '11:00', '14:00', '15:00', '16:00'] as const;
export type ArrivalWindowStart = (typeof ARRIVAL_WINDOW_STARTS)[number];
export const ARRIVAL_WINDOW_HOURS = 2;

/**
 * What the customer was told to expect of the time of a visit, kept on the checkout they paid:
 *   part     the morning, afternoon or full day they picked (Pick a day)
 *   day      the day only: they picked no time (Priority, Let us pick), so no hour is promised and
 *            the time comes with the message that he has set off
 *   window   the two hours they paid for
 */
export type ArrivalTold = { kind: 'part' } | { kind: 'day' } | { kind: 'window'; start: ArrivalWindowStart };

/** The windows that sit inside a part of the day the customer picked. */
export const arrivalWindowStartsIn = (slot: DiarySlot): readonly ArrivalWindowStart[] =>
  slot === 'evening'
    ? []
    : ARRIVAL_WINDOW_STARTS.filter((start) =>
        slot === 'full_day' ? true : slot === 'am' ? start < '12:00' : start >= '12:00',
      );

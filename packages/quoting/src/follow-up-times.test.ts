/**
 * When the follow-ups to a quote link may go: the founder's cadence (30 Nov 2026), two inside
 * WhatsApp's 24 hours and a reminder on day 3, between 8 AM and 8 PM UK time (ruling 281 gives the
 * two hours). Every expected time is worked out by hand from the day and time given; UK time is UTC
 * in November and an hour ahead of it in June.
 */
import { describe, expect, it } from 'vitest';
import { dayThreeFollowUpDue, firstFollowUpDue, secondFollowUpDue } from './follow-up-times';

/** 30 Nov 2026 is a Monday. */
const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);
const MON = '2026-11-30';
const TUE = '2026-12-01';
const FRI = '2026-12-04';
const SAT = '2026-12-05';

describe('the first follow-up', () => {
  it.each([
    ['a morning quote waits two hours', at(MON, '10:00'), at(MON, '12:00')],
    ['a 7 AM quote goes at 9 AM', at(MON, '07:00'), at(MON, '09:00')],
    ['a 5 AM quote waits for 8 AM', at(MON, '05:00'), at(MON, '08:00')],
    ['one due just inside the day goes that evening', at(MON, '17:59'), at(MON, '19:59')],
    ['one due at 8 PM waits for the morning', at(MON, '18:00'), at(TUE, '08:00')],
    ['a 7 PM quote waits for the morning', at(MON, '19:00'), at(TUE, '08:00')],
    ['an 11 PM quote waits for the morning', at(MON, '23:00'), at(TUE, '08:00')],
    ['a Friday evening quote goes on Saturday', at(FRI, '19:30'), at(SAT, '08:00')],
    ['in summer the day is UK time', at('2027-06-07', '18:30'), at('2027-06-08', '07:00')],
  ])('%s', (_, quoted, due) => {
    expect(firstFollowUpDue(quoted, null)).toEqual(due);
  });

  it('waits an hour after the last step on the quote page, when that is later', () => {
    expect(firstFollowUpDue(at(MON, '10:00'), at(MON, '11:30'))).toEqual(at(MON, '12:30'));
    expect(firstFollowUpDue(at(MON, '10:00'), at(MON, '10:30'))).toEqual(at(MON, '12:00'));
    expect(firstFollowUpDue(at(MON, '10:00'), at(MON, '19:15'))).toEqual(at(TUE, '08:00'));
  });
});

describe('the second follow-up', () => {
  const quoted = at(MON, '10:00');
  const first = at(MON, '12:00');

  it('goes at 9 AM the next day', () => {
    expect(secondFollowUpDue(quoted, first, null)).toEqual(at(TUE, '09:00'));
    expect(secondFollowUpDue(quoted, first, at(TUE, '09:30'))).toEqual(at(TUE, '09:00'));
  });

  it('keeps four hours after the first', () => {
    expect(secondFollowUpDue(at(MON, '23:00'), at(TUE, '08:00'), null)).toEqual(at(TUE, '12:00'));
  });

  it('comes forward to leave half an hour of the window, a few minutes to spare', () => {
    // Half an hour before 9:29 is 8:59, and the follow-up keeps five minutes before that.
    expect(secondFollowUpDue(quoted, first, at(TUE, '09:29'))).toEqual(at(TUE, '08:54'));
  });

  it('comes back to the evening before when the window shuts early in the morning', () => {
    expect(secondFollowUpDue(quoted, first, at(TUE, '08:10'))).toEqual(at(MON, '19:55'));
  });

  it('has no time when four hours after the first no longer fits', () => {
    expect(secondFollowUpDue(quoted, at(MON, '17:00'), at(TUE, '08:10'))).toBeNull();
    expect(secondFollowUpDue(quoted, first, at(MON, '16:20'))).toBeNull();
  });

  it('waits two hours after the quote when no first follow-up holds it back', () => {
    expect(secondFollowUpDue(at(MON, '07:00'), null, at(MON, '12:00'))).toEqual(at(MON, '11:25'));
  });
});

describe('the day-3 reminder', () => {
  it.each([
    ['two days on from a Monday morning', at(MON, '10:00'), at('2026-12-02', '10:00')],
    ['over a weekend', at(FRI, '23:00'), at('2026-12-06', '10:00')],
    ['at 10 AM UK time in summer', at('2027-06-07', '12:00'), at('2027-06-09', '09:00')],
    ['by the UK day, after midnight in summer', at('2027-06-07', '23:30'), at('2027-06-10', '09:00')],
  ])('%s', (_, quoted, due) => {
    expect(dayThreeFollowUpDue(quoted)).toEqual(due);
  });
});

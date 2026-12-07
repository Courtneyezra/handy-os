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

// The captain, 7 Dec 2026: the first follow-up is timed by how urgent the customer reads.
describe('the first follow-up by urgency', () => {
  it('goes an hour after the link for an urgent customer', () => {
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'urgent')).toEqual(at(MON, '11:00'));
  });

  it('goes half an hour after the last step on the page for an urgent customer, when that is later', () => {
    expect(firstFollowUpDue(at(MON, '10:00'), at(MON, '10:50'), 'urgent')).toEqual(at(MON, '11:20'));
    expect(firstFollowUpDue(at(MON, '10:00'), at(MON, '10:20'), 'urgent')).toEqual(at(MON, '11:00'));
  });

  it('still waits for 8 AM when an urgent follow-up falls due at night', () => {
    expect(firstFollowUpDue(at(MON, '19:30'), null, 'urgent')).toEqual(at(TUE, '08:00'));
  });

  it('goes at 9 AM the next day for a customer with no rush, whatever the page says', () => {
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush')).toEqual(at(TUE, '09:00'));
    expect(firstFollowUpDue(at(MON, '23:00'), at(MON, '23:30'), 'no_rush')).toEqual(at(TUE, '09:00'));
    expect(firstFollowUpDue(at(FRI, '10:00'), null, 'no_rush')).toEqual(at(SAT, '09:00'));
  });

  // The captain, 7 Dec 2026: where 9 AM next day falls outside WhatsApp's window, the latest sociable time inside it.
  it('goes at the latest time inside WhatsApp’s window when 9 AM next day would miss it', () => {
    // Window shuts 9:10 AM Tuesday; 30 minutes' margin makes 8:40 AM the last moment.
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush', at(TUE, '09:10'))).toEqual(at(TUE, '08:40'));
    // Window shuts 7 AM Tuesday: the last sociable moment is the evening before, not the night.
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush', at(TUE, '07:00'))).toEqual(at(MON, '19:59'));
    // Window shuts 9:20 PM Monday: the latest moment is 8:50 PM, brought back inside the day.
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush', at(MON, '21:20'))).toEqual(at(MON, '19:59'));
  });

  it('never goes before the standard time, and keeps 9 AM where the window allows it', () => {
    // Window shuts 10:30 AM Monday, so the latest time inside the window (10:00 AM) would be earlier than the standard time, two hours on.
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush', at(MON, '10:30'))).toEqual(at(MON, '12:00'));
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'no_rush', at(TUE, '09:30'))).toEqual(at(TUE, '09:00'));
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'urgent', at(TUE, '07:00'))).toEqual(at(MON, '11:00'));
  });

  it('is the standard time for a standard reading', () => {
    expect(firstFollowUpDue(at(MON, '10:00'), null, 'standard')).toEqual(at(MON, '12:00'));
  });
});

describe('the second follow-up', () => {
  const quoted = at(MON, '10:00');
  const first = at(MON, '12:00');

  it('goes at 9 AM the next day', () => {
    expect(secondFollowUpDue(quoted, first, null)).toEqual(at(TUE, '09:00'));
    expect(secondFollowUpDue(quoted, first, at(TUE, '09:30'))).toEqual(at(TUE, '09:00'));
  });

  // The captain, 6 Dec 2026, found some follow-ups repetitive and annoying: two on one day are ruled out.
  it('never goes on the day of the first: a late-night quote’s second waits a day', () => {
    // The first goes at 8 AM on Tuesday, so 9 AM Tuesday would be its own day.
    expect(secondFollowUpDue(at(MON, '23:00'), at(TUE, '08:00'), null)).toEqual(at('2026-12-02', '09:00'));
  });

  it('has none, rather than coming forward into the first’s day, once WhatsApp’s window would shut', () => {
    // Half an hour before 9:29 is 8:59, before 9 AM.
    expect(secondFollowUpDue(quoted, first, at(TUE, '09:29'))).toBeNull();
    expect(secondFollowUpDue(quoted, first, at(TUE, '08:10'))).toBeNull();
    expect(secondFollowUpDue(quoted, first, at(MON, '16:20'))).toBeNull();
  });

  it('goes the next morning when no first follow-up went', () => {
    expect(secondFollowUpDue(at(MON, '07:00'), null, null)).toEqual(at(TUE, '09:00'));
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

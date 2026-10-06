/**
 * The working-hours arithmetic, at fixed instants: lifted with the module from handyservices-app
 * (`server/working-hours.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { ukDay, ukParts } from './uk-time';
import {
  addWorkingMinutes,
  CONTACT_HOURS,
  isWithinClock,
  nextWorkingSlot,
  OFFICE_HOURS,
} from './working-hours';

/** An instant from UK wall-clock parts (BST in summer, GMT in winter). */
const uk = (iso: string, offset: '+01:00' | '+00:00' = '+01:00') => new Date(`${iso}${offset}`);
function ukString(d: Date): string {
  const p = ukParts(d);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][p.weekday]} ${ukDay(d)} ${pad(p.hour)}:${pad(p.minute)}`;
}

describe('the UK wall clock', () => {
  it('reads London time, not UTC', () => {
    expect(ukParts(new Date('2026-09-02T12:00:00.000Z')).hour).toBe(13); // BST
    expect(ukParts(new Date('2026-01-15T12:00:00.000Z')).hour).toBe(12); // GMT
    // Friday 23:30 UTC is already Saturday 00:30 in the UK in summer.
    expect(ukParts(new Date('2026-09-04T23:30:00.000Z'))).toMatchObject({
      weekday: 6,
      day: 5,
      hour: 0,
      minute: 30,
    });
    expect(ukDay(new Date('2026-09-04T23:30:00.000Z'))).toBe('2026-09-05');
  });

  it('a weekend is off the office clock and on the contact clock', () => {
    const saturday = uk('2026-09-05T10:00:00');
    expect(isWithinClock(saturday, OFFICE_HOURS)).toBe(false);
    expect(isWithinClock(saturday, CONTACT_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-09-05T20:00:00'), CONTACT_HOURS)).toBe(false);
    expect(isWithinClock(uk('2026-09-05T07:59:00'), CONTACT_HOURS)).toBe(false);
  });
});

describe('nextWorkingSlot', () => {
  it('returns the instant unchanged inside the clock', () => {
    const d = uk('2026-09-02T10:15:00'); // Wed
    expect(nextWorkingSlot(d, OFFICE_HOURS).getTime()).toBe(d.getTime());
  });

  it.each([
    ['Wed 06:30 → same day 08:00', '2026-09-02T06:30:00', 'Wed 2026-09-02 08:00'],
    ['Wed 18:00 (on close) → Thu 08:00', '2026-09-02T18:00:00', 'Thu 2026-09-03 08:00'],
    ['Fri 22:00 → Mon 08:00', '2026-09-04T22:00:00', 'Mon 2026-09-07 08:00'],
    ['Sat 10:00 → Mon 08:00', '2026-09-05T10:00:00', 'Mon 2026-09-07 08:00'],
    ['Sun 03:00 → Mon 08:00', '2026-09-06T03:00:00', 'Mon 2026-09-07 08:00'],
  ])('%s', (_label, from, expected) => {
    expect(ukString(nextWorkingSlot(uk(from), OFFICE_HOURS))).toBe(expected);
  });

  it('an opening is on the minute, whatever second the wait began at', () => {
    expect(nextWorkingSlot(uk('2026-09-02T06:30:37'), OFFICE_HOURS)).toEqual(uk('2026-09-02T08:00:00'));
    expect(nextWorkingSlot(uk('2026-09-02T22:15:37'), CONTACT_HOURS)).toEqual(uk('2026-09-03T08:00:00'));
  });

  it('holds the opening across the autumn clock change', () => {
    // Sat 24 Oct 2026 is BST; the clocks go back on Sun 25 Oct, so Monday's opening is GMT.
    expect(ukString(nextWorkingSlot(uk('2026-10-24T09:00:00'), OFFICE_HOURS))).toBe('Mon 2026-10-26 08:00');
    expect(nextWorkingSlot(uk('2026-10-24T21:00:00'), CONTACT_HOURS)).toEqual(
      uk('2026-10-25T08:00:00', '+00:00'),
    );
  });

  it('holds the opening across the spring clock change on a clock that includes Sunday', () => {
    // Sat 27 Mar 2027 is GMT; the clocks go forward on Sun 28 Mar, so Sunday's opening is BST.
    const sundayOpening = uk('2027-03-28T08:00:00');
    expect(nextWorkingSlot(uk('2027-03-27T21:00:00', '+00:00'), CONTACT_HOURS)).toEqual(sundayOpening);
    expect(nextWorkingSlot(uk('2027-03-28T00:30:00', '+00:00'), CONTACT_HOURS)).toEqual(sundayOpening);
    expect(addWorkingMinutes(uk('2027-03-27T21:00:00', '+00:00'), 30, CONTACT_HOURS)).toEqual(
      uk('2027-03-28T08:30:00'),
    );
  });

  it('refuses a clock nobody works', () => {
    expect(() => nextWorkingSlot(uk('2026-09-02T10:00:00'), { startHour: 8, endHour: 18, days: [] })).toThrow(
      /no working time/,
    );
  });
});

describe('addWorkingMinutes on the office clock', () => {
  it.each([
    ['Wed 09:00 + 4h → Wed 13:00', '2026-09-02T09:00:00', 240, 'Wed 2026-09-02 13:00'],
    ['Wed 16:00 + 4h → Thu 10:00 (crosses close)', '2026-09-02T16:00:00', 240, 'Thu 2026-09-03 10:00'],
    [
      'Wed 14:00 + 4h → Thu 08:00 (lands on close, rolls)',
      '2026-09-02T14:00:00',
      240,
      'Thu 2026-09-03 08:00',
    ],
    ['Fri 17:30 + 4h → Mon 11:30 (weekend)', '2026-09-04T17:30:00', 240, 'Mon 2026-09-07 11:30'],
    ['Fri 18:30 + 4h → Mon 12:00 (after close Friday)', '2026-09-04T18:30:00', 240, 'Mon 2026-09-07 12:00'],
    ['Sat 10:00 + 4h → Mon 12:00', '2026-09-05T10:00:00', 240, 'Mon 2026-09-07 12:00'],
    ['Sun 23:59 + 4h → Mon 12:00', '2026-09-06T23:59:00', 240, 'Mon 2026-09-07 12:00'],
    ['Mon 07:00 + 4h → Mon 12:00 (before opening)', '2026-09-07T07:00:00', 240, 'Mon 2026-09-07 12:00'],
    ['Thu 17:00 + 12h → Mon 09:00 (over a weekend)', '2026-09-03T17:00:00', 720, 'Mon 2026-09-07 09:00'],
    ['Wed 10:00 + 0 → Wed 10:00', '2026-09-02T10:00:00', 0, 'Wed 2026-09-02 10:00'],
    ['Wed 10:00 + 20m → 10:20', '2026-09-02T10:00:00', 20, 'Wed 2026-09-02 10:20'],
    ['Fri 17:55 + 20m → Mon 08:15', '2026-09-04T17:55:00', 20, 'Mon 2026-09-07 08:15'],
    ['Wed 17:50 + 20m → Thu 08:10', '2026-09-02T17:50:00', 20, 'Thu 2026-09-03 08:10'],
    ['Sat 12:00 + 20m → Mon 08:20', '2026-09-05T12:00:00', 20, 'Mon 2026-09-07 08:20'],
  ])('%s', (_label, from, minutes, expected) => {
    expect(ukString(addWorkingMinutes(uk(from), minutes, OFFICE_HOURS))).toBe(expected);
  });

  it('is the same arithmetic in winter (GMT)', () => {
    expect(ukString(addWorkingMinutes(uk('2026-01-16T17:30:00', '+00:00'), 240, OFFICE_HOURS))).toBe(
      'Mon 2026-01-19 11:30',
    );
  });

  it('crosses a clock change without losing or gaining a working hour', () => {
    // Fri 27 Mar 2026 17:00 GMT + 4h → Mon 30 Mar 11:00 BST (the clocks went forward on Sun 29 Mar).
    expect(ukString(addWorkingMinutes(uk('2026-03-27T17:00:00', '+00:00'), 240, OFFICE_HOURS))).toBe(
      'Mon 2026-03-30 11:00',
    );
    // Fri 23 Oct 2026 17:00 BST + 4h → Mon 26 Oct 11:00 GMT.
    expect(ukString(addWorkingMinutes(uk('2026-10-23T17:00:00'), 240, OFFICE_HOURS))).toBe(
      'Mon 2026-10-26 11:00',
    );
  });

  it('keeps the seconds of a count that starts inside the clock, and counts to the second at close', () => {
    expect(addWorkingMinutes(uk('2026-09-02T10:00:37'), 30, OFFICE_HOURS)).toEqual(uk('2026-09-02T10:30:37'));
    // 30 seconds of the half hour are left when the day closes: they are counted from the opening.
    expect(addWorkingMinutes(uk('2026-09-02T17:30:30'), 30, OFFICE_HOURS)).toEqual(uk('2026-09-03T08:00:30'));
  });
});

describe('addWorkingMinutes on the contact clock (every day, 08:00 to 20:00)', () => {
  it.each([
    ['18:30 + 4h → 10:30 next day', '2026-09-02T18:30:00', 240, 'Thu 2026-09-03 10:30'],
    ['Fri 19:00 + 4h → Sat 11:00 (weekends count)', '2026-09-04T19:00:00', 240, 'Sat 2026-09-05 11:00'],
    ['22:30 + 15m → 08:15 next day', '2026-09-02T22:30:00', 15, 'Thu 2026-09-03 08:15'],
    ['landing exactly on 20:00 rolls to 08:00', '2026-09-02T16:00:00', 240, 'Thu 2026-09-03 08:00'],
    [
      '19:50 + 30m → 08:20 next day (ten minutes today, twenty tomorrow)',
      '2026-09-02T19:50:00',
      30,
      'Thu 2026-09-03 08:20',
    ],
    ['03:00 + 30m → 08:30 the same morning', '2026-09-03T03:00:00', 30, 'Thu 2026-09-03 08:30'],
  ])('%s', (_label, from, minutes, expected) => {
    expect(ukString(addWorkingMinutes(uk(from), minutes, CONTACT_HOURS))).toBe(expected);
  });
});

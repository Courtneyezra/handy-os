/**
 * The UK wall clock and the two named clocks. Lifted from handyservices-app
 * `server/working-hours.test.ts`: the tests of the clock itself. The due-time arithmetic that file
 * also tested stayed behind with the code it tests.
 */
import { describe, expect, it } from 'vitest';
import { OFFICE_HOURS, SOCIABLE_HOURS, isWithinClock, ukHour, ukParts } from './uk-clock';

/** Build an instant from UK wall-clock parts (BST in summer, GMT in winter). */
function uk(iso: string, offset: '+01:00' | '+00:00' = '+01:00'): Date {
  return new Date(`${iso}${offset}`);
}

describe('ukParts / ukHour', () => {
  it('reads the London wall clock, not UTC', () => {
    expect(ukHour(new Date('2026-09-02T12:00:00.000Z'))).toBe(13); // BST
    expect(ukHour(new Date('2026-01-15T12:00:00.000Z'))).toBe(12); // GMT
    expect(ukParts(new Date('2026-09-04T23:30:00.000Z'))).toMatchObject({
      weekday: 6,
      day: 5,
      hour: 0,
      minute: 30,
    }); // Sat 00:30 BST
  });
  it('the sociable clock keeps the daily 08-20 boundary', () => {
    expect(isWithinClock(uk('2026-09-02T07:59:00'), SOCIABLE_HOURS)).toBe(false);
    expect(isWithinClock(uk('2026-09-02T08:00:00'), SOCIABLE_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-09-02T19:59:00'), SOCIABLE_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-09-02T20:00:00'), SOCIABLE_HOURS)).toBe(false);
  });
  it('the office clock is Monday to Friday, 08-18', () => {
    expect(isWithinClock(uk('2026-09-02T07:59:00'), OFFICE_HOURS)).toBe(false);
    expect(isWithinClock(uk('2026-09-02T08:00:00'), OFFICE_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-09-02T17:59:00'), OFFICE_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-09-02T18:00:00'), OFFICE_HOURS)).toBe(false);
  });
  it('isWithinClock: weekend is off the office clock but on the sociable one', () => {
    const sat = uk('2026-09-05T10:00:00');
    expect(isWithinClock(sat, OFFICE_HOURS)).toBe(false);
    expect(isWithinClock(sat, SOCIABLE_HOURS)).toBe(true);
  });
  it('reads the same wall clock in winter (GMT)', () => {
    expect(isWithinClock(uk('2026-01-15T08:00:00', '+00:00'), OFFICE_HOURS)).toBe(true);
    expect(isWithinClock(uk('2026-01-15T07:59:00', '+00:00'), OFFICE_HOURS)).toBe(false);
  });
});

/** Lifted with the module from handyservices-app (`server/bank-holidays.test.ts`). */
import { describe, expect, it } from 'vitest';
import { easterSunday, englandBankHolidays, isEnglandBankHoliday } from './bank-holidays';

describe('England and Wales bank holidays, from the rules', () => {
  it('Easter Sunday', () => {
    expect(easterSunday(2021)).toEqual([4, 4]);
    expect(easterSunday(2026)).toEqual([4, 5]);
    expect(easterSunday(2027)).toEqual([3, 28]);
    expect(easterSunday(2028)).toEqual([4, 16]);
  });

  it('the published lists, weekend substitutes included', () => {
    // Christmas on a Saturday: Monday 27 and Tuesday 28 December.
    expect(englandBankHolidays(2021)).toEqual([
      '2021-01-01',
      '2021-04-02',
      '2021-04-05',
      '2021-05-03',
      '2021-05-31',
      '2021-08-30',
      '2021-12-27',
      '2021-12-28',
    ]);
    // Boxing Day on a Saturday: Monday 28 December.
    expect(englandBankHolidays(2026)).toEqual([
      '2026-01-01',
      '2026-04-03',
      '2026-04-06',
      '2026-05-04',
      '2026-05-25',
      '2026-08-31',
      '2026-12-25',
      '2026-12-28',
    ]);
    expect(englandBankHolidays(2027)).toEqual([
      '2027-01-01',
      '2027-03-26',
      '2027-03-29',
      '2027-05-03',
      '2027-05-31',
      '2027-08-30',
      '2027-12-27',
      '2027-12-28',
    ]);
    // New Year's Day on a Saturday: Monday 3 January.
    expect(englandBankHolidays(2028)).toEqual([
      '2028-01-03',
      '2028-04-14',
      '2028-04-17',
      '2028-05-01',
      '2028-05-29',
      '2028-08-28',
      '2028-12-25',
      '2028-12-26',
    ]);
  });

  it('Christmas on a Sunday: Boxing Day on the Monday and the Christmas substitute on the Tuesday', () => {
    const days = englandBankHolidays(2022);
    expect(days).toContain('2022-12-26');
    expect(days).toContain('2022-12-27');
    expect(days).not.toContain('2022-12-25');
  });

  it('asks by the calendar day', () => {
    expect(isEnglandBankHoliday('2026-12-28')).toBe(true);
    expect(isEnglandBankHoliday('2026-12-29')).toBe(false);
    expect(isEnglandBankHoliday('2026-09-29')).toBe(false);
  });
});

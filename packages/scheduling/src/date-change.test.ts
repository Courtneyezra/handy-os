import { describe, expect, it } from 'vitest';
import { bookedStart, lateDateChangeFee, offerableWithWindow } from './date-change';

describe('late-change boundary (rulings 136, 230)', () => {
  it('is free exactly 24 elapsed hours ahead and £15 a millisecond inside', () => {
    const start = bookedStart('2026-10-07', 'am');
    expect(start.toISOString()).toBe('2026-10-07T08:00:00.000Z');
    expect(lateDateChangeFee('2026-10-07', 'am', new Date(start.getTime() - 86_400_000))).toBe(0);
    expect(lateDateChangeFee('2026-10-07', 'am', new Date(start.getTime() - 86_400_000 + 1))).toBe(1500);
  });
  it('uses an 08:00–17:00 afternoon for fees and the started boundary', () => {
    const window = { startTime: '08:00', endTime: '17:00' };
    const start = bookedStart('2026-10-26', 'pm', window);
    expect(start.toISOString()).toBe('2026-10-26T13:00:00.000Z');
    expect(lateDateChangeFee('2026-10-26', 'pm', new Date('2026-10-25T13:00:00Z'), window)).toBe(0);
    expect(lateDateChangeFee('2026-10-26', 'pm', new Date('2026-10-25T13:30:00Z'), window)).toBe(1500);
    expect(start <= new Date('2026-10-26T13:30:00Z')).toBe(true);
    expect(bookedStart('2026-10-26', 'am', window).toISOString()).toBe('2026-10-26T08:00:00.000Z');
    expect(bookedStart('2026-10-26', 'full_day', window).toISOString()).toBe('2026-10-26T08:00:00.000Z');
  });
  it('uses the booked slot start and elapsed time over the UK clock change', () => {
    expect(bookedStart('2026-10-26', 'pm').toISOString()).toBe('2026-10-26T14:00:00.000Z');
    expect(bookedStart('2026-03-30', 'am').toISOString()).toBe('2026-03-30T08:00:00.000Z');
    expect(lateDateChangeFee('2026-10-26', 'pm', new Date('2026-10-25T14:00:00Z'))).toBe(0);
    expect(lateDateChangeFee('2026-10-26', 'pm', new Date('2026-10-25T14:00:01Z'))).toBe(1500);
  });
});

// A paid window the customer gives up for an evening is credited at the amount actually charged; where
// that line cannot be told, no evening is offered, and a window proven free needs no credit and hides nothing.
describe('the days offered over a paid arrival window', () => {
  const dates = [
    { day: '2026-10-07', slots: ['am', 'evening'] as const },
    { day: '2026-10-08', slots: ['evening'] as const },
    { day: '2026-10-09', slots: ['pm'] as const },
  ].map((date) => ({ ...date, slots: [...date.slots] }));

  it('drops every evening, and the days left with nothing, when the window cannot be told', () => {
    expect(offerableWithWindow(dates, { unidentified: true })).toEqual([
      { day: '2026-10-07', slots: ['am'] },
      { day: '2026-10-09', slots: ['pm'] },
    ]);
  });

  it('keeps every day for a window proven free or charged at a known amount', () => {
    expect(offerableWithWindow(dates, {})).toEqual(dates);
  });
});

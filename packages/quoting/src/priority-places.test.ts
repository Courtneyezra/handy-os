/**
 * Priority as a faster Handy's price: its reach where the first bookable day is a Friday, so the 48
 * hours run over a weekend with no working day in it (the Priority-as-Handy's-price plan, spec point
 * on "offered only while an eligible handyman has an open diary day in that time").
 */
import { describe, expect, it } from 'vitest';
import { priorityPlaces, priorityReachEnds } from './date-tiers';

const RULES = [{ premium: { labourBps: 2000, minPence: 2000, maxPence: 6000 }, horizonDays: 2 }];
// Friday 9 October 2026; Saturday 10 and Sunday 11 are not working days.
const FRIDAY = '2026-10-09';

describe('Priority reach over a weekend', () => {
  it('runs to Monday when the handyman’s next working day is Monday', () => {
    expect(priorityReachEnds(RULES, FRIDAY, '2026-10-12')).toBe('2026-10-12');
  });

  it('stops at the 48 hours when his next working day is later than the week’s next', () => {
    expect(priorityReachEnds(RULES, FRIDAY, '2026-10-13')).toBe('2026-10-10');
  });

  it('offers no Priority when no diary day lies inside the reach', () => {
    const dates = [{ day: '2026-10-13', slots: ['am' as const] }];
    expect(priorityPlaces(RULES, dates, FRIDAY, '2026-10-13')).toBeNull();
  });

  it('lists the open places inside the reach soonest first and promises its last day', () => {
    const dates = [
      { day: '2026-10-09', slots: ['pm' as const] },
      { day: '2026-10-12', slots: ['am' as const, 'pm' as const] },
      { day: '2026-10-13', slots: ['am' as const] },
    ];
    expect(priorityPlaces(RULES, dates, FRIDAY, '2026-10-12')).toEqual({
      through: '2026-10-12',
      places: [
        { day: '2026-10-09', slot: 'pm' },
        { day: '2026-10-12', slot: 'am' },
        { day: '2026-10-12', slot: 'pm' },
      ],
    });
  });

  it('never promises past the end of her window', () => {
    const dates = [{ day: '2026-10-09', slots: ['am' as const] }];
    expect(priorityPlaces(RULES, dates, FRIDAY, '2026-10-12', '2026-10-09')?.through).toBe('2026-10-09');
  });
});

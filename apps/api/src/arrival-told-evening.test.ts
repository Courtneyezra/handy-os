import { describe, expect, it } from 'vitest';
import { arrivalTold } from './quote-choice';

// Intent: an evening Priority visit is told as a part of the day (6pm to 9pm), whichever of several
// eligible evenings is booked, never as "sometime during the day".
describe('what an evening visit is told to expect', () => {
  const evenings = [
    { day: '2026-10-14', slot: 'evening' as const },
    { day: '2026-10-15', slot: 'evening' as const },
  ];

  it('is the part of the day on Priority with several eligible evenings', () => {
    expect(arrivalTold({ tier: 'priority', places: evenings, flexible: null }, [], undefined)).toEqual({
      kind: 'part',
    });
  });

  it('stays the day only on Priority with several daytime places', () => {
    const days = [
      { day: '2026-10-14', slot: 'am' as const },
      { day: '2026-10-15', slot: 'am' as const },
    ];
    expect(arrivalTold({ tier: 'priority', places: days, flexible: null }, [], undefined)).toEqual({
      kind: 'day',
    });
  });
});

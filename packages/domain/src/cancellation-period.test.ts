import { describe, expect, it } from 'vitest';
import { earlyStartThrough } from './cancellation-period';

describe('the cancellation period a booking can start inside', () => {
  it('runs fourteen days past a contract made today or tomorrow', () => {
    // Booked Wednesday 7 October: paid that day, the period ends on the 21st; paid after
    // midnight, on the 22nd.
    expect(earlyStartThrough('2026-10-07')).toBe('2026-10-22');
  });

  it('counts calendar days across a month and a clock change', () => {
    expect(earlyStartThrough('2026-10-20')).toBe('2026-11-04');
    expect(earlyStartThrough('2027-03-20')).toBe('2027-04-04');
  });
});

/**
 * Intent: a month driven on the road table's road times plays to its end. The table answers in
 * seconds, so an arrival can fall at 09:59.6, and the event scheduled for it must read 10:00 (the
 * bug this fixes: it read 09:60, which stopped the month).
 */
import { ukInstant } from '@handy-os/scheduling';
import { expect, it } from 'vitest';
import { clockWords } from './clock';

it('reads an arrival at 09:59.6 as 10:00, a time the day can be scheduled at', () => {
  expect(clockWords(599.6)).toBe('10:00');
  expect(ukInstant('2026-11-10', clockWords(599.6)).toISOString()).toBe('2026-11-10T10:00:00.000Z');
});

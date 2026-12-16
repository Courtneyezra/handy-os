import { describe, expect, it } from 'vitest';
import { cancellationPeriodEnds, needsEarlyStartYes } from './early-start';

// HAO-1285: a customer needs a yes when the visit falls on or before the 14th day after paying;
// Let us pick, Priority and Today always do; landlords at let homes, agents and businesses are not asked.
describe('needsEarlyStartYes', () => {
  const paidOn = '2026-12-01';
  it('ends the period on the 14th day after paying', () => {
    expect(cancellationPeriodEnds(paidOn)).toBe('2026-12-15');
    expect(cancellationPeriodEnds('2026-12-25')).toBe('2027-01-08');
  });
  it('asks for a day on or before the 14th day, not after', () => {
    const ask = (visitDay: string) => needsEarlyStartYes({ way: 'day', audience: 'home', paidOn, visitDay });
    expect(ask('2026-12-15')).toBe(true);
    expect(ask('2026-12-16')).toBe(false);
  });
  it.each(['priority', 'today', 'let_us_pick'] as const)('always asks for %s', (way) => {
    expect(needsEarlyStartYes({ way, audience: 'neutral', paidOn, visitDay: '2027-02-01' })).toBe(true);
  });
  it.each(['letting', 'agent', 'business'] as const)('never asks %s', (audience) => {
    expect(needsEarlyStartYes({ way: 'priority', audience, paidOn, visitDay: paidOn })).toBe(false);
  });
});

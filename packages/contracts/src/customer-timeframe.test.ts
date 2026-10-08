import { describe, expect, it } from 'vitest';
import { CustomerTimeframe } from './customer-timeframe';

describe('customer timeframe contract', () => {
  it('requires a real ISO deadline only for by_date and retains ambiguous customer words', () => {
    expect(CustomerTimeframe.parse({ urgency: null, byDate: null, label: 'after the other work' })).toEqual({
      urgency: null,
      byDate: null,
      label: 'after the other work',
    });
    expect(CustomerTimeframe.safeParse({ urgency: 'by_date', byDate: null, label: 'by then' }).success).toBe(
      false,
    );
    expect(
      CustomerTimeframe.safeParse({ urgency: 'by_date', byDate: '2026-02-30', label: 'by then' }).success,
    ).toBe(false);
    expect(
      CustomerTimeframe.safeParse({ urgency: 'flexible', byDate: '2026-10-20', label: 'no rush' }).success,
    ).toBe(false);
  });
});

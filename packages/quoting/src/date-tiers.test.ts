import { describe, expect, it } from 'vitest';
import { tierDays, type TierDaysRule } from './date-tiers';

const route = [
  { date: '2026-10-07', routeReason: 'on the route' },
  { date: '2026-10-08', routeReason: 'on the route' },
];
const dates = [
  { day: '2026-10-07', slots: ['am', 'evening'] as ('am' | 'evening')[] },
  { day: '2026-10-08', slots: ['evening'] as 'evening'[] },
];

describe('tierDays on a quote that offers evenings', () => {
  // Review of HAO-469 (F28): Flex and Relax name no time of day, so the evening is Pick a Day's and Priority's only.
  it.each(['up_to_dates', 'business_picks'] as const)(
    'offers %s no evening, and no day open only in the evening',
    (chooser) => {
      const rule: TierDaysRule = { premium: undefined, horizonDays: 14, chooser, days: route };
      expect(tierDays(rule, dates, '2026-10-06')).toEqual([
        { day: '2026-10-07', slots: ['am'], reason: 'on the route' },
      ]);
    },
  );

  it('keeps the evening on Priority', () => {
    const rule: TierDaysRule = {
      premium: { labourBps: 2000, minPence: 0, maxPence: 5000 },
      horizonDays: 3,
      chooser: 'exact_date',
      days: route,
    };
    expect(tierDays(rule, dates, '2026-10-06').map((d) => d.slots)).toEqual([['am', 'evening'], ['evening']]);
  });
});

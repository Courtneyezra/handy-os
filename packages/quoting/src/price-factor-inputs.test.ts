import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { BusinessScope } from '@handy-os/db';
import { DEFAULT_PRICE_FACTORS, tierCapacityDiscounts, type PriceCard } from '@handy-os/domain';
import { capacityOverDays } from '@handy-os/scheduling';
import type * as Scheduling from '@handy-os/scheduling';
import { priceFactorInputsFor } from './price-factor-inputs';

vi.mock('@handy-os/scheduling', () => ({
  capacityOverDays: vi.fn(),
  addDays: vi.fn(),
  ukDay: vi.fn(),
}));

// This test prices with a stand-in scope and the setting off; the customer price reading needs a real
// database and has its own tests (customer-price.test.ts, apps/api views/customer-price.test.ts).
vi.mock('./customer-price', () => ({ customerPriceInput: vi.fn(async () => undefined) }));

const HOOK = { ...DEFAULT_PRICE_FACTORS.tier_capacity, enabled: true };

describe('legacy tier-capacity inputs', () => {
  it('keeps normal Flex and Relax discounts with commercial off and 70% checkout holds', async () => {
    const { resolveDay } = await vi.importActual<typeof Scheduling>('@handy-os/scheduling');
    const now = new Date('2026-10-12T08:00:00Z');
    const handyman = randomUUID();
    vi.mocked(capacityOverDays).mockImplementation(async (_scope, query) => {
      expect(query).toEqual({
        contractorPartyId: handyman,
        from: '2026-10-12',
        days: 14,
      });
      return [
        resolveDay(
          {
            day: '2026-10-12',
            engaged: true,
            blocked: false,
            standing: { startTime: '09:00', endTime: '17:00' },
            taken: { am: 168, pm: 168 },
          },
          now,
        ),
      ];
    });
    const inputs = await priceFactorInputsFor({} as BusinessScope, {
      card: { areas: { enabled: false } } as PriceCard,
      config: {
        ...DEFAULT_PRICE_FACTORS,
        returning_cap: { ...DEFAULT_PRICE_FACTORS.returning_cap, enabled: false },
        // The legacy hook, switched on: off by default since 14 Nov 2026.
        tier_capacity: HOOK,
      },
      job: { id: randomUUID(), customerPartyId: randomUUID(), propertyId: null },
      handyman,
      now,
    });
    expect(inputs.commercial).toBeUndefined();
    expect(inputs.diary?.utilisationBps).toBe(7000);
    expect(capacityOverDays).toHaveBeenCalledTimes(1);
    expect(
      tierCapacityDiscounts(
        [
          { tier: 'flex', discountBps: 1000 },
          { tier: 'relax', discountBps: 1500 },
        ],
        HOOK,
        inputs.diary!.utilisationBps,
      ).tiers,
    ).toEqual([
      { tier: 'flex', discountBps: 1000 },
      { tier: 'relax', discountBps: 1500 },
    ]);
  });
});

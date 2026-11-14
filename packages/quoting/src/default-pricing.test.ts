/**
 * The default price card and pay card (docs/eve-pricing-research.md) clear the final
 * contribution floor: at least £20 and 20% of net sales, for every category, at half an hour and at
 * 1, 2, 4 and 8 hours,
 * under every VAT position Handy may be in, with the handyman VAT registered or not, at every date
 * tier with Flex and Relax at their deepest, a far Pick a Day route band, and either payment option,
 * at the default cost assumptions. Nothing here falls back: a discount that needed withdrawing fails.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  JOB_CATEGORIES,
} from '@handy-os/contracts';
import { DEFAULT_PRICE_FACTORS, NO_FACTOR_INPUTS, tierCapacityDiscounts } from '@handy-os/domain';
import { paymentTermsOf, type VatAccounting } from '@handy-os/money';
import { DEFAULT_COST_ASSUMPTIONS, prepareEconomics, type EconomicsLine } from './economics';
import { flexOptionsFor } from './flex-options';
import { DEFAULT_FLEX_CONFIG, DEFAULT_PRICE_CARD, DEFAULT_RATE_CARD } from './quote-agent-settings';
import { priceLinesAtPriceCard } from './rate-card-pricing';

const LENGTHS = [30, 60, 120, 240, 480];
/** Every VAT position: unregistered, standard, and the Flat Rate Scheme at its likely sector rate and at the limited cost trader's. */
const ACCOUNTING: ReadonlyArray<{ accounting: VatAccounting; vatRateBps: number }> = [
  { accounting: { scheme: 'not_registered' }, vatRateBps: 0 },
  { accounting: { scheme: 'standard' }, vatRateBps: 2000 },
  { accounting: { scheme: 'flat_rate', flatRateBps: 1450 }, vatRateBps: 2000 },
  { accounting: { scheme: 'flat_rate', flatRateBps: 1650 }, vatRateBps: 2000 },
];
/** Flex and Relax at their deepest: the tier-capacity hook with the diary empty. */
const DEEPEST_TIERS = {
  ...DEFAULT_FLEX_CONFIG,
  tiers: tierCapacityDiscounts(DEFAULT_FLEX_CONFIG.tiers, DEFAULT_PRICE_FACTORS.tier_capacity, 0).tiers,
};
const TERMS = paymentTermsOf(DEFAULT_DEPOSIT_PERCENT, DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT);

describe('the default price and pay cards', () => {
  it('name an hourly rate and a minimum for every category', () => {
    for (const category of JOB_CATEGORIES) {
      expect(DEFAULT_PRICE_CARD.categoryHourlyPence[category], category).toBeGreaterThan(0);
      expect(DEFAULT_PRICE_CARD.categoryMinimumPence[category], category).toBeGreaterThan(0);
    }
    expect(DEEPEST_TIERS.tiers.find((t) => t.tier === 'flex')?.discountBps).toBe(1500);
    expect(DEEPEST_TIERS.tiers.find((t) => t.tier === 'relax')?.discountBps).toBe(2000);
  });

  it.each(JOB_CATEGORIES)(
    'price %s above the contribution floor at half an hour and at 1, 2, 4 and 8 hours',
    async (category) => {
      for (const minutes of LENGTHS) {
        const totals = priceLinesAtPriceCard(
          [{ lineId: 'line', description: 'the job', category, minutes, materials: [] }],
          DEFAULT_PRICE_CARD,
          { config: DEFAULT_PRICE_FACTORS, inputs: NO_FACTOR_INPUTS },
        );
        // The time-block discount runs at half a day and a day.
        expect(totals.batchDiscount.discountPercent).toBe(minutes >= 480 ? 10 : minutes >= 240 ? 5 : 0);
        const options = flexOptionsFor(
          DEEPEST_TIERS,
          totals,
          DEFAULT_DEPOSIT_PERCENT,
          // A new day over 40 minutes' round trip: the dearest band, which he keeps.
          {
            pick_a_day: [
              { date: '2026-12-02', routeReason: 'new day', addedDriveMinutes: 60, jobsThatDay: 0 },
            ],
          },
          'labour',
        );
        expect(options.tiers.find((t) => t.tier === 'pick_a_day')?.days[0]?.band?.pence).toBe(3000);
        for (const { accounting, vatRateBps } of ACCOUNTING)
          for (const contractorVatRegistered of [true, false]) {
            const lines: EconomicsLine[] = totals.lineItems.map((line) => ({
              category,
              minutes,
              materials: [],
              labourPence: line.guardedPricePence,
              materialsPence: line.materialsWithMarginPence,
              adjustmentPence: line.adjustmentPence,
              vatRateBps,
            }));
            const economics = await prepareEconomics(
              {
                assumptions: DEFAULT_COST_ASSUMPTIONS,
                accounting,
                contractorVatRegistered,
                sharePercent: 50,
                payRateCard: { hourlyPence: DEFAULT_RATE_CARD.hourlyPence },
              },
              lines,
              options,
              TERMS,
              false,
            );
            // Base twice, then each tier at each band and payment option: Pick a Day has two bands.
            expect(economics.outcomes).toHaveLength(2 + 2 * 2 + 3 * 2);
            for (const basis of economics.outcomes) {
              const at = `${category} ${minutes}m ${accounting.scheme} ${'flatRateBps' in accounting ? accounting.flatRateBps : ''} registered=${contractorVatRegistered} gross=${basis.grossPence} contribution=${basis.contributionPence}`;
              expect(basis.agreedContractorPayPence, at).toBeGreaterThanOrEqual(
                (DEFAULT_RATE_CARD.hourlyPence * minutes) / 60,
              );
              expect(basis.passed, at).toBe(true);
            }
          }
      }
    },
  );
});

/**
 * The default price card is the old app's EVE hourly rates with the founder's £95 minimum charge
 * (14 Nov 2026) and £120 minimum for a TV mount (November 2026), and the pay tiers are EVE's,
 * unmoved (docs/eve-pricing-research.md). They do not clear the final contribution floor (at least £20 and
 * 20% of net sales) everywhere, and nothing here pretends they do: this test records where they pass
 * and where they fall short, case by case, in `default-pricing.fail-map.json`. A change to a price,
 * a pay tier, a discount or the floor moves the map, and the test fails until the map is updated
 * with it (`vitest -u`), so the change is visible in review.
 *
 * Every category, at half an hour and at 1, 2, 4 and 8 hours, under every VAT position Handy may be
 * in, with the handyman VAT registered or not, at every date tier with Flex and Relax at their
 * published depths (the tier-capacity hook is off by default), a far Pick a Day route band, and either payment option, at the default cost assumptions.
 * Nothing falls back: a discount the issue gate would withdraw is recorded as a failure of that case.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  JOB_CATEGORIES,
} from '@handy-os/contracts';
import {
  CONTRIBUTION_FLOOR_PENCE,
  DEFAULT_PAY_TIERS,
  DEFAULT_PRICE_FACTORS,
  NO_FACTOR_INPUTS,
  tierCapacityDiscounts,
  tierPay,
  vatWithin,
} from '@handy-os/domain';
import { paymentTermsOf, type VatAccounting } from '@handy-os/money';
import { DEFAULT_COST_ASSUMPTIONS, prepareEconomics, type EconomicsLine } from './economics';
import { flexOptionsFor } from './flex-options';
import { DEFAULT_FLEX_CONFIG, DEFAULT_PRICE_CARD } from './quote-agent-settings';
import { priceLinesAtPriceCard } from './rate-card-pricing';
import { CATEGORY_RATES } from './reference-rates';

const LENGTHS = [30, 60, 120, 240, 480];
/** Every VAT position: unregistered, standard, and the Flat Rate Scheme at its likely sector rate and at the limited cost trader's. */
const ACCOUNTING: ReadonlyArray<{ name: string; accounting: VatAccounting; vatRateBps: number }> = [
  { name: 'not registered', accounting: { scheme: 'not_registered' }, vatRateBps: 0 },
  { name: 'standard VAT', accounting: { scheme: 'standard' }, vatRateBps: 2000 },
  { name: 'flat rate 14.5%', accounting: { scheme: 'flat_rate', flatRateBps: 1450 }, vatRateBps: 2000 },
  { name: 'flat rate 16.5%', accounting: { scheme: 'flat_rate', flatRateBps: 1650 }, vatRateBps: 2000 },
];
/** The date tiers as an unconfigured business offers them: through the tier-capacity hook as it is
 * set by default, with the diary empty, which is when the hook would deepen them were it on. */
const OFFERED_TIERS = {
  ...DEFAULT_FLEX_CONFIG,
  tiers: tierCapacityDiscounts(DEFAULT_FLEX_CONFIG.tiers, DEFAULT_PRICE_FACTORS.tier_capacity, 0).tiers,
};
const TERMS = paymentTermsOf(DEFAULT_DEPOSIT_PERCENT, DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT);
const PAYMENTS = ['deposit', 'pay in full'] as const;
/** The outcomes the gate checks for one quote, in the order it checks them. */
const OUTCOMES = [
  'standard price, deposit',
  'standard price, pay in full',
  'priority, deposit',
  'priority, pay in full',
  'pick_a_day, deposit',
  'pick_a_day, pay in full',
  'pick_a_day with the far route band, deposit',
  'pick_a_day with the far route band, pay in full',
  'flex, deposit',
  'flex, pay in full',
  'relax, deposit',
  'relax, pay in full',
];

const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

describe('the default price card and pay tiers', () => {
  it("are EVE's hourly rates, the reference plus £32 and never under £60, and the founder's minimums or EVE's where that is higher", () => {
    for (const category of JOB_CATEGORIES) {
      expect(DEFAULT_PRICE_CARD.categoryHourlyPence[category], category).toBe(
        Math.max(6000, CATEGORY_RATES[category].hourly + 3200),
      );
      // The founder's £95, EVE's own where that is higher, £102 for the two specialist
      // categories outside CIS, whose visit pays at least £60, and £120 for a TV mount.
      expect(DEFAULT_PRICE_CARD.categoryMinimumPence[category], category).toBe(
        category === 'tv_mounting'
          ? 12_000
          : category === 'plumbing_minor' || category === 'electrical_minor'
            ? 10_200
            : Math.max(9500, CATEGORY_RATES[category].min),
      );
    }
    expect(DEFAULT_PRICE_CARD).toMatchObject({ version: 4, hourlyPence: 6700, minimumChargePence: 9500 });
    expect(DEFAULT_PAY_TIERS.enabled).toBe(true);
    expect(OFFERED_TIERS.tiers.find((t) => t.tier === 'flex')?.discountBps).toBe(1000);
    expect(OFFERED_TIERS.tiers.find((t) => t.tier === 'relax')?.discountBps).toBe(1500);
    expect(DEFAULT_PRICE_FACTORS.tier_capacity.enabled).toBe(false);
  });

  it('charge a one-hour TV mount £120, add its materials above that, and leave other work at £95', () => {
    const price = (category: 'tv_mounting' | 'general_fixing', minutes: number, materialCostPence = 0) =>
      priceLinesAtPriceCard(
        [
          {
            lineId: 'line',
            description: 'the job',
            category,
            minutes,
            materials: materialCostPence
              ? [
                  {
                    skuId: null,
                    skuCode: null,
                    name: 'tilting TV bracket',
                    quantity: 1,
                    unitCostPence: materialCostPence,
                    estimate: true,
                  },
                ]
              : [],
          },
        ],
        DEFAULT_PRICE_CARD,
      ).finalPricePence;
    expect(price('tv_mounting', 60)).toBe(12_000);
    // A £20 bracket at the 27% markup is £25.40, and the total goes to the whole pound.
    expect(price('tv_mounting', 60, 2000)).toBe(14_500);
    // Two hours at £67 is £134, over the minimum.
    expect(price('tv_mounting', 120)).toBe(13_400);
    expect(price('general_fixing', 60)).toBe(9500);
  });

  it('price each of the four new categories as Other at one and two hours, £95 then £134', () => {
    const price = (category: (typeof JOB_CATEGORIES)[number], minutes: number) =>
      priceLinesAtPriceCard(
        [{ lineId: 'line', description: 'the job', category, minutes, materials: [] }],
        DEFAULT_PRICE_CARD,
      ).finalPricePence;
    expect(price('other', 60)).toBe(9500);
    expect(price('other', 120)).toBe(13_400);
    for (const category of ['windows', 'appliances', 'paving_decking', 'garden_buildings'] as const) {
      expect(price(category, 60), `${category} at one hour`).toBe(price('other', 60));
      expect(price(category, 120), `${category} at two hours`).toBe(price('other', 120));
    }
  });

  it('pass and fail the contribution floor exactly where the recorded map says', async () => {
    const map: Record<string, Record<string, unknown>> = {};
    let cases = 0;
    let failing = 0;
    for (const category of JOB_CATEGORIES) {
      map[category] = {};
      for (const minutes of LENGTHS) {
        const totals = priceLinesAtPriceCard(
          [{ lineId: 'line', description: 'the job', category, minutes, materials: [] }],
          DEFAULT_PRICE_CARD,
          { config: DEFAULT_PRICE_FACTORS, inputs: NO_FACTOR_INPUTS },
        );
        // The time-block discount runs at half a day and a day.
        expect(totals.batchDiscount.discountPercent).toBe(minutes >= 480 ? 10 : minutes >= 240 ? 5 : 0);
        const options = flexOptionsFor(
          OFFERED_TIERS,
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
        // The outcomes come back in this order: the standard price, then each tier at each band.
        const labels = [
          ...PAYMENTS.map((payment) => `standard price, ${payment}`),
          ...options.tiers.flatMap((tier) =>
            (tier.routeBands ? ['', ' with the far route band'] : ['']).flatMap((band) =>
              PAYMENTS.map((payment) => `${tier.tier}${band}, ${payment}`),
            ),
          ),
        ];
        const labourPence = totals.lineItems.reduce((sum, line) => sum + line.guardedPricePence, 0);
        const shortBy: Record<string, string> = {};
        let failed = 0;
        let checked = 0;
        for (const { name, accounting, vatRateBps } of ACCOUNTING)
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
                payRateCard: null,
                payTiers: DEFAULT_PAY_TIERS,
              },
              lines,
              options,
              TERMS,
              false,
            );
            expect(economics.outcomes.map((_, i) => labels[i])).toEqual(OUTCOMES);
            // His pay is EVE's, whatever the customer is charged: no discount moves it.
            const pay = tierPay(
              [{ category, labourPence, vatPence: vatWithin(labourPence, vatRateBps), minutes }],
              DEFAULT_PAY_TIERS,
            ).payPence;
            const row = economics.outcomes.map((basis) => {
              checked++;
              expect(basis.agreedContractorPayPence).toBeGreaterThanOrEqual(pay);
              const needed = Math.max(CONTRIBUTION_FLOOR_PENCE, Math.ceil(basis.netSalesPence / 5));
              // A pass is exactly "not short": the gate's verdict and this arithmetic agree.
              expect(basis.passed).toBe(basis.contributionPence >= needed);
              if (basis.passed) return 'pass';
              failed++;
              return ((needed - basis.contributionPence) / 100).toFixed(2);
            });
            shortBy[
              `${name}, handyman ${contractorVatRegistered ? 'VAT registered' : 'not VAT registered'}`
            ] = row.join(' ');
          }
        cases += checked;
        failing += failed;
        map[category]![`${minutes} minutes`] = {
          standardPrice: pounds(totals.finalPricePence),
          handymanPay: pounds(
            tierPay([{ category, labourPence, vatPence: 0, minutes }], DEFAULT_PAY_TIERS).payPence,
          ),
          failing: `${failed} of ${checked}`,
          shortBy,
        };
      }
    }
    const reading =
      'Each shortBy row is one VAT position and handyman; its entries are the outcomes in order: pass, or the pounds Handy falls short of the floor by.';
    await expect(
      `${JSON.stringify({ reading, outcomes: OUTCOMES, cases, failing, map }, null, 2)}\n`,
    ).toMatchFileSnapshot('./default-pricing.fail-map.json');
  }, 600_000);
});

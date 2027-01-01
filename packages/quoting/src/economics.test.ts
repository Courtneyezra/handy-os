import { describe, expect, it } from 'vitest';
import { paymentTermsOf } from '@handy-os/money';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';
import { flexOptionsFor } from './flex-options';
import {
  DEFAULT_COST_ASSUMPTIONS,
  contributionBasis,
  economicsLinesAtTotal,
  prepareEconomics,
  type EconomicsContext,
  type EconomicsLine,
} from './economics';
import { giftPayOf } from './pay';
import { LEGACY_RATE_CARD_FACTORS, priceLinesAtPriceCard } from './rate-card-pricing';
import { DEFAULT_PRICE_CARD } from './quote-agent-settings';

const context: EconomicsContext = {
  assumptions: DEFAULT_COST_ASSUMPTIONS,
  accounting: { scheme: 'not_registered' },
  contractorVatRegistered: false,
  sharePercent: 50,
  payRateCard: { hourlyPence: 3000 },
};
const lines: EconomicsLine[] = [
  {
    category: 'other',
    minutes: 60,
    materials: [],
    labourPence: 10_000,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps: 0,
  },
];
const choice = (
  total: number,
  paymentOption: 'deposit_then_balance' | 'pay_in_full' = 'deposit_then_balance',
) => ({
  costLines: lines,
  chargedLines: economicsLinesAtTotal(lines, total),
  terms: paymentTermsOf(30, 5),
  paymentOption,
});

describe('final quote economics', () => {
  it('charges the provider fee per actual deposit and balance, or once on the discounted full payment', () => {
    const deposit = contributionBasis(context, choice(10_000));
    expect(deposit).toMatchObject({
      passed: true,
      chargesPence: [3000, 7000],
      costs: { contractorPayPence: 3000, providerFeesPence: 190 },
      contributionPence: 6810,
    });
    const full = contributionBasis(context, choice(10_000, 'pay_in_full'));
    expect(full).toMatchObject({
      grossPence: 9500,
      chargesPence: [9500],
      costs: { contractorPayPence: 3000, providerFeesPence: 163 },
    });
    expect(full.accountingAssumptionVersion).toBe(deposit.accountingAssumptionVersion);
    const changed = contributionBasis(
      { ...context, assumptions: { ...context.assumptions, reserveBps: 100 } },
      choice(10_000),
    );
    expect(changed.accountingAssumptionVersion).not.toBe(deposit.accountingAssumptionVersion);
    expect(changed.costs.reservePence).toBe(100);
  });

  it('checks only actual receipts and remaining balance for paid revisions without another discount or tier', async () => {
    const revised = [{ ...lines[0]!, labourPence: 14_500 }];
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      { finalPricePence: 14_500, totalMaterialsWithMarginPence: 0 },
      30,
      {},
      'labour',
    );
    const paid = {
      ...context,
      payRateCard: { hourlyPence: 11_000 },
      paidInvoice: { paymentOption: 'pay_in_full' as const, receiptsPence: [9500], feeLines: [] },
    };
    const result = await prepareEconomics(paid, revised, options, paymentTermsOf(30, 5), true);
    expect(result.outcomes).toHaveLength(1);
    expect(result.base).toMatchObject({
      passed: true,
      grossPence: 14_500,
      netSalesPence: 14_500,
      chargesPence: [9500, 5000],
      paymentOption: 'pay_in_full',
      costs: { contractorPayPence: 11_000, providerFeesPence: 258 },
      contributionPence: 3242,
    });
    expect(result.discountLimits).toEqual([]);
    const withoutPaymentState = await prepareEconomics(
      { ...context, payRateCard: paid.payRateCard },
      revised,
      options,
      paymentTermsOf(30, 5),
      false,
    );
    expect(withoutPaymentState.outcomes.some((basis) => !basis.passed)).toBe(true);
  });

  it('uses every receipt and retained invoice fee once for deposit revisions and already paid balances', async () => {
    const paidInvoice = {
      paymentOption: 'deposit_then_balance' as const,
      receiptsPence: [3000, 2000],
      feeLines: [
        {
          category: 'reschedule_fee' as const,
          kind: 'fee' as const,
          grossPence: 500,
          vatRate: 'zero' as const,
          vatRateBps: 0,
        },
      ],
    };
    const revised = [{ ...lines[0]!, labourPence: 14_500 }];
    const result = await prepareEconomics(
      { ...context, paidInvoice },
      revised,
      null,
      paymentTermsOf(30, 5),
      false,
    );
    expect(result.outcomes).toHaveLength(1);
    expect(result.base).toMatchObject({
      grossPence: 15_000,
      chargesPence: [3000, 2000, 10_000],
      costs: { providerFeesPence: 285 },
    });
    const settled = await prepareEconomics(
      { ...context, paidInvoice: { ...paidInvoice, receiptsPence: [3000, 12_000] } },
      revised,
      null,
      paymentTermsOf(30, 5),
      false,
    );
    expect(settled.base.chargesPence).toEqual([3000, 12_000]);
    expect(settled.base.costs.providerFeesPence).toBe(265);
  });

  it('owes VAT only on what is kept when more was paid than a revision comes to, and keeps every receipt’s fee', async () => {
    const paidInvoice = {
      paymentOption: 'deposit_then_balance' as const,
      receiptsPence: [3100, 12_000],
      feeLines: [],
    };
    const revised = [{ ...lines[0]!, labourPence: 10_000, vatRateBps: 2000 }];
    const flatRate = { scheme: 'flat_rate' as const, flatRateBps: 1650 };
    const result = await prepareEconomics(
      { ...context, accounting: flatRate, paidInvoice },
      revised,
      null,
      paymentTermsOf(30, 5),
      false,
    );
    expect(result.base).toMatchObject({
      grossPence: 10_000,
      // Kept as 3,100p and 6,900p, each rounded up at 16.5%: one 10,000p receipt would owe 1,650p.
      vatDuePence: 1651,
      netSalesPence: 8349,
      chargesPence: [3100, 12_000],
      costs: { providerFeesPence: 267 },
    });
    const unregistered = contributionBasis(
      { ...context, paidInvoice },
      { ...choice(10_000), costLines: lines },
    );
    expect(unregistered).toMatchObject({ grossPence: 10_000, vatDuePence: 0, netSalesPence: 10_000 });
  });

  it('counts contractor receipts once, adds catalogued materials once, and never discounts his agreed pay', () => {
    const costLines = [
      {
        ...lines[0]!,
        materials: [
          { quantity: 1, unitCostPence: 500, receiptDocumentId: 'test-receipt' },
          { quantity: 2, unitCostPence: 200, receiptDocumentId: null },
        ],
      },
    ];
    const priced = contributionBasis(context, { ...choice(8000), costLines });
    expect(priced.costs).toMatchObject({ contractorPayPence: 3500, materialsPence: 400 });
    expect(contributionBasis(context, { ...choice(10_000), costLines }).costs.contractorPayPence).toBe(3500);
    expect(
      contributionBasis({ ...context, payRateCard: null }, { ...choice(8000), costLines }).costs
        .contractorPayPence,
    ).toBe(5500);
  });

  it('carries committed route pay into every newly priced outcome exactly once', async () => {
    const result = await prepareEconomics(
      { ...context, committedRoutePayPence: 1667 },
      lines,
      null,
      paymentTermsOf(30, 0),
      true,
    );
    expect(result.outcomes.map((basis) => basis.agreedContractorPayPence)).toEqual([4667, 4667]);
    expect(
      contributionBasis(
        { ...context, committedRoutePayPence: 1667 },
        {
          ...choice(12_000),
          routePayPence: 500,
        },
      ).agreedContractorPayPence,
    ).toBe(5167);
  });

  it('uses the agreed gift pay rule for rate cards and shares with exact rounding', () => {
    const gift = { minutes: 45, listPricePence: 2400, vatPence: 400, handymanPayBps: 10_000 };
    expect(giftPayOf(gift, 50, { hourlyPence: 6000 })).toBe(4500);
    expect(giftPayOf(gift, 50, null)).toBe(1000);
    const cost = { ...context, payRateCard: { hourlyPence: 6000 } };
    expect(
      contributionBasis(cost, { ...choice(10_000), extraPayPence: giftPayOf(gift, 50, cost.payRateCard) }),
    ).toMatchObject({ passed: false, agreedContractorPayPence: 10_500 });
    expect(contributionBasis(cost, { ...choice(10_000), extraPayPence: 1000 }).passed).toBe(true);
    expect(giftPayOf({ ...gift, minutes: 7, handymanPayBps: 5000 }, 50, { hourlyPence: 6000 })).toBe(400);
  });

  it('uses FRS liability, includes route pay, and includes the cost of a free gift', () => {
    const ctx = { ...context, accounting: { scheme: 'flat_rate', flatRateBps: 950 } as const };
    const basis = contributionBasis(ctx, {
      ...choice(12_000),
      routePayPence: 1667,
      extraPayPence: giftPayOf(
        { minutes: 45, listPricePence: 1200, vatPence: 200, handymanPayBps: 10_000 },
        50,
        null,
      ),
    });
    expect(basis).toMatchObject({
      netSalesPence: 10_860,
      vatDuePence: 1140,
      costs: { contractorPayPence: 5167, travelPence: 0 },
    });
  });

  it('falls back to the standard price before issue when a selectable tier cannot meet the floor', async () => {
    const small = [{ ...lines[0]!, labourPence: 5200 }];
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      { finalPricePence: 5200, totalMaterialsWithMarginPence: 0 },
      30,
      {},
      'labour',
    );
    const result = await prepareEconomics(context, small, options, paymentTermsOf(30, 5), true);
    expect(result.outcomes.every((outcome) => outcome.passed)).toBe(true);
    expect(result.paymentTerms.payInFullDiscountBps).toBe(0);
    expect(result.discountLimits).toContainEqual({
      source: 'pay_in_full',
      requestedBps: 500,
      effectiveBps: 0,
      reason: 'contribution_floor',
    });
    expect(options.tiers.find((tier) => tier.tier === 'relax')).toMatchObject({
      totalPence: 5200,
      discountBps: 0,
    });
    expect(small[0]!.labourPence).toBe(5200);
  });

  it('records one contribution span per pricing pass, counting its checks and the ones that failed', async () => {
    const small = [{ ...lines[0]!, labourPence: 5200 }];
    const offer = () =>
      flexOptionsFor(
        DEFAULT_FLEX_CONFIG,
        { finalPricePence: 5200, totalMaterialsWithMarginPence: 0 },
        30,
        {},
        'labour',
      );
    const pass = async (fresh: boolean) => {
      const trace = new TraceCollector();
      const result = await withTrace(trace, () =>
        prepareEconomics(context, small, offer(), paymentTermsOf(30, 5), fresh),
      );
      return { result, spans: trace.since().filter((s) => s.name.startsWith('quoting.contribution')) };
    };

    const issued = await pass(false);
    expect(issued.spans).toHaveLength(1);
    expect(issued.spans[0]).toMatchObject({
      kind: 'guards',
      name: 'quoting.contribution',
      flag: 'contribution_floor',
      metadata: {
        passed: true,
        checks: issued.result.outcomes.length,
        failedChecks: issued.result.outcomes.filter((outcome) => !outcome.passed).length,
      },
    });
    expect(issued.spans[0]!.metadata).not.toHaveProperty('discountLimits');

    const fresh = await pass(true);
    expect(fresh.spans).toHaveLength(1);
    const [only] = fresh.spans;
    // A fresh price checks each removed discount again, so the pass holds more checks than outcomes.
    expect(only!.metadata!.checks).toBeGreaterThan(fresh.result.outcomes.length);
    expect(only!.metadata!.failedChecks).toBeGreaterThan(0);
    expect(only).toMatchObject({
      flag: 'contribution_discount_limit',
      metadata: { passed: true, discountLimits: fresh.result.discountLimits },
    });
  });

  it('does not rescue an issued or locked price by removing its discount', async () => {
    const small = [{ ...lines[0]!, labourPence: 5200 }];
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      { finalPricePence: 5200, totalMaterialsWithMarginPence: 0 },
      30,
      {},
      'labour',
    );
    const before = structuredClone(options);
    const result = await prepareEconomics(context, small, options, paymentTermsOf(30, 5), false);
    expect(result.outcomes.some((outcome) => !outcome.passed)).toBe(true);
    expect(options).toEqual(before);
    expect(result.paymentTerms.payInFullDiscountBps).toBe(500);
  });

  it.each([100, 10_000, 100_000])('keeps adapter margin unchecked at %i pence per hour', (hourlyPence) => {
    const input = [
      {
        lineId: 'line',
        description: 'Invented work',
        category: 'other' as const,
        minutes: 60,
        materials: [],
      },
    ];
    const card = { ...DEFAULT_PRICE_CARD, hourlyPence, minimumChargePence: hourlyPence };
    expect(priceLinesAtPriceCard(input, card).guardrails.marginCheckPassed).toBe(false);
    expect(priceLinesAtPriceCard(input, card, LEGACY_RATE_CARD_FACTORS).guardrails.marginCheckPassed).toBe(
      false,
    );
  });
});

// Intent: HAO-1908 Part pick-a-day-charge, acceptance 6: a day the lone-visit charge lifted that would break
// the contribution floor is left off, never offered without the charge; a day with no charge still fails the quote.
describe('a lone-visit charge that breaks the contribution floor', () => {
  const day = (date: string, band: { kind: 'new_day'; pence: number; lonePence?: number }) => ({
    date,
    routeReason: 'Empty',
    jobsThatDay: 0,
    addedDriveMinutes: 20,
    band,
  });
  const offered = (days: ReturnType<typeof day>[]) =>
    flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      { finalPricePence: 10_000, totalMaterialsWithMarginPence: 0 },
      30,
      { pick_a_day: days },
      'labour',
    );
  const pickADay = (options: ReturnType<typeof offered> | null) =>
    options!.tiers.find((tier) => tier.tier === 'pick_a_day')!;

  it('drops the charged day that fails and keeps the one that passes', async () => {
    const options = offered([
      day('2027-03-01', { kind: 'new_day', pence: 3000, lonePence: 1000 }),
      day('2027-03-02', { kind: 'new_day', pence: 60_000, lonePence: 58_000 }),
    ]);
    const result = await prepareEconomics(context, lines, options, paymentTermsOf(30, 5), false);
    expect(result.outcomes.every((basis) => basis.passed)).toBe(true);
    expect(pickADay(options).days.map((d) => d.date)).toEqual(['2027-03-01']);
  });

  // Intent: the engineering call on HAO-1911, "a shortfall on an approved shown date withholds that date from a new
  // checkout, never only a warning": the date comes off the offered days, the quote still passes, and the price it
  // was shown at stays on record.
  it('withholds a shown date that now breaks the floor, and keeps the price it was shown at', async () => {
    const options = offered([day('2027-03-02', { kind: 'new_day', pence: 60_000, lonePence: 58_000 })]);
    const tier = pickADay(options);
    tier.pricedBands = { '2027-03-02': { kind: 'new_day', pence: 60_000, lonePence: 58_000 } };
    const result = await prepareEconomics(
      context,
      lines,
      options,
      paymentTermsOf(30, 5),
      false,
      new Set(['2027-03-02']),
    );
    expect(tier.days).toEqual([]);
    expect(tier.pricedBands).toEqual({ '2027-03-02': { kind: 'new_day', pence: 60_000, lonePence: 58_000 } });
    expect(result.outcomes.every((basis) => basis.passed)).toBe(true);
  });

  // Intent: HAO-2056 Part 2, acceptance 1 ("under either payment option"): a lift that clears the floor paying by
  // deposit but not paying in full is left off, so no sale ever takes the option that breaks it.
  it('leaves off a lifted day that breaks the floor under pay in full alone', async () => {
    const options = offered([
      day('2027-03-01', { kind: 'new_day', pence: 3000, lonePence: 1000 }),
      day('2027-03-02', { kind: 'new_day', pence: 20_000, lonePence: 18_000 }),
    ]);
    const tier = pickADay(options);
    const terms = paymentTermsOf(30, 5);
    const deposit = contributionBasis(context, {
      costLines: lines,
      chargedLines: economicsLinesAtTotal(lines, tier.totalPence + 20_000),
      terms,
      paymentOption: 'deposit_then_balance',
      routePayPence: 20_000,
    });
    expect(deposit.passed, 'the lift alone clears the floor by deposit').toBe(true);
    const result = await prepareEconomics(context, lines, options, terms, false);
    expect(tier.days.map((d) => d.date)).toEqual(['2027-03-01']);
    expect(result.outcomes.every((basis) => basis.passed)).toBe(true);
  });

  // Intent: HAO-2056 Part 2, acceptance 2: a lifted date left off that was never shown keeps no band and no handyman
  // pin, and the tier stays banded; a shown one keeps both as the record of what was shown.
  it.each([
    ['never shown', new Set<string>(), undefined],
    ['shown', new Set(['2027-03-02']), { kind: 'new_day', pence: 60_000, lonePence: 58_000 }],
  ])('keeps the band and pin of a lifted date left off only once it was %s', async (_when, shown, kept) => {
    const options = offered([day('2027-03-02', { kind: 'new_day', pence: 60_000, lonePence: 58_000 })]);
    const tier = pickADay(options);
    tier.pricedBands = { '2027-03-02': { kind: 'new_day', pence: 60_000, lonePence: 58_000 } };
    tier.pricedHandymen = { '2027-03-02': 'party:cc7d1f0a-5a55-4e0e-9d57-4f0a6d2b1c11' };
    await prepareEconomics(context, lines, options, paymentTermsOf(30, 5), false, shown);
    expect(tier.days).toEqual([]);
    expect(tier.routed).toBe(true);
    expect(tier.pricedBands?.['2027-03-02']).toEqual(kept);
    expect(tier.pricedHandymen?.['2027-03-02']).toBe(
      kept ? 'party:cc7d1f0a-5a55-4e0e-9d57-4f0a6d2b1c11' : undefined,
    );
  });

  it('still fails the quote for a band that breaks the floor with no charge in it', async () => {
    const options = offered([day('2027-03-01', { kind: 'new_day', pence: 60_000 })]);
    const result = await prepareEconomics(context, lines, options, paymentTermsOf(30, 5), false);
    expect(result.outcomes.some((basis) => !basis.passed)).toBe(true);
    expect(pickADay(options).days).toHaveLength(1);
  });
});

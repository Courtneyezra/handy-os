import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMERCIAL_POLICY,
  DEFAULT_PAY_TIERS,
  DEFAULT_PRICE_FACTORS,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  priceFactorBasis,
  priceWithFactors,
  type CommercialSnapshot,
  type PriceCard,
} from '@handy-os/domain';
import {
  assertAcceptedCommercialEnvelope,
  assertCommercialEnvelope,
  bandedDays,
  flexConfigForPricing,
  flexOptionsFor,
  flexOptionsOf,
  keptTierPrice,
  neutralLoneFloorPence,
  type LoneVisit,
  withoutUnfitLifts,
} from './flex-options';
import { assertCommercialSelection, CommercialScopeError } from './commercial-policy';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';
const policy = { ...DEFAULT_COMMERCIAL_POLICY, enabled: true, startedAt: '2026-10-01T00:00:00Z' };
const card: PriceCard = {
  version: 1,
  hourlyPence: 40000,
  minimumChargePence: 0,
  materialsMarkupBps: 0,
  categoryHourlyPence: {},
  categoryMinimumPence: {},
  areas: { enabled: false, rules: [] },
};
const evidenceId = '00000000-0000-4000-8000-000000000001';
const snap: CommercialSnapshot = {
  version: 1,
  profile: 'stretch',
  cohort: 'treatment',
  capturedAt: '2026-11-04T09:00:00Z',
  projection: { bundle: null, portfolio: null },
  comparison: { treatment: { viewed: 100, paid: 40 }, control: { viewed: 20, paid: 8 }, maturedDays: 21 },
  demand: {
    utilisationBps: 9500,
    bookedMinutes: 9500,
    availableMinutes: 10000,
    offeredDays: 14,
    quality: 'confirmed',
    from: '2026-11-05',
    days: 14,
    measuredAt: '2026-11-04T09:00:00Z',
  },
  serviceOptions: [
    {
      option: 'arrival_window',
      label: 'Arrival window',
      summary: 'A two-hour window',
      fixedPence: 3000,
      percentBps: 600,
      minutes: 0,
    },
  ],
};
function offer(snapshot: CommercialSnapshot, hourlyPence = 40000) {
  const lines = [
    { key: 'tap', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
  ];
  const priceCard = { ...card, hourlyPence };
  const config = { ...NO_PRICE_FACTORS, commercial: policy };
  const inputs = { ...NO_FACTOR_INPUTS, diary: { utilisationBps: 9500 }, commercial: snapshot };
  const price = priceWithFactors(lines, priceCard, config, inputs);
  const pricing = { factorBasis: priceFactorBasis(lines, priceCard, config, inputs) };
  const tiers = flexConfigForPricing(DEFAULT_FLEX_CONFIG, pricing).config;
  const options = flexOptionsFor(
    tiers,
    { finalPricePence: price.totalPence, totalMaterialsWithMarginPence: 0 },
    30,
    {},
    'labour',
  );
  return { pricing, tiers, options };
}
describe('commercial composition with the neutral date and extras comparator', () => {
  it('preserves the stretch Priority and busy discount tariff while reducing the proposed base movement', () => {
    const unrestricted = offer(snap);
    expect(() =>
      assertCommercialEnvelope(unrestricted.pricing, unrestricted.options, DEFAULT_FLEX_CONFIG, 30, {}),
    ).toThrow('combined envelope');
    const bounded = offer({ ...snap, envelopeScaleBps: 5000 });
    expect(bounded.tiers.tiers.find((t) => t.tier === 'priority')?.premium).toEqual({
      labourBps: 2500,
      minPence: 2500,
      maxPence: 9000,
    });
    expect(bounded.tiers.tiers.find((t) => t.tier === 'flex')?.discountBps).toBe(500);
    expect(bounded.tiers.tiers.find((t) => t.tier === 'relax')?.discountBps).toBe(1000);
    expect(() =>
      assertCommercialEnvelope(bounded.pricing, bounded.options, DEFAULT_FLEX_CONFIG, 30, {}),
    ).not.toThrow();
  });
  it('halves busy Flex and Relax movement from the frozen quiet legacy tariff', () => {
    const workingDays = [480, 480, 480, 480, 480, 480, 480, 480, 120, 120];
    const commercialUtilisation = Math.round(
      (workingDays.reduce((sum, booked) => sum + booked, 0) * 10000) / (workingDays.length * 480),
    );
    const legacyDays = workingDays.filter((booked) => booked < 480);
    const legacyUtilisation = Math.round(
      (legacyDays.reduce((sum, booked) => sum + booked, 0) * 10000) / (legacyDays.length * 480),
    );
    expect(commercialUtilisation).toBe(8500);
    expect(legacyUtilisation).toBe(2500);
    const snapshot = {
      ...snap,
      serviceOptions: [],
      demand: {
        ...snap.demand!,
        utilisationBps: commercialUtilisation,
        bookedMinutes: workingDays.reduce((sum, booked) => sum + booked, 0),
        availableMinutes: workingDays.length * 480,
        offeredDays: workingDays.length,
      },
      neutralDateConfig: DEFAULT_FLEX_CONFIG,
    };
    const lines = [
      { key: 'tap', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
    ];
    const outcomes = [0, 5000, 10000].map((scale) => {
      const config = {
        ...NO_PRICE_FACTORS,
        // The legacy hook as it ran before it was switched off by default (14 Nov 2026).
        tier_capacity: { ...DEFAULT_PRICE_FACTORS.tier_capacity, enabled: true },
        commercial: {
          ...policy,
          factors: { ...policy.factors, demand: false },
          scalesBps: { ...policy.scalesBps, date_product: scale },
        },
      };
      const inputs = {
        ...NO_FACTOR_INPUTS,
        diary: { utilisationBps: legacyUtilisation },
        commercial: snapshot,
      };
      const pricing = { factorBasis: priceFactorBasis(lines, card, config, inputs) };
      const tiers = flexConfigForPricing(DEFAULT_FLEX_CONFIG, pricing).config;
      const options = flexOptionsFor(
        tiers,
        { finalPricePence: 40000, totalMaterialsWithMarginPence: 0 },
        30,
        {},
        'labour',
      );
      expect(() => assertCommercialEnvelope(pricing, options, DEFAULT_FLEX_CONFIG, 30, {})).not.toThrow();
      return options.tiers.filter((t) => t.tier === 'flex' || t.tier === 'relax');
    });
    expect(outcomes.map((tiers) => tiers.map((t) => t.discountBps))).toEqual([
      [1500, 2000],
      [1000, 1500],
      [500, 1000],
    ]);
    for (let i = 0; i < 2; i++) {
      expect(outcomes[1]![i]!.totalPence - outcomes[0]![i]!.totalPence).toBe(2000);
      expect(outcomes[2]![i]!.totalPence - outcomes[0]![i]!.totalPence).toBe(4000);
    }
  });
  it('halves Priority movement from every configured frozen neutral premium field', () => {
    const neutral = {
      ...DEFAULT_FLEX_CONFIG,
      roundToWholePounds: false,
      tiers: DEFAULT_FLEX_CONFIG.tiers.map((rule) =>
        rule.tier === 'priority'
          ? { ...rule, premium: { labourBps: 1000, minPence: 1000, maxPence: 5000 } }
          : rule.routeBands
            ? // This test is about Priority: the frozen neutral carries no weekend or evening extra.
              { ...rule, routeBands: { ...rule.routeBands, weekendPence: 0, eveningPence: 0 } }
            : rule,
      ),
    };
    for (const hourlyPence of [10000, 20000, 35000, 40000, 50000, 100000]) {
      const totals = [0, 5000, 10000].map((scale) => {
        const config = {
          ...NO_PRICE_FACTORS,
          commercial: { ...policy, scalesBps: { ...policy.scalesBps, date_product: scale } },
        };
        const inputs = {
          ...NO_FACTOR_INPUTS,
          commercial: { ...snap, demand: null, serviceOptions: [], neutralDateConfig: neutral },
        };
        const lines = [
          { key: 'tap', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
        ];
        const pricing = { factorBasis: priceFactorBasis(lines, { ...card, hourlyPence }, config, inputs) };
        const tiers = flexConfigForPricing(DEFAULT_FLEX_CONFIG, pricing).config;
        const options = flexOptionsFor(
          tiers,
          { finalPricePence: hourlyPence, totalMaterialsWithMarginPence: 0 },
          30,
          {},
          'labour',
        );
        expect(() => assertCommercialEnvelope(pricing, options, DEFAULT_FLEX_CONFIG, 30, {})).not.toThrow();
        const stored = flexOptionsOf(JSON.parse(JSON.stringify(options)))!;
        const priority = stored.tiers.find((t) => t.tier === 'priority')!;
        for (const keptLabour of [4000, 10000, 20000, 35000, 40000].filter((p) => p < hourlyPence)) {
          const neutralPremium = Math.min(5000, Math.max(1000, keptLabour * 0.1));
          const fullPremium = Math.min(9000, Math.max(2500, keptLabour * 0.25));
          const expected = neutralPremium + ((fullPremium - neutralPremium) * scale) / 10000;
          const kept = keptTierPrice(stored, priority, keptLabour, keptLabour, false);
          expect(kept.premiumPence).toBe(expected);
          expect(kept.totalPence).toBe(keptLabour + expected);
        }
        if (hourlyPence === 40000 && scale === 5000) expect(priority.premiumPence).toBe(6500);
        return options.tiers.find((t) => t.tier === 'priority')!.totalPence;
      });
      expect(totals[1]! - totals[0]!).toBe((totals[2]! - totals[0]!) / 2);
    }
  });
  it('includes percentage extras in the combined cap, with exact pence rather than just checking the work total', () => {
    const snapshot: CommercialSnapshot = {
      ...snap,
      profile: 'initial',
      demand: null,
      projection: { bundle: null, portfolio: { evidenceId } },
    };
    const plain = offer({ ...snapshot, serviceOptions: [] }, 10000);
    expect(() =>
      assertCommercialEnvelope(plain.pricing, plain.options, DEFAULT_FLEX_CONFIG, 30, {}),
    ).not.toThrow();
    const withExtras = offer(snapshot, 10000);
    expect(() =>
      assertCommercialEnvelope(withExtras.pricing, withExtras.options, DEFAULT_FLEX_CONFIG, 30, {}),
    ).toThrow('extras');
  });
  it('prices only actually offered weekend days, explains the premium and keeps every previously priced band', () => {
    const { tiers } = offer({ ...snap, envelopeScaleBps: 5000 });
    const bands = tiers.tiers.find((t) => t.tier === 'pick_a_day')!.routeBands!;
    const days = bandedDays(bands, [
      { date: '2026-11-07', routeReason: 'A new route day', jobsThatDay: 0, addedDriveMinutes: 50 },
    ]);
    expect(days[0]?.band?.pence).toBe(4000); // £35 route and £5 weekend at the frozen coefficient
    expect(days[0]?.routeReason).toContain('Weekend service +£5');
    const refreshed = bandedDays({ ...bands, farNewDayPence: 4000, weekendPence: 1000 }, days, {
      '2026-11-07': days[0]!.band!,
    });
    expect(refreshed[0]?.band).toEqual(days[0]?.band);
  });
  it('keeps current service slots independent of the deferred evening configuration', () => {
    const { tiers } = offer({ ...snap, envelopeScaleBps: 5000 });
    const bands = tiers.tiers.find((t) => t.tier === 'pick_a_day')!.routeBands!;
    for (const slot of ['am', 'pm', 'full_day']) {
      const offered = [
        { date: '2026-11-06', slot, routeReason: 'Route', jobsThatDay: 0, addedDriveMinutes: 50 },
        { date: '2026-11-07', slot, routeReason: 'Route', jobsThatDay: 0, addedDriveMinutes: 50 },
      ];
      const days = bandedDays(bands, offered);
      expect(days.map((d) => d.band?.pence)).toEqual([3500, 4000]);
      expect(days.map((d) => d.routeReason)).toEqual(['Route', 'Route. Weekend service +£5.00']);
      expect(bandedDays({ ...bands, eveningPence: 4000 }, offered)).toEqual(days);
      expect(bandedDays({ ...bands, eveningPence: 4000 }, days)).toEqual(days);
    }
  });
  it('checks the retained scope against its neutral route price, including percentage extras', () => {
    const lines = [
      { key: 'large', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
      { key: 'small', category: 'plumbing_minor', minutes: 9, materials: [], categoryMinimumPence: null },
    ];
    const basis = priceFactorBasis(
      lines,
      card,
      { ...NO_PRICE_FACTORS, commercial: policy },
      { ...NO_FACTOR_INPUTS, commercial: { ...snap, demand: null, serviceOptions: [] } },
    );
    const pricing = { factorBasis: basis };
    expect(() =>
      assertAcceptedCommercialEnvelope(pricing, ['large', 'small'], 51000, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
    expect(() =>
      assertAcceptedCommercialEnvelope(pricing, ['small'], 11000, 'pick_a_day', 'new_day_far'),
    ).toThrow('combined envelope');
    expect(() => assertAcceptedCommercialEnvelope(pricing, ['small'], 6000)).not.toThrow();
    expect(() =>
      assertAcceptedCommercialEnvelope(pricing, ['small'], 10200, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
    const extras = {
      factorBasis: { ...basis, inputs: { ...basis.inputs, commercial: { ...snap, demand: null } } },
    };
    expect(() =>
      assertAcceptedCommercialEnvelope(extras, ['small'], 10200, 'pick_a_day', 'new_day_far'),
    ).toThrow('combined envelope');
    const off = {
      factorBasis: { ...basis, config: { ...basis.config, commercial: { ...policy, enabled: false } } },
    };
    expect(() =>
      assertAcceptedCommercialEnvelope(off, ['small'], 11000, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
    const reissued = { factorBasis: { ...basis, adjustments: [{ name: 'reissue_uplift' }] } };
    expect(() =>
      assertAcceptedCommercialEnvelope(reissued, ['small'], 11000, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
  });
  it('excludes structural adjustments and allocated time-block discounts from the envelope denominator', () => {
    const basis = priceFactorBasis(
      [
        { key: 'large', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
        { key: 'small', category: 'plumbing_minor', minutes: 9, materials: [], categoryMinimumPence: null },
      ],
      card,
      {
        ...NO_PRICE_FACTORS,
        commercial: policy,
        structural_costs: { ...NO_PRICE_FACTORS.structural_costs, enabled: true, attendanceFeePence: 46000 },
      },
      { ...NO_FACTOR_INPUTS, visitCount: 1, commercial: { ...snap, demand: null, serviceOptions: [] } },
    );
    const pricing = { factorBasis: basis };
    expect(() => assertAcceptedCommercialEnvelope(pricing, ['small'], 12000)).not.toThrow();
    expect(() => assertAcceptedCommercialEnvelope(pricing, ['small'], 14000)).toThrow('combined envelope');
    expect(() =>
      assertAcceptedCommercialEnvelope(pricing, ['small'], 17000, 'pick_a_day', 'new_day_far'),
    ).toThrow('combined envelope');
    expect(() =>
      assertAcceptedCommercialEnvelope(pricing, ['small'], 16200, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
    const discounted = {
      factorBasis: {
        ...basis,
        config: {
          ...basis.config,
          time_block: {
            ...basis.config.time_block,
            enabled: true,
            blocks: [{ minMinutes: 1, percent: 10 }],
            maxPercent: 10,
          },
        },
      },
    };
    expect(() =>
      assertAcceptedCommercialEnvelope(discounted, ['small'], 15480, 'pick_a_day', 'new_day_far'),
    ).not.toThrow();
    expect(() =>
      assertAcceptedCommercialEnvelope(discounted, ['small'], 15481, 'pick_a_day', 'new_day_far'),
    ).toThrow('combined envelope');
  });
  it('requires a revised scope when a qualifying bundle line is removed', () => {
    const version = {
      pricing: {
        factorBasis: {
          inputs: {
            commercial: {
              ...snap,
              projection: { bundle: { evidenceId, lineKeys: ['a', 'b'], visitCount: 1 }, portfolio: null },
            },
          },
        },
        factors: [{ name: 'commercial_bundle', effectPence: -500 }],
      },
    };
    expect(() => assertCommercialSelection(version, ['a', 'b'])).not.toThrow();
    expect(() => assertCommercialSelection(version, ['a', 'b', 'c'])).not.toThrow();
    expect(() => assertCommercialSelection(version, ['a'])).toThrow(CommercialScopeError);
  });

  // Intent: HAO-2062 acceptance 1, the neutral price carries the stored floor over its own tariff's time extras: a
  // floor on an empty day lifts both prices, so the lifted date moves only by the commercial movement of the work.
  describe('a lifted lone day', () => {
    const lonely = (lone: LoneVisit | undefined, date = '2026-11-04') => [
      {
        date,
        routeReason: 'A new route day',
        jobsThatDay: 0,
        addedDriveMinutes: 50,
        ...(lone ? { lone } : {}),
      },
    ];
    const lines = [
      { key: 'tap', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
    ];
    const withDays = (days: ReturnType<typeof lonely>) => {
      const bounded = offer({ ...snap, envelopeScaleBps: 5000 });
      const price = priceWithFactors(
        lines,
        card,
        { ...NO_PRICE_FACTORS, commercial: policy },
        {
          ...NO_FACTOR_INPUTS,
          diary: { utilisationBps: 9500 },
          commercial: { ...snap, envelopeScaleBps: 5000 },
        },
      );
      const options = flexOptionsFor(
        bounded.tiers,
        { finalPricePence: price.totalPence, totalMaterialsWithMarginPence: 0 },
        30,
        { pick_a_day: days },
        'labour',
      );
      return { pricing: bounded.pricing, options, days };
    };
    const run =
      (floorPence: number, inflateBy = 0) =>
      () => {
        const visit: LoneVisit = { payPence: 0, floorPence, vatRateBps: 0, lineVatRateBps: { tap: 0 } };
        const lifted = withDays(lonely(visit, '2026-11-07'));
        lifted.options.tiers.find((t) => t.tier === 'pick_a_day')!.days[0]!.band!.pence += inflateBy;
        assertCommercialEnvelope(lifted.pricing, lifted.options, DEFAULT_FLEX_CONFIG, 30, {
          pick_a_day: lonely(visit, '2026-11-07'),
        });
      };
    // Saturday 7 November: the treatment price's weekend extra is £5 at this coefficient and the neutral tariff's is
    // £20, so the neutral band is £50 against the treatment's £40, and the envelope allows £60 over it.
    it('passes a Saturday lifted by the floor, the neutral price carrying the same floor over its own extra', () => {
      expect(run(4800)).not.toThrow();
      // A £120 floor is £70 over the neutral £50 band on its own: only the neutral floor carried brings it inside.
      expect(run(12000)).not.toThrow();
    });
    // At a £48 floor the neutral price keeps its own £50 Saturday band, £2 over the floor's, and the envelope's £60 edge is
    // that much further off, the service options' share of it included: £2 of room only a comparison with the neutral extra
    // (£20, not the treatment's £5) leaves.
    it('compares a lifted Saturday with the neutral weekend extra, not the treatment extra', () => {
      expect(run(4800, 3600)).not.toThrow();
      expect(run(4800, 3640)).toThrow('combined envelope');
    });
    // Intent: the lift writer (set, retain, renew) leaves a fresh lifted date the neutral price would not carry un-offered
    // and keeps the rest of the offer; a date already shown keeps the price it was shown.
    describe('the writer leaving a date off', () => {
      const inflated = () => {
        const visit: LoneVisit = {
          payPence: 0,
          floorPence: 12000,
          vatRateBps: 0,
          lineVatRateBps: { tap: 0 },
        };
        const lifted = withDays(lonely(visit, '2026-11-07'));
        lifted.options.tiers.find((t) => t.tier === 'pick_a_day')!.days[0]!.band!.pence += 7000;
        return lifted;
      };
      it('leaves a fresh lifted date off when the neutral price would refuse it', () => {
        const { pricing, options } = inflated();
        const kept = withoutUnfitLifts(pricing, options, null, DEFAULT_FLEX_CONFIG, 30);
        expect(kept.tiers.find((t) => t.tier === 'pick_a_day')!.days).toEqual([]);
      });
      it('keeps a lifted date already shown, at the price it was shown', () => {
        const { pricing, options } = inflated();
        const shown = {
          ...options,
          tiers: options.tiers.map((t) => ({
            ...t,
            pricedBands: { '2026-11-07': { kind: 'new_day' as const, pence: 0 } },
          })),
        };
        const kept = withoutUnfitLifts(pricing, options, shown, DEFAULT_FLEX_CONFIG, 30);
        expect(kept.tiers.find((t) => t.tier === 'pick_a_day')!.days).toHaveLength(1);
      });
    });
    it('refuses a lifted day whose band is more than the floor explains', () => {
      expect(run(12000, 7000)).toThrow('combined envelope');
    });
  });

  // Intent: HAO-2062 acceptance 3, a line's own VAT rate: the neutral floor on tier pay and on share pay is worked from
  // each line's rate, never the highest rate on every line.
  describe('the neutral floor with lines at different VAT rates', () => {
    const neutralLines = [
      { key: 'a', labourPence: 24000 },
      { key: 'b', labourPence: 12000 },
    ];
    const basisLines = [
      { key: 'a', category: 'plumbing_minor', minutes: 60 },
      { key: 'b', category: 'plumbing_minor', minutes: 30 },
    ];
    const visit: LoneVisit = {
      payPence: 0,
      floorPence: 15000,
      vatRateBps: 2000,
      lineVatRateBps: { a: 2000, b: 0 },
    };
    const highestOnly = { ...visit, lineVatRateBps: { a: 2000, b: 2000 } };
    const unrated = { ...visit, lineVatRateBps: undefined };
    it("on share pay: 30% of each line's labour net of its own VAT", () => {
      // Line a £240 at 20% is £200 net, line b £120 at 0% is £120: £320 net, 30% is £96, a £54 shortfall against £150,
      // and the least band netting £54 of its 20% VAT is £64.80. The highest rate on both lines nets £360 to £300,
      // pays £90, a £60 shortfall, and asks a £72 band.
      const pricing = { handymanLabourSharePercent: 30 };
      expect(neutralLoneFloorPence(pricing, visit, neutralLines, basisLines)).toBe(6480);
      expect(neutralLoneFloorPence(pricing, highestOnly, neutralLines, basisLines)).toBe(7200);
    });
    it("on tier pay: the share is taken of each line's labour net of its own VAT", () => {
      // Plumbing is a specialist trade at 55%: £110 of line a's £200 net and £66 of line b's £120, £176 in all, over the
      // £28 hourly floors and the £60 visit minimum. Against a £200 floor the shortfall is £24 and the band £28.80;
      // at the highest rate line b nets £100, pays £55, and the band is £42.
      const pricing = { payTiers: { ...DEFAULT_PAY_TIERS, shareOf: 'labour_net_of_vat' } };
      expect(neutralLoneFloorPence(pricing, { ...visit, floorPence: 20000 }, neutralLines, basisLines)).toBe(
        2880,
      );
      expect(
        neutralLoneFloorPence(pricing, { ...highestOnly, floorPence: 20000 }, neutralLines, basisLines),
      ).toBe(4200);
    });
    it('refuses a visit stored without its lines’ rates, a line without its rate, or no stored visit', () => {
      const pricing = { handymanLabourSharePercent: 30 };
      expect(() => neutralLoneFloorPence(pricing, unrated, neutralLines, basisLines)).toThrow(
        'combined envelope',
      );
      // Line b has no rate: its pay is not dropped from the reckoning, the date is refused.
      expect(() =>
        neutralLoneFloorPence(pricing, { ...visit, lineVatRateBps: { a: 2000 } }, neutralLines, basisLines),
      ).toThrow('combined envelope');
      expect(() => neutralLoneFloorPence(pricing, undefined, neutralLines, basisLines)).toThrow(
        'combined envelope',
      );
    });
  });
});

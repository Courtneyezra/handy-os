import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMERCIAL_POLICY,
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
});

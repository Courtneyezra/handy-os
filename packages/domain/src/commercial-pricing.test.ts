import { describe, expect, it } from 'vitest';
import {
  acceptanceComparison,
  commercialProfileFor,
  DEFAULT_COMMERCIAL_POLICY,
  demandBps,
  type CommercialSnapshot,
  type DemandMeasurement,
} from './commercial-pricing';
import {
  NO_PRICE_FACTORS,
  NO_FACTOR_INPUTS,
  priceWithFactors,
  priceFactorBasis,
  replayPriceFactors,
  type PriceCard,
  type FactorLineInput,
} from './price-factors';
const policy = { ...DEFAULT_COMMERCIAL_POLICY, enabled: true, startedAt: '2026-10-01T00:00:00Z' };
const card: PriceCard = {
  version: 1,
  hourlyPence: 10000,
  minimumChargePence: 0,
  materialsMarkupBps: 1500,
  categoryHourlyPence: {},
  categoryMinimumPence: {},
  areas: { enabled: false, rules: [] },
};
const lines: FactorLineInput[] = [
  { key: 'tap', category: 'plumbing_minor', minutes: 120, materials: [], categoryMinimumPence: null },
  { key: 'shelf', category: 'shelving', minutes: 120, materials: [], categoryMinimumPence: null },
];
const evidenceId = '00000000-0000-4000-8000-000000000001';
const measure = (u: number): DemandMeasurement => ({
  utilisationBps: u,
  availableMinutes: 10000,
  bookedMinutes: u,
  offeredDays: 14,
  quality: 'confirmed',
  from: '2026-11-05',
  days: 14,
  measuredAt: '2026-11-04T09:00:00Z',
});
const snapshot = (patch: Partial<CommercialSnapshot> = {}): CommercialSnapshot => ({
  version: 1,
  profile: 'initial',
  cohort: 'treatment',
  capturedAt: '2026-11-04T09:00:00Z',
  projection: { bundle: null, portfolio: null },
  demand: measure(8500),
  comparison: { treatment: { viewed: 100, paid: 40 }, control: { viewed: 20, paid: 8 }, maturedDays: 21 },
  ...patch,
});
const price = (snap = snapshot(), config = policy, scope = lines) =>
  priceWithFactors(
    scope,
    card,
    { ...NO_PRICE_FACTORS, commercial: config },
    { ...NO_FACTOR_INPUTS, commercial: snap },
  );

describe('the approved commercial pricing envelope', () => {
  it('steps only on reliable confirmed booked utilisation, including exact boundaries', () => {
    for (const [u, bps] of [
      [8499, 0],
      [8500, 500],
      [8999, 500],
      [9000, 1000],
      [9499, 1000],
      [9500, 1500],
      [10000, 1500],
    ]) {
      expect(demandBps(measure(u!), 'stretch')).toBe(bps);
      expect(demandBps(measure(u!), 'initial')).toBe(u! < 8500 ? 0 : 500);
    }
    for (const invalid of [
      null,
      { ...measure(9500), quality: 'unknown' as const },
      { ...measure(9500), availableMinutes: 0 },
      { ...measure(9500), bookedMinutes: 2000 },
      { ...measure(9500), offeredDays: 0 },
    ])
      expect(demandBps(invalid, 'stretch')).toBe(0);
    expect(price().totalPence).toBe(42000);
    expect(price(snapshot({ profile: 'stretch', demand: measure(9500) })).totalPence).toBe(44500);
  });
  it('deduplicates facts, bounds stacked discounts against one neutral baseline, and drops a broken bundle', () => {
    const snap = snapshot({
      demand: null,
      projection: {
        bundle: { evidenceId, lineKeys: ['tap', 'shelf'], visitCount: 1 },
        portfolio: { evidenceId },
      },
    });
    const result = price(snap);
    expect(result.totalPence).toBe(38000); // both £20 discounts together held to -5% (£20)
    expect(result.entries.find((e) => e.name === 'commercial_portfolio')?.effectPence).toBe(0);
    expect(price({ ...snap, profile: 'stretch', demand: measure(9500) }).totalPence).toBe(42500);
    expect(result.entries.reduce((sum, e) => sum + e.effectPence, 0)).toBe(result.totalPence);
    expect(
      price({ ...snap, projection: { ...snap.projection, portfolio: null } }, policy, lines.slice(0, 1))
        .totalPence,
    ).toBe(20000);
  });
  it('keeps exact neutral parity for off, unknown facts, all kill switches and standard holdout', () => {
    const neutral = priceWithFactors(lines, card, NO_PRICE_FACTORS, NO_FACTOR_INPUTS);
    expect(price(snapshot({ cohort: 'standard' }))).toEqual(neutral);
    expect(price(snapshot(), { ...policy, enabled: false })).toEqual(neutral);
    expect(price(snapshot({ demand: null })).totalPence).toBe(neutral.totalPence);
    expect(
      price(snapshot(), {
        ...policy,
        factors: { bundle: false, portfolio: false, demand: false, date_product: false },
      }).totalPence,
    ).toBe(neutral.totalPence);
    for (const trait of ['OLDER_WOMAN', 'retired', 'bereaved', 'disabled', 'affluent_postcode']) {
      expect(price({ ...snapshot(), [trait]: 'injected' } as CommercialSnapshot).totalPence).toBe(
        price().totalPence,
      );
    }
  });
  it('replays the frozen inputs and coefficients after caller objects change', () => {
    const inputs = {
      ...NO_FACTOR_INPUTS,
      commercial: snapshot({ profile: 'stretch', demand: measure(9500) }),
    };
    const config = structuredClone({ ...NO_PRICE_FACTORS, commercial: policy });
    const basis = priceFactorBasis(lines, card, config, inputs);
    const original = replayPriceFactors(basis);
    config.commercial.enabled = false;
    inputs.commercial.demand!.bookedMinutes = 0;
    expect(replayPriceFactors(JSON.parse(JSON.stringify(basis)), original.entries)).toEqual(original);
  });
  it('requires observed data and 2–4 weeks before stretch, then retains the promoted profile', () => {
    const sample = snapshot().comparison;
    expect(commercialProfileFor(policy, sample, new Date('2026-10-14T00:00:00Z'))).toBe('initial');
    expect(
      commercialProfileFor(
        policy,
        { ...sample, treatment: { viewed: 0, paid: 0 } },
        new Date('2026-11-01T00:00:00Z'),
      ),
    ).toBe('initial');
    expect(commercialProfileFor(policy, sample, new Date('2026-11-01T00:00:00Z'))).toBe('stretch');
    expect(
      commercialProfileFor(
        { ...policy, promotedAt: '2026-10-22T00:00:00Z' },
        { ...sample, treatment: { viewed: 100, paid: 20 } },
        new Date('2026-11-01T00:00:00Z'),
      ),
    ).toBe('stretch');
  });
  it('uses a relative ten-percent acceptance decline with the same viewed/paid denominator and sparse-data guard', () => {
    const sample = snapshot().comparison;
    expect(acceptanceComparison({ ...sample, treatment: { viewed: 100, paid: 36 } }, policy)).toMatchObject({
      pullBack: true,
      baselineRate: 0.4,
    });
    expect(
      acceptanceComparison({ ...sample, treatment: { viewed: 100, paid: 36 } }, policy).relativeRate,
    ).toBeCloseTo(0.9);
    expect(acceptanceComparison({ ...sample, treatment: { viewed: 100, paid: 37 } }, policy).pullBack).toBe(
      false,
    );
    expect(acceptanceComparison({ ...sample, control: { viewed: 1, paid: 1 } }, policy).pullBack).toBe(false);
  });
});

it('halves only the failing factor, keeps issued snapshots intact and requires a fresh sample before another pullback', async () => {
  const { commercialMonitorDecision, COMMERCIAL_FACTORS } = await import('./commercial-pricing');
  const global = snapshot().comparison;
  const samples = Object.fromEntries(COMMERCIAL_FACTORS.map((f) => [f, global])) as Record<
    (typeof COMMERCIAL_FACTORS)[number],
    typeof global
  >;
  samples.demand = { ...global, treatment: { viewed: 100, paid: 36 } };
  const now = new Date('2026-11-04T09:00:00Z');
  const result = commercialMonitorDecision(policy, global, samples, now);
  expect(result.pulledBack).toEqual(['demand']);
  expect(result.policy.scalesBps).toEqual({
    bundle: 10000,
    portfolio: 10000,
    demand: 5000,
    date_product: 10000,
  });
  expect(result.policy.measuredSince.demand).toBe(now.toISOString());
  expect(policy.scalesBps.demand).toBe(10000);
  samples.demand = { ...global, treatment: { viewed: 0, paid: 0 }, control: { viewed: 0, paid: 0 } };
  expect(commercialMonitorDecision(result.policy, global, samples, now).pulledBack).toEqual([]);
});

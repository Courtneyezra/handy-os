/**
 * An estimate through the engine: the job's one allowance, the band, the lines nothing measured,
 * and the deposit. A fake model; no database.
 */
import { describe, expect, it } from 'vitest';
import { FALLBACK_MINUTES, MODEL_FALLBACK_REASON, priceEstimate } from './estimate-pricing';
import { fallbackEstimate, type EstimateLine, type QuoteEstimate } from './estimator';
import { DEFAULT_PRICING_SETTINGS } from './settings';
import { createFakeModel, createFixtureSkuLookup, type FakeModelScript } from './testing';

const line = (
  over: Partial<EstimateLine> & Pick<EstimateLine, 'lineId' | 'title' | 'category'>,
): EstimateLine => ({
  minutesLow: 0,
  minutesHigh: 0,
  minutesPoint: 0,
  materials: [],
  flags: [],
  confidence: 'high',
  reasoning: '',
  timeSource: 'model',
  unresolved: null,
  procedure: [],
  assumptions: [],
  modelMinutes: null,
  notIncluded: [],
  addedFromThread: false,
  ...over,
});
const tap = line({
  lineId: 'line_1',
  title: 'Fix the dripping kitchen tap',
  category: 'plumbing_minor',
  minutesPoint: 60,
  minutesLow: 45,
  minutesHigh: 80,
  materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
});
const shelves = line({
  lineId: 'line_2',
  title: 'Put up three shelves',
  category: 'shelving',
  minutesPoint: 90,
  minutesLow: 72,
  minutesHigh: 117,
  confidence: 'medium',
});
const estimateOf = (lines: EstimateLine[]): QuoteEstimate => ({
  status: 'complete',
  lines,
  job: { setupMinutes: 15, cleanupMinutes: 15, accessNotes: [] },
  confidence: 'medium',
  model: 'fake-model',
});
const run = (estimate: QuoteEstimate, script: FakeModelScript = {}) => {
  const llm = createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000), ...script });
  return priceEstimate(
    { estimate },
    { settings: DEFAULT_PRICING_SETTINGS, skuLookup: createFixtureSkuLookup(), llm, retryDelayMs: 0 },
  ).then((priced) => ({ priced, llm }));
};

describe('priceEstimate', () => {
  it('prices the measured minutes plus one shared allowance, through the engine, with a band from the range', async () => {
    const { priced, llm } = await run(estimateOf([tap, shelves]));
    // Point, low and high: three engine runs.
    expect(llm.callsFor('price_lines')).toHaveLength(3);
    // 30 minutes of setup and cleanup for the job, shared 60:90.
    expect(priced.lines.map((l) => l.basis.allowanceMinutes)).toEqual([12, 18]);
    expect(priced.lines.map((l) => l.priced.timeEstimateMinutes)).toEqual([72, 108]);
    expect(priced.lines.map((l) => l.basis.minutes)).toEqual([60, 90]);
    expect(llm.callsFor('price_lines')[0]?.user).toContain('est: 72min');

    const [a, b] = priced.lines;
    expect(a).toMatchObject({ suggestedPence: 9_000 + 1_100, checkThis: false, reason: null });
    expect(a?.basis).toMatchObject({
      labourPence: 9_000,
      materialsCostPence: 899,
      materialsWithMarginPence: 1_100,
      marginPercent: 27,
      timeSource: 'model',
      confidence: 'high',
    });
    // The labour scaled by the minutes range (57 to 92 of 72 engine minutes); materials do not move.
    expect(a?.bandLowPence).toBe(Math.round((9_000 * 57) / 72) + 1_100);
    expect(a?.bandHighPence).toBe(Math.round((9_000 * 92) / 72) + 1_100);
    expect(b?.bandLowPence).toBeLessThan(b?.suggestedPence ?? 0);

    // The total is the engine's: labour less 8% of it, plus materials.
    expect(priced.totals).toMatchObject({
      labourPence: 21_000,
      discountPence: 1_700,
      materialsWithMarginPence: 1_100,
      totalPence: 20_400,
    });
    // All of the materials plus 30% of the rest, to the pound.
    expect(priced.totals.depositPence).toBe(6_900);
    expect(priced.totals.bandLowPence).toBeLessThan(20_400);
    expect(priced.totals.bandHighPence).toBeGreaterThan(20_400);
    expect(priced.signals.materialsSupply).toBe('we_supply');
    expect(priced.rules).toContain('batch discount 8% (engine)');
  });

  it('prices a line nothing measured from the reference rate for sixty minutes, inside the guardrails, and flags it', async () => {
    const unmeasured = line({
      lineId: 'line_3',
      title: 'Ease the back door',
      category: 'door_fitting',
      confidence: 'low',
      timeSource: 'fallback',
      reasoning: 'the estimator gave no usable time for this line',
    });
    const { priced } = await run(estimateOf([tap, unmeasured]));
    const [, b] = priced.lines;
    expect(b).toMatchObject({
      checkThis: true,
      reason: `no time estimate for "Ease the back door": priced at the door_fitting reference rate for ${FALLBACK_MINUTES} min — check this`,
    });
    expect(b?.priced).toMatchObject({
      priceBasis: 'reference',
      timeEstimateMinutes: 60,
      guardedPricePence: 6_000,
      floorPence: 6_000,
    });
    // The whole allowance goes to the line that was measured.
    expect(priced.lines.map((l) => l.basis.allowanceMinutes)).toEqual([30, 0]);
    expect(b?.basis.timeSource).toBe('fallback');
  });

  it('when the estimator failed, prices every line from the reference rate with no model call, each flagged with the failure', async () => {
    const estimate = fallbackEstimate(
      [
        { lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' },
        { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
      ],
      'the model is down',
    );
    const { priced, llm } = await run(estimate);
    expect(llm.calls).toEqual([]);
    expect(priced.lines.every((l) => l.checkThis)).toBe(true);
    expect(priced.lines[0]?.reason).toBe(
      'estimator failed: the model is down; priced at the plumbing_minor reference rate for 60 min — check this',
    );
    expect(priced.lines.map((l) => l.priced.guardedPricePence)).toEqual([6_000, 6_000]);
    expect(priced.result.modelFallback).toBe(false);
  });

  it('flags every line the model should have priced when the pricing model could not be used', async () => {
    const { priced } = await run(estimateOf([tap, shelves]), {
      priceLines: () => {
        throw new Error('the model is down');
      },
    });
    expect(priced.result.modelFallback).toBe(true);
    expect(priced.lines.map((l) => [l.checkThis, l.reason])).toEqual([
      [true, MODEL_FALLBACK_REASON],
      [true, MODEL_FALLBACK_REASON],
    ]);
  });

  it('flags a low-confidence line, and a catalogue line takes its price and minutes from the catalogue', async () => {
    const unsure = { ...shelves, confidence: 'low' as const, reasoning: 'could not tell the wall type' };
    const catalogue = line({
      lineId: 'line_4',
      title: 'Reseal the bath',
      category: 'silicone_sealant',
      sku: { code: 'SEAL-BATH-01' },
    });
    const { priced } = await run(estimateOf([unsure, catalogue]));
    expect(priced.lines[0]).toMatchObject({
      checkThis: true,
      reason: 'low confidence: could not tell the wall type',
    });
    expect(priced.lines[1]).toMatchObject({
      suggestedPence: 6_500,
      bandLowPence: 6_500,
      bandHighPence: 6_500,
      checkThis: false,
    });
    expect(priced.lines[1]?.basis).toMatchObject({
      minutes: 45,
      allowanceMinutes: 0,
      timeSource: 'catalogue',
    });
    expect(priced.lines[1]?.priced.priceBasis).toBe('catalogue');
  });
});

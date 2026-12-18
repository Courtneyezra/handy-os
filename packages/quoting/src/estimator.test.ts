/**
 * The estimator: its belt refuses a price, its fold prefers history, and a failure still leaves
 * something to price. A scripted runner stands in for the model.
 */
import { describe, expect, it } from 'vitest';
import {
  buildEstimatorBelt,
  compactBuildInput,
  EmptyIntakeError,
  estimateOrFallback,
  fallbackEstimate,
  findMoneyInText,
  findPriceFields,
  foldEstimateLines,
  historyRange,
  keywordsFor,
  runEstimate,
  type EstimateDeps,
  type IntakeLine,
} from './estimator';
import { OutputLimitError } from './model';
import { createFakeRunner, createFixtureSkuLookup, type ToolCaller } from './testing';

const skuLookup = createFixtureSkuLookup();
const allowance = { setupMinutes: 15, cleanupMinutes: 15 };
const intake: IntakeLine[] = [
  {
    lineId: 'line_1',
    title: 'Fix the dripping kitchen tap',
    detail: 'mixer tap, drips from the spout',
    category: 'plumbing_minor',
    assumptions: ['isolation valve works'],
  },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];
const goodBuild = {
  lines: [
    {
      lineIndex: 0,
      category: 'plumbing_minor',
      time: {
        minutes: 60,
        confidence: 'high',
        rangeMinutes: [45, 80],
        note: 'cartridge swap, straightforward',
      },
      materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
      procedure: ['Isolate water — turn off the valve under the sink.'],
      assumptions: ['standard 35mm cartridge'],
      flags: ['occupied'],
    },
    { lineIndex: 1, time: { minutes: 90, confidence: 'medium' }, flags: ['unknown_substrate', 'ladder'] },
  ],
  quoteNotes: ['Parking on the street.'],
};
const deps = (
  script: (call: ToolCaller, attempt: number) => Promise<void>,
): EstimateDeps & { runner: ReturnType<typeof createFakeRunner> } => ({
  runner: createFakeRunner((call, _request, attempt) => script(call, attempt)),
  skuLookup,
  allowance,
});

describe('the belt: never a price', () => {
  it('finds a price by its key, wherever it is, and money in free text', () => {
    expect(
      findPriceFields({
        lines: [
          {
            lineIndex: 0,
            pricePence: 9000,
            time: { minutes: 60 },
            materials: [{ skuCode: 'X', quantity: 1, unitCostPence: 5 }],
          },
        ],
        total: 1,
      }),
    ).toEqual(['lines[0].pricePence', 'lines[0].materials[0].unitCostPence', 'total']);
    for (const key of [
      'price',
      'labourPence',
      'linePrice',
      'quoteTotal',
      'charge',
      'suggested_price',
      'amount',
      'materialsCost',
    ])
      expect(findPriceFields({ [key]: 1 }), key).toEqual([key]);
    expect(findPriceFields(goodBuild)).toEqual([]);
    expect(
      findMoneyInText({
        lines: [{ unresolved: 'needs about £40 of pipe', time: { note: 'roughly 60 quid job' } }],
      }),
    ).toEqual(['lines[0].unresolved', 'lines[0].time.note']);
    expect(findMoneyInText(goodBuild)).toEqual([]);
  });

  it('refuses a submission that carries a price, in a field or in words, and keeps the last clean one', async () => {
    const belt = buildEstimatorBelt(skuLookup);
    const submit = belt.tools.find((t) => t.name === 'submit_build');
    await expect(submit?.run({ ...goodBuild, totalPence: 15_000 })).rejects.toThrow(
      /never outputs a price. Remove totalPence/,
    );
    await expect(
      submit?.run({ lines: [{ ...goodBuild.lines[0], unresolved: 'about £30 of fittings' }] }),
    ).rejects.toThrow(/never outputs a price/);
    expect(belt.getBuild()).toBeNull();
    await expect(submit?.run(goodBuild)).resolves.toEqual({ accepted: true, lines: 2 });
    expect(belt.getBuild()?.lines).toHaveLength(2);
  });

  it('refuses a material that is not on the price list, and a build that is not the shape asked for', async () => {
    const belt = buildEstimatorBelt(skuLookup);
    const submit = belt.tools.find((t) => t.name === 'submit_build');
    await expect(
      submit?.run({
        lines: [
          {
            lineIndex: 0,
            time: { minutes: 30 },
            materials: [{ skuCode: 'SOMETHING-FROM-THE-WEB', quantity: 1 }],
          },
        ],
      }),
    ).rejects.toThrow(/SOMETHING-FROM-THE-WEB is not on the price list/);
    await expect(submit?.run({ lines: [{ lineIndex: 0, time: { minutes: -5 } }] })).rejects.toThrow(
      /not the shape asked for/,
    );
    await expect(submit?.run({ lines: [] })).rejects.toThrow(/not the shape asked for/);
    expect(belt.getBuild()).toBeNull();
  });

  it('searches the price list without ever returning a cost', async () => {
    const search = buildEstimatorBelt(skuLookup).tools.find((t) => t.name === 'search_price_list');
    const found = (await search?.run({ query: 'ceramic tap cartridge' })) as Array<Record<string, unknown>>;
    expect(found[0]).toEqual({
      skuCode: 'MAT-TAP-CART-35',
      name: '35mm ceramic tap cartridge',
      category: 'plumbing_minor',
      unit: 'each',
    });
    expect(findPriceFields(found)).toEqual([]);
    // A withdrawn item is not on the list.
    expect(await search?.run({ query: 'supplier no longer sells' })).toEqual([]);
  });

  it('cuts a submission down to the compact shape without adding a field', () => {
    const long = Array.from({ length: 9 }, (_, i) => `Step ${i}. And more words here.`);
    const compact = compactBuildInput({
      lines: [
        {
          lineIndex: 0,
          procedure: long,
          assumptions: long,
          materials: long,
          time: { minutes: 5, note: 'x'.repeat(500) },
        },
      ],
    }) as {
      lines: Array<{
        procedure: string[];
        assumptions: string[];
        materials: unknown[];
        time: { note: string };
      }>;
    };
    expect(compact.lines[0]?.procedure).toEqual(['Step 0.', 'Step 1.', 'Step 2.', 'Step 3.']);
    expect(compact.lines[0]?.assumptions).toHaveLength(4);
    expect(compact.lines[0]?.materials).toHaveLength(8);
    expect(compact.lines[0]?.time.note).toHaveLength(200);
  });
});

describe('the fold', () => {
  it('preserves handyman review metadata through normal and fallback estimation without changing customer fields', () => {
    const reviewNote = 'The desk read possibly excluded work; the assigned handyman must decide';
    const lines = [{ ...intake[0]!, reviewNote }];
    for (const estimate of [
      foldEstimateLines(lines, { lines: goodBuild.lines }, [null]),
      fallbackEstimate(lines, 'failed').lines,
    ]) {
      expect(estimate[0]!.reviewNote).toBe(reviewNote);
      expect(
        [estimate[0]!.title, ...estimate[0]!.assumptions, ...estimate[0]!.notIncluded].join(' '),
      ).not.toContain(reviewNote);
    }
  });

  it('carries the intake’s sub-categories of the line’s category through normal and fallback estimation', () => {
    const lines = [{ ...intake[0]!, category: 'plumbing_minor', subcategories: ['taps', 'light_fittings'] }];
    for (const estimate of [
      foldEstimateLines(lines, { lines: goodBuild.lines }, [null]),
      fallbackEstimate(lines, 'failed').lines,
    ])
      // A skill of another category is dropped, as for any other filed line.
      expect(estimate[0]!.subcategories).toEqual(['taps']);
  });

  it('never lets a model flag mark a line as a moved-over one, which would change its tax treatment', () => {
    const lines = [{ ...intake[0]! }];
    const build = { lines: [{ ...goodBuild.lines[0]!, flags: ['imported', 'occupied'] }] };
    expect(foldEstimateLines(lines, build, [null])[0]!.flags).toEqual(['occupied']);
  });

  it('history wins with three or more samples; the model’s range otherwise; no line is a fallback', () => {
    expect(historyRange([50, 70])).toBeNull();
    expect(historyRange([40, 60, 80, 100, 0, Number.NaN])).toEqual({ median: 70, q1: 55, q3: 85, n: 4 });
    expect(keywordsFor('Fix the dripping kitchen tap', 'mixer tap')).toEqual([
      'dripping',
      'kitchen',
      'tap',
      'mixer',
    ]);

    const [a, b, c] = foldEstimateLines(
      [...intake, { lineId: 'line_3', title: 'Something else' }],
      { lines: goodBuild.lines },
      [historyRange([40, 50, 60, 70, 80, 90]), null, null],
    );
    expect(a).toMatchObject({
      timeSource: 'history',
      minutesPoint: 65,
      minutesLow: 53,
      minutesHigh: 78,
      confidence: 'high',
      category: 'plumbing_minor',
      modelMinutes: 60,
      notIncluded: [],
      addedFromThread: false,
    });
    expect(a?.reasoning).toMatch(/^6 similar jobs in the last 12 months: median 65 min/);
    expect(a?.assumptions).toEqual(['isolation valve works', 'standard 35mm cartridge']);
    expect(a?.materials).toEqual([{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }]);
    // No range given: 80% to 130% of the model's minutes.
    expect(b).toMatchObject({
      timeSource: 'model',
      minutesPoint: 90,
      minutesLow: 72,
      minutesHigh: 117,
      confidence: 'medium',
      category: 'shelving',
      modelMinutes: 90,
    });
    expect(c).toMatchObject({
      timeSource: 'fallback',
      minutesPoint: 0,
      confidence: 'low',
      category: 'other',
      modelMinutes: null,
    });
  });
});

describe('running the estimator', () => {
  it('researches, is refused a price, resubmits clean, and returns an estimate with no price in it', async () => {
    const d = deps(async (call) => {
      await call('search_price_list', { query: 'tap cartridge' });
      await expect(
        call('submit_build', {
          ...goodBuild,
          lines: goodBuild.lines.map((l) => ({ ...l, pricePence: 8_000 })),
        }),
      ).rejects.toThrow(/Refused/);
      await call('submit_build', goodBuild);
    });
    const estimate = await runEstimate(intake, d);
    expect(estimate.status).toBe('complete');
    expect(estimate.lines.map((l) => [l.lineId, l.timeSource, l.minutesPoint])).toEqual([
      ['line_1', 'model', 60],
      ['line_2', 'model', 90],
    ]);
    expect(estimate.job).toEqual({
      setupMinutes: 15,
      cleanupMinutes: 15,
      accessNotes: ['Parking on the street.', 'occupied', 'ladder'],
    });
    expect(estimate.confidence).toBe('medium');
    expect(findPriceFields(estimate)).toEqual([]);
    const [request] = d.runner.requests;
    expect(request?.system).toContain('You measure, the pricing engine prices.');
    expect(request?.goal).toContain(
      '1. Fix the dripping kitchen tap — mixer tap, drips from the spout [plumbing_minor]',
    );
    expect(request?.maxTokens).toBe(16_000);
  });

  it('uses history when there are three or more similar jobs', async () => {
    const d = deps(async (call) => void (await call('submit_build', goodBuild)));
    const estimate = await runEstimate(intake, {
      ...d,
      history: async (category) => (category === 'shelving' ? [80, 100, 120] : []),
    });
    expect(estimate.lines.map((l) => l.timeSource)).toEqual(['model', 'history']);
    expect(estimate.lines[1]).toMatchObject({ minutesPoint: 100, minutesLow: 90, minutesHigh: 110 });
  });

  it('retries once when the model runs out of output, telling it to submit what it has', async () => {
    const d = deps(async (call, attempt) => {
      if (attempt === 1) throw new OutputLimitError();
      await call('submit_build', goodBuild);
    });
    const estimate = await runEstimate(intake, d);
    expect(estimate.status).toBe('complete');
    expect(d.runner.requests).toHaveLength(2);
    expect(d.runner.requests[1]?.goal).toContain('Do NOT research any further');
  });

  it('a failed estimator still leaves every line to price: fallback lines carrying the failure', async () => {
    const down = deps(async () => {
      throw new Error('the model is down');
    });
    await expect(runEstimate(intake, down)).rejects.toThrow('the model is down');
    const estimate = await estimateOrFallback(intake, down);
    expect(estimate).toMatchObject({ status: 'failed', error: 'the model is down', confidence: 'low' });
    expect(estimate.lines.map((l) => [l.timeSource, l.minutesPoint, l.reasoning])).toEqual([
      ['fallback', 0, 'estimator failed: the model is down'],
      ['fallback', 0, 'estimator failed: the model is down'],
    ]);
    expect(fallbackEstimate(intake, 'x').job).toEqual({
      setupMinutes: 0,
      cleanupMinutes: 0,
      accessNotes: [],
    });
    await expect(estimateOrFallback([], down)).rejects.toBeInstanceOf(EmptyIntakeError);
  });
});

/**
 * The price table and the pence arithmetic (./cost.ts).
 * Pure module, no database.
 */
import { describe, it, expect } from 'vitest';
import {
  computeCostPence,
  computeCostUsd,
  computeCallCostPence,
  priceForModel,
  USD_TO_GBP,
  webSearchRequestsOf,
  WEB_SEARCH_USD_PER_1000,
  MODEL_PRICES_USD_PER_MTOK,
  CACHE_READ_MULTIPLIER,
  takesCacheMarks,
  CACHE_WRITE_MULTIPLIER,
  CACHE_WRITE_HOUR_MULTIPLIER,
  type TokenUsage,
} from './cost';
import { GATEWAY_SLUGS } from './gateway';

const zero: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe('computeCostPence', () => {
  it('prices a million Haiku 4.5 input tokens at $1 → 78p', () => {
    expect(computeCostPence({ ...zero, inputTokens: 1_000_000 }, 'claude-haiku-4-5')).toBe(78);
  });

  it('prices Sonnet 5 input and output at $2 / $10 per MTok', () => {
    // 500k in ($1) + 100k out ($1) = $2 → £1.56 → 156p
    expect(
      computeCostPence({ ...zero, inputTokens: 500_000, outputTokens: 100_000 }, 'claude-sonnet-5'),
    ).toBe(156);
  });

  it('prices Opus 5 at $5 / $25 per MTok', () => {
    // 200k in ($1) + 40k out ($1) = $2 → 156p
    expect(computeCostPence({ ...zero, inputTokens: 200_000, outputTokens: 40_000 }, 'claude-opus-5')).toBe(
      156,
    );
  });

  it('bills cache reads at 10% of the input rate', () => {
    // 1M cache-read tokens on Sonnet: $2 × 0.10 = $0.20 → 15.6p → 16p
    expect(computeCostPence({ ...zero, cacheReadTokens: 1_000_000 }, 'claude-sonnet-5')).toBe(16);
    expect(computeCostUsd({ ...zero, cacheReadTokens: 1_000_000 }, 'claude-sonnet-5')).toBeCloseTo(0.2, 10);
  });

  it('bills cache writes at 125% of the input rate', () => {
    expect(computeCostUsd({ ...zero, cacheWriteTokens: 1_000_000 }, 'claude-haiku-4-5')).toBeCloseTo(
      1.25,
      10,
    );
  });

  it('returns 0 for an empty run and null for an unpriced model', () => {
    expect(computeCostPence(zero, 'claude-sonnet-5')).toBe(0);
    expect(computeCostPence({ ...zero, inputTokens: 1000 }, 'gpt-4o')).toBeNull();
    expect(computeCostPence({ ...zero, inputTokens: 1000 }, null)).toBeNull();
    expect(priceForModel('claude-opus-5')?.family).toBe('opus-5');
  });

  it('matches model ids by family regardless of date suffix', () => {
    expect(priceForModel('claude-haiku-4-5-20251001')?.family).toBe('haiku-4-5');
    expect(computeCostPence({ ...zero, inputTokens: 1_000_000 }, 'claude-haiku-4-5-20251001')).toBe(
      Math.round(1 * USD_TO_GBP * 100),
    );
  });

  it('rounds to whole pence', () => {
    // 1 input token on Haiku: $0.000001 → ~0.0000078 £ → 0p
    expect(computeCostPence({ ...zero, inputTokens: 1 }, 'claude-haiku-4-5')).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 0.4 (8 Sep 2026): the published rates, as a FIXTURE.
//
// The audit (S12) found two price tables that disagreed, and the wrong one was the one the
// activity page showed. There is now one table, and this is its contract: the rate for every
// model the codebase actually calls, written out by hand from the provider's published pricing on
// the day the table was last read. A model change, a re-tier, or a hand-edit of the table fails
// HERE, loudly, instead of quietly re-pricing months of run rows.
//
// Sources, read 8 Sep 2026:
//   Anthropic's published per-million rates — Haiku 4.5 $1 / $5, Sonnet 5 $2 / $10,
//     Opus 5 $5 / $25; prompt caching bills reads at 10% of input and writes at 125%.
//     Sonnet 4.5 is off the current-models list; $3 / $15 is the Sonnet 4.x rate (the same as
//     Sonnet 4.6, which is still listed), and it is the ONE dated model this repo still calls.
//   Gemini 3.6 Flash $0.75 / $3.75 per million "through December 31, 2026", then $1.50 / $7.50
//     — carried over from T14 (7 Sep 2026), which read Google's paid-tier pricing page; not
//     re-read here. RAISE THE TABLE AND THIS FIXTURE ON 1 JANUARY 2027.
// ---------------------------------------------------------------------------------------------

/** model id actually called in this repo → its published USD-per-million rate. */
const PUBLISHED_USD_PER_MTOK: ReadonlyArray<
  readonly [string, { input: number; output: number; family: string }]
> = [
  // The spine and the agents (server/llm.ts FAST_MODEL / SCOPER_MODEL / VERIFIER_MODEL).
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, family: 'haiku-5-5' }],
  ['claude-sonnet-5-5', { input: 2, output: 10, family: 'sonnet-5-5' }],
  ['claude-opus-5-5', { input: 4, output: 20, family: 'opus-5-5' }],
  ['claude-haiku-4-5', { input: 1, output: 5, family: 'haiku-4-5' }],
  ['claude-haiku-4-5-20251001', { input: 1, output: 5, family: 'haiku-4-5' }],
  ['claude-sonnet-5', { input: 2, output: 10, family: 'sonnet-5' }],
  ['claude-opus-5', { input: 5, output: 25, family: 'opus-5' }],
  // The comms-v2 composer (./clients.ts).
  ['claude-fable-5-1', { input: 10, output: 50, family: 'fable-5-1' }],
  // The one dated model left: /api/pricing/parse-job (server/job-parser.ts).
  ['claude-sonnet-4-5-20250929', { input: 3, output: 15, family: 'sonnet-4-5' }],
  // The describer (server/spine/tools/describe-video.ts, T14).
  ['gemini-3.6-flash', { input: 0.75, output: 3.75, family: 'gemini-3.6-flash' }],
  // The media model a deploy may name instead (HANDY_MODEL_MEDIA), at the gateway's rate read 22 Oct 2026.
  ['gemini-3.1-pro-preview', { input: 2, output: 12, family: 'gemini-3.1-pro' }],
  // The gateway's spelling of the same models, which is how it reports the model that served a call.
  ['anthropic/claude-haiku-5.5', { input: 0.1, output: 0.5, family: 'haiku-5-5' }],
  ['anthropic/claude-sonnet-5.5-20261001', { input: 2, output: 10, family: 'sonnet-5-5' }],
  ['anthropic/claude-opus-5.5', { input: 4, output: 20, family: 'opus-5-5' }],
  ['anthropic/claude-haiku-4.5', { input: 1, output: 5, family: 'haiku-4-5' }],
  ['google/gemini-3.6-flash', { input: 0.75, output: 3.75, family: 'gemini-3.6-flash' }],
  ['google/gemini-3.1-pro-preview', { input: 2, output: 12, family: 'gemini-3.1-pro' }],
  ['google/gemini-4-hydrogen', { input: 1.5, output: 7.5, family: 'gemini-4-hydrogen' }],
];

describe("the price table matches the provider's published rates (0.4)", () => {
  it.each(PUBLISHED_USD_PER_MTOK)('%s is priced at the published rate', (model, published) => {
    const price = priceForModel(model);
    expect(price, `${model} is called in this repo but is not in the price table`).not.toBeNull();
    expect(price!.family).toBe(published.family);
    expect(price!.input).toBe(published.input);
    expect(price!.output).toBe(published.output);
  });

  it('the cache multipliers are the published prompt-caching terms', () => {
    expect(CACHE_READ_MULTIPLIER).toBe(0.1);
    expect(CACHE_WRITE_MULTIPLIER).toBe(1.25);
  });

  it('every model the gateway can reach is priced, as our id and as the gateway spells it, at the same row', () => {
    for (const [id, slug] of Object.entries(GATEWAY_SLUGS)) {
      expect(priceForModel(id), `${id} is reachable but unpriced`).not.toBeNull();
      expect(priceForModel(slug)?.family, `${slug} is priced as another model`).toBe(
        priceForModel(id)?.family,
      );
    }
  });

  it('Sonnet 4.5 is NOT priced as Sonnet 5 — the dated row must win on order', () => {
    expect(priceForModel('claude-sonnet-4-5-20250929')?.family).toBe('sonnet-4-5');
    expect(priceForModel('claude-sonnet-5')?.family).toBe('sonnet-5');
  });

  it('every row in the table is covered by the fixture, so a new model cannot be added unpinned', () => {
    const pinned = new Set(PUBLISHED_USD_PER_MTOK.map(([, p]) => p.family));
    for (const row of MODEL_PRICES_USD_PER_MTOK) {
      expect(pinned, `price table row '${row.family}' has no published-rate fixture`).toContain(row.family);
    }
  });
});

describe('cache rates per model', () => {
  it("bills Gemini 4 Hydrogen's cache read at the gateway's listed $0.075 per million", () => {
    expect(computeCostUsd({ ...zero, cacheReadTokens: 1_000_000 }, 'gemini-4-hydrogen')).toBeCloseTo(
      0.075,
      10,
    );
  });

  it('bills Hydrogen cache writes at its listed storage rate, not at Anthropic 125% of input', () => {
    expect(computeCostUsd({ ...zero, cacheWriteTokens: 1_000_000 }, 'google/gemini-4-hydrogen')).toBeCloseTo(
      0.0833,
      10,
    );
  });

  it('bills a Claude one-hour write at twice the input rate', () => {
    expect(computeCostUsd({ ...zero, cacheWriteTokens: 1_000_000 }, 'claude-sonnet-5-5', '1h')).toBeCloseTo(
      4,
      10,
    );
  });

  it('sends cache marks to Claude and to no other company, and to no unpriced model', () => {
    expect(takesCacheMarks('claude-opus-5-5')).toBe(true);
    expect(takesCacheMarks('anthropic/claude-haiku-5.5')).toBe(true);
    expect(takesCacheMarks('gemini-4-hydrogen')).toBe(false);
    expect(takesCacheMarks('gemini-3.6-flash')).toBe(false);
    expect(takesCacheMarks('gpt-4o')).toBe(false);
  });
});

describe('computeCallCostPence', () => {
  it('keeps the fraction of a penny a single call costs, which the whole-pence figure reads as free', () => {
    // The router's usual call: 2,474 in + 86 out on Haiku = $0.002904 → 0.2265p.
    const usage = { ...zero, inputTokens: 2474, outputTokens: 86 };
    expect(computeCostPence(usage, 'claude-haiku-4-5')).toBe(0);
    expect(computeCallCostPence(usage, 'claude-haiku-4-5')).toBeCloseTo(0.226512, 6);
  });

  it('adds the web search fee, $10 per 1,000 searches, on top of the tokens', () => {
    expect(WEB_SEARCH_USD_PER_1000).toBe(10);
    // 60,000 input + 1,500 output on Sonnet 5 = $0.135; three searches = $0.03; $0.165 → 12.87p.
    const usage = { ...zero, inputTokens: 60_000, outputTokens: 1_500 };
    expect(computeCallCostPence(usage, 'claude-sonnet-5', 3)).toBeCloseTo(12.87, 6);
    expect(
      computeCallCostPence(usage, 'claude-sonnet-5', 3)! - computeCallCostPence(usage, 'claude-sonnet-5')!,
    ).toBeCloseTo(3 * 0.01 * USD_TO_GBP * 100, 6);
  });

  it('prices a Gemini photo description from its own row', () => {
    expect(
      computeCallCostPence({ ...zero, inputTokens: 1_000, outputTokens: 400 }, 'gemini-3.6-flash'),
    ).toBeCloseTo((0.00075 + 0.0015) * USD_TO_GBP * 100, 6);
  });

  it('is null for a model nobody can price, searches or not', () => {
    expect(computeCallCostPence({ ...zero, inputTokens: 10 }, 'some-new-model', 2)).toBeNull();
  });
});

describe('webSearchRequestsOf', () => {
  it('reads the searches a response ran from its usage block, and 0 where it ran none', () => {
    expect(webSearchRequestsOf({ input_tokens: 5, server_tool_use: { web_search_requests: 3 } })).toBe(3);
    expect(webSearchRequestsOf({ input_tokens: 5 })).toBe(0);
    expect(webSearchRequestsOf(null)).toBe(0);
    expect(webSearchRequestsOf({ server_tool_use: { web_search_requests: 'x' } })).toBe(0);
  });
});

it('prices one-hour cache writes at twice input and preserves five-minute pricing', () => {
  const usage = { ...zero, cacheWriteTokens: 1000 };
  expect(CACHE_WRITE_HOUR_MULTIPLIER).toBe(2);
  expect(computeCostUsd(usage, 'claude-sonnet-5-5', '1h')).toBe(0.004);
  expect(computeCostUsd(usage, 'claude-sonnet-5-5', '5m')).toBe(0.0025);
  expect(computeCallCostPence(usage, 'claude-sonnet-5-5', 0, '1h')).toBeCloseTo(0.312);
  expect(computeCallCostPence(usage, 'claude-sonnet-5-5')).toBeCloseTo(0.195);
});

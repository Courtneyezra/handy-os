import { USD_TO_GBP } from '@handy-os/domain';
/**
 * Model pricing → pence. Pure (no db, no network) so the runner can import it and vitest can
 * pin the arithmetic. Prices are USD per million tokens as of Oct 2026. Each row carries its own cache read
 * and write rates (Claude: reads 10% of input, writes 125% for five minutes or 200% for one hour,
 * selected by the request TTL) and whether its company takes cache marks. FX is a fixed 1 USD = 0.78 GBP: cost_pence is an operating
 * signal for the desk and the daily caps, not an invoice.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelPrice {
  family:
    | 'haiku-5-5'
    | 'sonnet-5-5'
    | 'opus-5-5'
    | 'haiku-4-5'
    | 'sonnet-4-5'
    | 'sonnet-5'
    | 'opus-5'
    | 'fable-5-1'
    | 'gemini-3.6-flash'
    | 'gemini-3.1-pro'
    | 'gemini-4-hydrogen';
  match: RegExp;
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
  /** USD per million cached input tokens read. */
  cacheRead: number;
  /** USD per million input tokens written to the cache for five minutes. */
  cacheWrite5m: number;
  /** USD per million input tokens written to the cache for one hour. */
  cacheWrite1h: number;
  /**
   * Whether the model's company takes the request's cache marks (`cache_control`). A family that
   * caches by itself is sent none: its reads and writes are counted from the usage it reports.
   */
  takesCacheMarks: boolean;
}

export const CACHE_READ_MULTIPLIER = 0.1;
export const CACHE_WRITE_MULTIPLIER = 1.25;
export const CACHE_WRITE_HOUR_MULTIPLIER = 2;

/** Anthropic's published cache rates: reads at 10% of input, writes at 125% (five minutes) or 200% (one hour). */
const claudeCache = (input: number, cacheRead = input * CACHE_READ_MULTIPLIER) => ({
  cacheRead,
  cacheWrite5m: input * CACHE_WRITE_MULTIPLIER,
  cacheWrite1h: input * CACHE_WRITE_HOUR_MULTIPLIER,
  takesCacheMarks: true,
});

// ORDER MATTERS: priceForModel takes the FIRST match, so a dated id must come before the family
// it would otherwise fall into. `claude-sonnet-4-5-*` is not Sonnet 5 and is not priced like it.
// Each generation matches with a dash or a dot, because the gateway spells our `claude-haiku-5-5`
// as `anthropic/claude-haiku-5.5` and reports it that way: read with a dash alone, a gateway call
// fell through to the older family's row and Haiku 5.5 was metered at ten times its price.
/**
 * Google caches a prompt prefix by itself and takes no marks. The gateway lists a cache read at 10%
 * of the input rate and a small per-token storage charge where Anthropic bills a write; both are the
 * gateway's listed rates for the model (read 18 Dec 2026), and the storage charge has no one-hour variant.
 */
const geminiCache = (cacheRead: number, cacheWrite: number) => ({
  cacheRead,
  cacheWrite5m: cacheWrite,
  cacheWrite1h: cacheWrite,
  takesCacheMarks: false,
});

export const MODEL_PRICES_USD_PER_MTOK: readonly ModelPrice[] = [
  // The lineup of TECHNICAL-DECISIONS.md decision 6, at Anthropic's published rates (Oct 2026).
  // Haiku 5.5 is a tenth of Haiku 4.5's price for prompts up to 100K tokens, which every desk call is.
  { family: 'haiku-5-5', match: /haiku-5[-.]5/i, input: 0.1, output: 0.5, ...claudeCache(0.1) },
  { family: 'sonnet-5-5', match: /sonnet-5[-.]5/i, input: 2, output: 10, ...claudeCache(2) },
  { family: 'opus-5-5', match: /opus-5[-.]5/i, input: 4, output: 20, ...claudeCache(4, 0.2) },
  { family: 'haiku-4-5', match: /haiku/i, input: 1, output: 5, ...claudeCache(1) },
  // 0.4 (8 Sep 2026): the one dated model still called anywhere — /api/pricing/parse-job
  // (server/job-parser.ts, `claude-sonnet-4-5-20250929`). Anthropic's published Sonnet 4.5 rate,
  // $3 / $15 per M, which is NOT the Sonnet 5 rate below. Before this row it was priced as
  // Sonnet 5 and understated by a third. Pinned in agent-cost.test.ts.
  { family: 'sonnet-4-5', match: /sonnet-4[-.]5/i, input: 3, output: 15, ...claudeCache(3) },
  { family: 'sonnet-5', match: /sonnet/i, input: 2, output: 10, ...claudeCache(2) },
  { family: 'opus-5', match: /opus/i, input: 5, output: 25, ...claudeCache(5) },
  // The comms-v2 composer (server/comms-v2/desk/models.ts). Anthropic's published Fable 5.1 rate.
  { family: 'fable-5-1', match: /fable/i, input: 10, output: 50, ...claudeCache(10) },
  // Phase 4 describe_video, on Gemini 3.6 Flash since T14 (7 Sep 2026). Google's pricing page,
  // paid tier, read that day: $0.75 / M input (text, image and video alike), $3.75 / M output
  // "through December 31, 2026", then $1.50 / $7.50 "starting January 1, 2027" — raise these two
  // numbers then. Output includes the model's thinking tokens (describe-video.ts counts them as
  // output). The old row ($0.10 / $0.40) was a working assumption and was wrong even for 2.5 Flash
  // ($0.30 / $2.50). Every vision run's cost_pence is derived from these two numbers.
  {
    family: 'gemini-3.6-flash',
    match: /gemini.*flash/i,
    input: 0.75,
    output: 3.75,
    ...geminiCache(0.075, 0.0417),
  },
  // Gemini 3.1 Pro, the media description model a deploy may choose instead of Flash
  // (HANDY_MODEL_MEDIA). The gateway's published rate for prompts up to 200K tokens, read 22 Oct
  // 2026: $2 / M input, $12 / M output, thinking tokens billed as output.
  // Gemini 4 Hydrogen, reached through the gateway for the bench only (`GATEWAY_SLUGS`): production
  // refuses it (`production-env.ts`). The gateway's listed rate, read 18 Dec 2026: $1.50 / M input,
  // $7.50 / M output with thinking billed as output, a cache read at 5% of input. Prompts of any
  // length at one rate, as listed.
  {
    family: 'gemini-4-hydrogen',
    match: /gemini-4-hydrogen/i,
    input: 1.5,
    output: 7.5,
    ...geminiCache(0.075, 0.0833),
  },
  { family: 'gemini-3.1-pro', match: /gemini.*pro/i, input: 2, output: 12, ...geminiCache(0.2, 0.375) },
];

export type CacheWriteTtl = '5m' | '1h';

export function cacheWriteTtlOf(request: unknown): CacheWriteTtl {
  if (!request || typeof request !== 'object') return '5m';
  if (Array.isArray(request)) return request.some((item) => cacheWriteTtlOf(item) === '1h') ? '1h' : '5m';
  const node = request as Record<string, unknown>;
  const cache = node.cache_control as { type?: unknown; ttl?: unknown } | undefined;
  if (cache?.type === 'ephemeral' && cache.ttl === '1h') return '1h';
  return ['system', 'tools', 'messages', 'content'].some((key) => cacheWriteTtlOf(node[key]) === '1h')
    ? '1h'
    : '5m';
}
export { USD_TO_GBP, DEEPGRAM_USD_PER_MINUTE, transcriptionCostPence } from '@handy-os/domain';
/**
 * Anthropic's fee for its native web search tool, charged on top of the request's tokens: $10 per
 * 1,000 searches (platform.claude.com/docs/en/about-claude/pricing, read 1 Oct 2026). The response
 * says how many it ran in `usage.server_tool_use.web_search_requests`; a search that errored is not
 * billed and is not counted there. The results themselves are billed as input tokens, so they are
 * already in the usage.
 */
export const WEB_SEARCH_USD_PER_1000 = 10;

export function priceForModel(model: string | null | undefined): ModelPrice | null {
  if (!model) return null;
  return MODEL_PRICES_USD_PER_MTOK.find((p) => p.match.test(model)) ?? null;
}

/** Whether a request to this model carries cache marks; a model that is not priced is sent none. */
export function takesCacheMarks(model: string | null | undefined): boolean {
  return priceForModel(model)?.takesCacheMarks ?? false;
}

/** USD for a run, or null when the model is not priced. */
export function computeCostUsd(
  usage: TokenUsage,
  model: string | null | undefined,
  cacheWriteTtl: CacheWriteTtl = '5m',
): number | null {
  const price = priceForModel(model);
  if (!price) return null;
  const cacheWrite = cacheWriteTtl === '1h' ? price.cacheWrite1h : price.cacheWrite5m;
  const inputUsd =
    (usage.inputTokens * price.input +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * cacheWrite) /
    1_000_000;
  const outputUsd = (usage.outputTokens * price.output) / 1_000_000;
  return inputUsd + outputUsd;
}

/** Whole pence (GBP) for a run, rounded to nearest; null when the model is not priced. */
export function computeCostPence(
  usage: TokenUsage,
  model: string | null | undefined,
  cacheWriteTtl: CacheWriteTtl = '5m',
): number | null {
  const usd = computeCostUsd(usage, model, cacheWriteTtl);
  if (usd == null) return null;
  return Math.round(usd * USD_TO_GBP * 100);
}

/** How many web searches a response's usage block says it ran; 0 for a response that ran none. */
export function webSearchRequestsOf(usage: unknown): number {
  const block = usage as { server_tool_use?: { web_search_requests?: unknown } | null } | null | undefined;
  const n = Number(block?.server_tool_use?.web_search_requests ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * One model call in fractional pence: its tokens at the model's price plus the web search fee for
 * the searches it ran. Fractional, because a whole-penny figure reads most single calls as free;
 * the sum is rounded once, where it is shown. Null when the model is not priced: a call nobody can
 * price is counted as unpriced, never as nothing.
 */
export function computeCallCostPence(
  usage: TokenUsage,
  model: string | null | undefined,
  webSearchRequests = 0,
  cacheWriteTtl: CacheWriteTtl = '5m',
): number | null {
  const usd = computeCostUsd(usage, model, cacheWriteTtl);
  if (usd == null) return null;
  return (usd + (webSearchRequests * WEB_SEARCH_USD_PER_1000) / 1000) * USD_TO_GBP * 100;
}

/**
 * A meter on every model call this process makes, for the eval runners' spend cap.
 *
 * WHY IT EXISTS. On 1 Oct 2026 ten eval runs at once spent about £30 on the test account in a
 * quarter of an hour while their run records said a few pounds between them. The records summed the
 * cost the desk's own run rows carry, and three things never reach those: the Quoting estimator's
 * agent loop, the web searches it makes (a separate Sonnet request with Anthropic's billed search
 * tool, which was most of the money), and a structured call whose answer failed its schema, whose
 * tokens were billed and recorded as zero. A cap cannot be enforced on a figure that misses most of
 * the spend, so the count is taken where the money leaves: the provider clients' own choke points
 * (server/anthropic.ts for every direct Anthropic request, the gateway's one POST, the Gemini call),
 * which see the usage of a call whatever happens to its answer afterwards.
 *
 * OFF UNLESS SWITCHED ON, and only the sandbox door's host and the eval runners switch it on
 * (server/comms-v2/desk/door-host.ts, server/evals/comms-v2/run-spend.ts). In every other process
 * `noteModelCall` returns on its first line: production keeps no list and prices nothing here. Its
 * own ledgers (server/llm-usage.ts, agent_runs) are untouched and are not read by this.
 *
 * Pure: no database, no network, no provider. server/agent-cost.ts is the one price table.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { computeCallCostPence, type TokenUsage, type CacheWriteTtl } from './cost';

export type MeteredProvider = 'anthropic' | 'gateway' | 'gemini';

export interface MeteredCall {
  seq: number;
  at: string;
  provider: MeteredProvider;
  model: string;
  /** What the call was for: the lane it ran in and the shape of the request (`kindOf`). */
  kind: string;
  usage: TokenUsage;
  webSearchRequests: number;
  /** Fractional pence, including search fees; null for unknown models or unusable token usage. */
  costPence: number | null;
}

export interface SpendBucket {
  calls: number;
  pence: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
  /** Calls with unknown prices or unusable usage: counted, but their cost cannot be certified. */
  unpricedCalls: number;
}

export interface SpendReading {
  /** This process's meter: two readers given the same id are reading the same calls. */
  meterId: string;
  /** The last call counted, for a reader's next `after`. */
  cursor: number;
  total: SpendBucket;
  byKind: Record<string, SpendBucket>;
}

/** The most calls a meter keeps; past it the oldest go, so a long-lived door cannot grow without bound. */
export const METER_CALLS_MAX = 50_000;

interface Meter {
  id: string;
  seq: number;
  calls: MeteredCall[];
  label: (() => string | null) | null;
}
let meter: Meter | null = null;
const labels = new AsyncLocalStorage<string>();
/** The provider request as it is about to be sent, for a guard that must price it before it leaves. */
export interface ProviderRequest {
  /** Our own id for the model asked for, as the meter prices it; unpriced when it is not one of ours. */
  model: string;
  /** The exact request body, as it is sent. */
  body: string;
  /** The request's own output limit; null when it states none. */
  maxOutputTokens: number | null;
  /** The most web searches the request lets the provider make. */
  searches: number;
}
interface ProviderGuard {
  before: (request?: ProviderRequest) => void;
  after: (call: MeteredCall, response: unknown) => void;
}
const providerGuards = new AsyncLocalStorage<ProviderGuard>();

export function withProviderSpendGuard<T>(guard: ProviderGuard, fn: () => T): T {
  return providerGuards.run(guard, fn);
}

/** Called by each provider client just before its request is sent; a guard's `before` may throw to stop it. */
export function beforeProviderCall(request?: ProviderRequest): void {
  providerGuards.getStore()?.before(request);
}

export function providerSpendGuardActive(): boolean {
  return providerGuards.getStore() !== undefined;
}

/**
 * Switch the meter on for this process and answer its id. Asking again changes nothing but the
 * label source, when one is given: `label` names the lane a call is being made in (the door hands
 * the trace's own, server/comms-v2/trace.ts `traceLabel`).
 */
export function enableSpendMeter(opts: { label?: () => string | null } = {}): string {
  if (!meter) meter = { id: `meter_${randomUUID()}`, seq: 0, calls: [], label: null };
  if (opts.label) meter.label = opts.label;
  return meter.id;
}

export function spendMeterEnabled(): boolean {
  return meter !== null;
}

/** Run `fn` with every model call inside it counted under `label`; for a call made outside the desk's trace. */
export function withSpendLabel<T>(label: string, fn: () => T): T {
  return labels.run(label, fn);
}

/** What an Anthropic request is, read off the request itself: the billed search tool, a schema's object, a tool loop. */
export function anthropicCallShape(body: unknown): string {
  const request = body as { tools?: unknown; output_config?: { format?: unknown } | null } | null | undefined;
  const tools: unknown[] = Array.isArray(request?.tools) ? request.tools : [];
  const typeOf = (tool: unknown): unknown => (tool as { type?: unknown } | null | undefined)?.type;
  if (
    tools.some((t) => {
      const type = typeOf(t);
      return typeof type === 'string' && type.startsWith('web_search');
    })
  )
    return 'web search';
  if (request?.output_config?.format) return 'structured';
  if (tools.length) return 'agent loop';
  return 'other';
}

/** A call's kind: the lane alone for a lane's own structured call, the lane and the shape for anything else made inside it. */
export function kindOf(label: string | null, shape: string): string {
  if (!label) return shape;
  return shape === 'structured' ? label : `${label}: ${shape}`;
}

const count = (n: unknown): number => {
  const x = Number(n ?? 0);
  return Number.isFinite(x) && x > 0 ? x : 0;
};

/**
 * Count one model call; missing or unusable token usage is unpriced. Metering failures are
 * swallowed, but an opt-in provider guard may throw after recording to stop further requests.
 * A no-op in a process that did not switch the meter on.
 */
export function noteModelCall(call: {
  provider: MeteredProvider;
  model: string;
  shape: string;
  usage: { [K in keyof TokenUsage]?: number | null } | null | undefined;
  webSearchRequests?: number;
  cacheWriteTtl?: CacheWriteTtl;
  response?: unknown;
}): void {
  if (!meter) return;
  let recorded: MeteredCall | undefined;
  try {
    const usage: TokenUsage = {
      inputTokens: count(call.usage?.inputTokens),
      outputTokens: count(call.usage?.outputTokens),
      cacheReadTokens: count(call.usage?.cacheReadTokens),
      cacheWriteTokens: count(call.usage?.cacheWriteTokens),
    };
    const webSearchRequests = count(call.webSearchRequests);
    let label = labels.getStore() ?? null;
    if (!label && meter.label) {
      try {
        label = meter.label();
      } catch {
        label = null;
      }
    }
    recorded = {
      seq: ++meter.seq,
      at: new Date().toISOString(),
      provider: call.provider,
      model: call.model,
      kind: kindOf(label, call.shape),
      usage,
      webSearchRequests,
      costPence:
        call.usage &&
        ['inputTokens', 'outputTokens'].every((key) => {
          const value = call.usage?.[key as keyof TokenUsage];
          return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
        }) &&
        Object.values(call.usage).every(
          (value) => value == null || (Number.isSafeInteger(value) && value >= 0),
        )
          ? computeCallCostPence(usage, call.model, webSearchRequests, call.cacheWriteTtl)
          : null,
    };
    meter.calls.push(recorded);
    if (meter.calls.length > METER_CALLS_MAX) meter.calls.splice(0, meter.calls.length - METER_CALLS_MAX);
  } catch {
    /* not counted */
  }
  if (recorded) providerGuards.getStore()?.after(recorded, call.response);
}

export function emptyBucket(): SpendBucket {
  return {
    calls: 0,
    pence: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
    unpricedCalls: 0,
  };
}

/** `b` added into `a`, in place. */
export function addBucket(a: SpendBucket, b: SpendBucket): SpendBucket {
  for (const k of Object.keys(a) as Array<keyof SpendBucket>) a[k] += count(b?.[k]);
  return a;
}

/** `b`'s kinds added into `a`'s, in place. */
export function addByKind(
  a: Record<string, SpendBucket>,
  b: Record<string, SpendBucket> | null | undefined,
): Record<string, SpendBucket> {
  for (const [kind, bucket] of Object.entries(b ?? {})) addBucket((a[kind] ??= emptyBucket()), bucket);
  return a;
}

/** Everything counted after call `after`, in total and by kind; null in a process with no meter. */
export function spendSince(after = 0): SpendReading | null {
  if (!meter) return null;
  const total = emptyBucket();
  const byKind: Record<string, SpendBucket> = {};
  for (const c of meter.calls) {
    if (c.seq <= after) continue;
    const one: SpendBucket = {
      calls: 1,
      pence: c.costPence ?? 0,
      ...c.usage,
      webSearches: c.webSearchRequests,
      unpricedCalls: c.costPence == null ? 1 : 0,
    };
    addBucket(total, one);
    addBucket((byKind[c.kind] ??= emptyBucket()), one);
  }
  return { meterId: meter.id, cursor: meter.seq, total, byKind };
}

/** Tests only: a process with no meter again. */
export function resetSpendMeterForTests(): void {
  meter = null;
}

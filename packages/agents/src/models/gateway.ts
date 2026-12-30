/**
 * The gateway the model layer routes every model call to by default: OpenRouter.
 *
 * "Can we use openrouter for the ai models on this project so we can be ai agnostic. this applies
 * to all models on the project" (the captain, answer 193, 23 Sep 2026). This file is the gateway
 * half of answer 194's "small translation": `models/layer.ts` decides WHICH route serves a call,
 * and this file is what one of those routes says on the wire. Nothing above the layer knows it
 * exists, and only a process that opted out with `HANDY_MODELS_DIRECT=1` never reaches it
 * (`models/gateway-switch.ts`).
 *
 * What it holds, and why each line is here:
 *
 *   the models         The gateway names a model by its own slug, so one table maps the ids the
 *                      product uses (`desk/models.ts`) to the slug the gateway knows. Answer 193
 *                      changes how a model is reached, never which model runs, so nothing but the
 *                      spelling changes here.
 *   do-not-store       Every call carrying a customer's words is marked do-not-store and
 *   do-not-train       do-not-train (answer 199): `provider.data_collection: 'deny'` and
 *                      `provider.zdr: true`, so the gateway may only route the call to an endpoint
 *                      that neither retains it nor trains on it. Where no compliant provider is
 *                      free the gateway answers that it has no endpoint for that policy, and this
 *                      file reports it as a REFUSAL, not a failure, so it takes the desk's existing
 *                      refusal path (the router's fallback route, the composer's held item) rather
 *                      than quietly going somewhere that would keep the words.
 *   the fallback       The router and the specialists may fall back to another model; the composer
 *                      never may, "because a different model writing in Ben's voice with nobody
 *                      told is worse than a held message" (answer 199). The gateway's own `models`
 *                      list is that fallback: it is sent for a router or specialist call and NOT
 *                      sent for a composer call, so the composer's model failing produces a held
 *                      item and never another model's words.
 *   the reported id    "The exact dated model version is not recoverable through the gateway, so
 *                      the record keeps whatever the gateway reports instead" (answer 199): every
 *                      answer carries the id the gateway served it with, which the layer puts on
 *                      the call record as `reportedModel` beside the route.
 *   the balance        A gateway account with no credit answers 402. That is the alarm's signal
 *                      (answer 198, `models/balance-alarm.ts`), and this file hands it over rather
 *                      than deciding anything about it.
 *
 * Two shapes are served from the one wire call: our own structured call, and one round of the lead
 * agent's tool loop (`step`), the tools in the gateway's function format and the closing answer as
 * its JSON schema. The gateway lists tool calling and structured outputs for every Claude model the
 * desk runs, so the lead agent takes the gateway like every other role.
 *
 * Nothing is read at import time: no key, no client, no network. The suite runs with no
 * credentials present, and `OPENROUTER_API_KEY` is never logged.
 */
import {
  emptyRecord,
  recordFromUsage,
  searchSources,
  SEARCH_PRICE_SYSTEM,
  SEARCH_SYSTEM,
  effortFor,
  supportsEffort,
  withSearchFee,
  type SearchCall,
  type SearchResult,
  type AgentMessage,
  type AgentStepCall,
  type AgentStepResult,
  type AgentToolUse,
  type Effort,
  type ModelUsage,
  type StructuredCall,
  type StructuredResult,
  type ModelClient,
  type ModelRoute,
} from './shape';
import { cacheWriteTtlOf, takesCacheMarks, webSearchRequestsOf } from './cost';
import { cleanProductQuery } from './search-query';
import { GATEWAY_KEY_ENV } from './gateway-switch';
import type { ProviderToolDefinition } from './provider-tools';
import { tell, type BalanceSink } from './balance';
import { noteModelCall, beforeProviderCall, type ProviderRequest } from './spend-meter';
import { type ModelCallRecord } from '@handy-os/desk';
import { strictSchemaOfZod } from './schema-render';

export const GATEWAY_NAME = 'openrouter';
export const GATEWAY_BASE_URL = 'https://openrouter.ai/api/v1';
/** Long enough for a composer call with a full case file, short enough that a hung gateway reaches the standby while the customer is still there. */
export const GATEWAY_TIMEOUT_MS = 90_000;

/**
 * The ids the product uses (`desk/models.ts`, `ported/tools/describe-video.ts`) against the slug
 * the gateway knows each by. One table, because a call site never names either.
 */
export const GATEWAY_SLUGS: Record<string, string> = {
  'claude-haiku-5-5': 'anthropic/claude-haiku-5.5',
  'claude-sonnet-5-5': 'anthropic/claude-sonnet-5.5',
  'claude-opus-5-5': 'anthropic/claude-opus-5.5',
  'claude-haiku-4-5': 'anthropic/claude-haiku-4.5',
  'claude-sonnet-5': 'anthropic/claude-sonnet-5',
  'claude-opus-5': 'anthropic/claude-opus-5',
  'gemini-3.6-flash': 'google/gemini-3.6-flash',
  'gemini-3.1-pro-preview': 'google/gemini-3.1-pro-preview',
  // Bench only: `loadProductionConfig` refuses it as a customer-facing model (ruling 198).
  'gemini-4-hydrogen': 'google/gemini-4-hydrogen',
};

/** The gateway's spelling of one of our model ids, or null when it has none and the call must take its direct line. */
export function gatewaySlug(model: string): string | null {
  return GATEWAY_SLUGS[model] ?? null;
}

/**
 * What a role may fall back to (answer 199). Marked design choice: a fallback is another model the
 * product ALREADY runs and already names in the privacy notice, so a fallback never puts a model
 * the customer was never told about in front of their words. The composer has no entry and never
 * gets one.
 */
export const GATEWAY_FALLBACKS: Partial<Record<ModelCallRecord['role'], string[]>> = {
  router: ['claude-sonnet-5-5'],
  specialist: ['claude-haiku-5-5'],
};

/** The roles whose fallback list the gateway is allowed to be given. The composer is not one of them. */
export function fallbacksFor(role: ModelCallRecord['role']): string[] {
  return GATEWAY_FALLBACKS[role] ?? [];
}

/**
 * The provider preferences every call carrying a customer's words is sent with (answer 199).
 * `data_collection: 'deny'` keeps the call away from any endpoint whose provider may collect it for
 * its own use; `zdr: true` keeps it to an endpoint that retains nothing. Sent on every call this
 * file makes that carries a customer's words.
 */
export const DATA_POLICY = { data_collection: 'deny', zdr: true } as const;

export const SEARCH_DATA_POLICY = { data_collection: 'deny' } as const;

// ---------------------------------------------------------------- the wire

export interface GatewayDeps {
  fetch?: typeof fetch;
  apiKey?: string | null;
  baseUrl?: string;
  timeoutMs?: number;
  /** Told when the gateway's own answer says its account is dry (ruling 198). */
  balance?: BalanceSink;
}

/** A gateway answer that never came back usable: what it was, and whether it is a policy refusal. */
export class GatewayError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
    readonly body: string = '',
    /** The provider billed the call before it failed (a 200 carrying an upstream error). */
    readonly billed = false,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
  /**
   * No compliant provider was free for this call. Structural: the gateway answers 404 (and, for
   * some accounts, 403) when no endpoint matches the data policy the call was sent with, and says
   * so in the body. A refusal is NOT an outage: it takes the desk's existing refusal path and
   * never the standby, which would send the same words down a route the policy just refused.
   */
  get policyRefusal(): boolean {
    if (this.status !== 404 && this.status !== 403) return false;
    return /data polic|zero[- ]data[- ]retention|\bzdr\b|data_collection/i.test(this.body || this.message);
  }
  /** The gateway account has no credit (answer 198's alarm signal). */
  get creditExhausted(): boolean {
    return this.status === 402;
  }
}

function keyOf(deps: GatewayDeps): string {
  const key = deps.apiKey === undefined ? (process.env[GATEWAY_KEY_ENV] ?? null) : deps.apiKey;
  if (!key) throw new GatewayError(null, `${GATEWAY_KEY_ENV} is not set; the gateway cannot be reached`);
  return key;
}

/** The gateway's usage block, as far as it is read. */
export interface GatewayUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  prompt_tokens_details?: { cached_tokens?: number | null; cache_write_tokens?: number | null } | null;
}

/**
 * A gateway answer, as far as it is read. The body is a provider's own, so nothing in it is taken
 * to be there: every field is optional, and the whole of it may be null.
 */
export type GatewayResponse = {
  model?: unknown;
  usage?: GatewayUsage | null;
  error?: { code?: unknown; message?: unknown } | null;
  choices?: Array<{ finish_reason?: string | null; message?: GatewayMessage | null } | null> | null;
} | null;

/** An answer's message, as far as it is read: its words, the tools it asked for, and its reasoning to hand back. */
export interface GatewayMessage {
  content?: unknown;
  tool_calls?: Array<{
    id?: unknown;
    type?: unknown;
    function?: { name?: unknown; arguments?: unknown } | null;
  } | null> | null;
  reasoning_details?: unknown;
}

/** What a thrown value says of itself: its message where it carries one, else the value itself. */
const thrownMessage = (error: unknown): unknown =>
  (error as { message?: unknown } | null | undefined)?.message ?? error;

/**
 * One POST to the gateway. Never logs the key or the body. Throws a `GatewayError` for anything
 * that is not a usable answer, so every caller decides on the error's shape and not on its words.
 */
export async function gatewayPost(
  path: string,
  body: unknown,
  deps: GatewayDeps = {},
): Promise<GatewayResponse> {
  const key = keyOf(deps);
  const f = deps.fetch ?? globalThis.fetch;
  if (typeof f !== 'function') throw new GatewayError(null, 'no fetch available');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? GATEWAY_TIMEOUT_MS);
  try {
    const serialized = JSON.stringify(body);
    beforeProviderCall(providerRequestOf(body, serialized));
    const res = await f(`${deps.baseUrl ?? GATEWAY_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'X-Title': 'HandyServices comms desk',
      },
      body: serialized,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok)
      throw new GatewayError(res.status, `the gateway answered ${res.status}: ${detailOf(text)}`, text);
    let parsed: GatewayResponse;
    try {
      parsed = JSON.parse(text) as GatewayResponse;
    } catch {
      throw new GatewayError(
        res.status,
        'the gateway answered with something that is not JSON',
        text.slice(0, 500),
      );
    }
    // The eval runners' spend meter (server/model-spend-meter.ts): a no-op unless this process switched it on.
    // Before the upstream check, so a 200 carrying an upstream error is metered with the tokens it was billed.
    noteModelCall({
      provider: 'gateway',
      model: meteredModel(parsed?.model, (body as { model?: unknown } | null)?.model),
      shape: gatewayCallShape(body),
      usage: usageOf(parsed?.usage),
      webSearchRequests: gatewaySearchesOf(body, parsed),
      cacheWriteTtl: cacheWriteTtlOf(body),
      response: parsed,
    });
    upstreamError(parsed, text);
    return parsed;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if ((error as { name?: unknown } | null | undefined)?.name === 'AbortError')
      throw new GatewayError(
        null,
        `the gateway did not answer within ${deps.timeoutMs ?? GATEWAY_TIMEOUT_MS} ms`,
      );
    throw new GatewayError(null, `the gateway could not be reached: ${String(thrownMessage(error))}`);
  } finally {
    clearTimeout(timer);
  }
}

/** What a spend guard prices before a gateway request leaves: the body as sent and the limits it states. */
export function providerRequestOf(body: unknown, serialized: string): ProviderRequest {
  const request = body as {
    model?: unknown;
    max_tokens?: unknown;
    plugins?: Array<{ id?: unknown; max_results?: unknown } | null>;
  } | null;
  const limit = Number(request?.max_tokens);
  const web = searchesWeb(body) ? request?.plugins?.find((p) => p?.id === 'web') : undefined;
  return {
    model: meteredModel(undefined, request?.model),
    body: serialized,
    maxOutputTokens: Number.isFinite(limit) && limit > 0 ? limit : null,
    searches: web ? Math.max(1, Number(web.max_results) || 1) : 0,
  };
}

/**
 * The model the spend meter prices a gateway call as: our own id for the model the gateway reports
 * serving it with, so `./cost.ts` reads it as it reads a direct call. A reported model that is none
 * of ours is metered under its own name, and so unpriced, rather than as the one asked for; with no
 * report at all, the one asked for.
 */
export function meteredModel(reported: unknown, asked: unknown): string {
  if (typeof reported === 'string' && reported) return modelServedAs(reported) ?? reported;
  if (typeof asked === 'string' && asked) return modelServedAs(asked) ?? asked;
  return 'unknown';
}

/** What a gateway request is, for the spend meter: a tool loop, a schema's object, a photo or video's description. */
export function gatewayCallShape(body: unknown): string {
  const request = body as { tools?: unknown; response_format?: { type?: unknown } | null } | null | undefined;
  if (searchesWeb(body)) return 'web search';
  if (Array.isArray(request?.tools) && request.tools.length) return 'agent loop';
  if (request?.response_format?.type === 'json_schema') return 'structured';
  if (request?.response_format?.type === 'json_object') return 'media description';
  return 'other';
}

/** Whether a request has the gateway search the web (its `web` plugin). */
function searchesWeb(body: unknown): boolean {
  const plugins = (body as { plugins?: unknown } | null | undefined)?.plugins;
  return Array.isArray(plugins) && plugins.some((p) => (p as { id?: unknown } | null)?.id === 'web');
}

/**
 * The searches a gateway call is billed for: what its usage reports, and never fewer than one for a
 * request that had the web plugin, because the native engine bills Anthropic's search fee whether
 * or not the gateway passes its count back, and a meter that read none would let the cap be passed.
 */
export function gatewaySearchesOf(body: unknown, parsed: GatewayResponse): number {
  if (!searchesWeb(body)) return 0;
  return Math.max(1, webSearchRequestsOf(parsed?.usage));
}

/**
 * A 200 whose body says the provider behind the gateway failed: a top-level `error`, or a choice
 * that finished on `error`. That is an outage, not an answer, so it throws like any other failure.
 */
function upstreamError(parsed: GatewayResponse, text: string): void {
  const choiceFailed = parsed?.choices?.[0]?.finish_reason === 'error';
  if (!parsed?.error && !choiceFailed) return;
  const stated = parsed?.error?.code;
  const code = typeof stated === 'number' ? stated : null;
  const detail = parsed?.error ? detailOf(text) : 'the provider behind it failed mid-answer';
  throw new GatewayError(code, `the gateway answered 200 with an upstream error: ${detail}`, text, true);
}

/** The readable part of an error body, bounded, so a page or a log line carries the reason and not a wall of JSON. */
export function detailOf(body: string): string {
  try {
    const parsed = JSON.parse(body);
    const message = parsed?.error?.message ?? parsed?.message;
    if (message) return String(message).slice(0, 300);
  } catch {
    /* fall through to the raw body */
  }
  return (body || '').slice(0, 300);
}

/**
 * The gateway's usage fields, read into our own counts. The gateway's `prompt_tokens` includes the
 * cached and cache-written ones, which agent-cost.ts prices separately, so input is reported net of them.
 */
export function usageOf(usage: GatewayUsage | null | undefined): ModelUsage {
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? null;
  const written = usage?.prompt_tokens_details?.cache_write_tokens ?? null;
  const prompt = usage?.prompt_tokens ?? null;
  return {
    inputTokens: prompt == null ? null : Math.max(0, prompt - (cached ?? 0) - (written ?? 0)),
    outputTokens: usage?.completion_tokens ?? null,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
  };
}

/**
 * Our own id for the model the gateway reports serving a call with, or null when it names none of
 * ours. The gateway may add a dated version (`-20260101`, `-2026-01-01`) or a variant tag (`:beta`)
 * to the slug, which still maps back.
 */
export function modelServedAs(reported: string | null): string | null {
  if (!reported) return null;
  for (const [id, slug] of Object.entries(GATEWAY_SLUGS)) {
    if (!reported.startsWith(slug)) continue;
    const rest = reported.slice(slug.length);
    if (!rest || /^-(?:\d{8}|\d{4}-\d{2}-\d{2}|\d+)(?::[\w.-]+)?$|^:[\w.-]+$/.test(rest)) return id;
  }
  return null;
}

// ---------------------------------------------------------------- our structured shape, over the gateway

/**
 * A structured call as the gateway takes it: a JSON-schema response format, the data policy, and a
 * `models` list only where the role may fall back (answer 199). The effort and the cached system
 * prompt are the ones the direct route sends, so the switch changes where a call goes, never how it
 * reasons or what it costs to repeat.
 */
export function structuredBody<T>(call: StructuredCall<T>, slug: string): Record<string, unknown> {
  const fallbacks = fallbacksFor(call.role)
    .map(gatewaySlug)
    .filter((s): s is string => !!s && s !== slug);
  const effort = gatewayEffort(call.model, call.effort);
  return {
    model: slug,
    ...(fallbacks.length ? { models: [slug, ...fallbacks] } : {}),
    max_tokens: call.maxTokens ?? 4000,
    provider: DATA_POLICY,
    ...(effort ? { reasoning: { effort } } : {}),
    messages: [
      {
        role: 'system',
        content: [{ type: 'text', text: call.system, ...cacheMark(call.model) }],
      },
      { role: 'user', content: call.user },
    ],
    ...(call.tools?.length ? { tools: gatewayTools(call.tools, call.model), tool_choice: 'none' } : {}),
    response_format: responseFormat(call.schema),
  };
}

/** The cache mark of a request to `model` (any when none is named), empty for a company that caches by itself. */
function cacheMark(model?: string): { cache_control?: { type: 'ephemeral'; ttl: '1h' } } {
  return model === undefined || takesCacheMarks(model)
    ? { cache_control: { type: 'ephemeral', ttl: '1h' } }
    : {};
}

/** The tools in the gateway's function format, the last one closing the cached prefix (decision 8). */
export function gatewayTools(tools: ProviderToolDefinition[], model?: string): Record<string, unknown>[] {
  const marks = model === undefined || takesCacheMarks(model);
  return tools.map((tool, i) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
      strict: tool.strict,
    },
    ...(marks && i === tools.length - 1 ? cacheMark() : {}),
  }));
}

/** A schema as the gateway's response format, rendered by our own strict-schema pass (`schema-render.ts`), which gives the bytes the direct route's SDK helper gives (decision 7). */
function responseFormat(schema: StructuredCall<unknown>['schema']): Record<string, unknown> {
  const rendered = strictSchemaOfZod(schema);
  return { type: 'json_schema', json_schema: { name: 'answer', ...strictness(rendered), schema: rendered } };
}

/**
 * One round of the lead agent's tool loop as the gateway takes it: the same system prompt, tools,
 * cache breakpoint, effort and closing schema the direct route sends (`layer.ts`), the data policy,
 * and no fallback list, because the lead agent's words reach the customer and answer 199 lets no
 * other model write them unannounced.
 */
export function stepBody<T>(call: AgentStepCall<T>, slug: string): Record<string, unknown> {
  const effort = gatewayEffort(call.model, call.effort);
  return {
    model: slug,
    max_tokens: call.maxTokens ?? 4000,
    provider: DATA_POLICY,
    ...(effort ? { reasoning: { effort } } : {}),
    messages: [
      {
        role: 'system',
        content: [{ type: 'text', text: call.system, ...cacheMark(call.model) }],
      },
      ...gatewayMessages(call.messages),
    ],
    tools: gatewayTools(call.tools, call.model),
    tool_choice: call.toolChoice ?? 'auto',
    response_format: responseFormat(call.final),
  };
}

/** The gateway spells the level above `high` `xhigh`; a model without one gets its highest level. */
function gatewayEffort(model: string, effort: Effort): string | null {
  const level = effortFor(model, effort);
  return level === 'extra-high' ? 'xhigh' : level;
}

/** One web search as the gateway takes it: the web plugin on its native engine, the search's own data policy, low effort. */
export function searchBody(call: SearchCall, slug: string): Record<string, unknown> {
  return {
    model: slug,
    max_tokens: 1500,
    provider: cleanProductQuery(call.query) ? SEARCH_DATA_POLICY : DATA_POLICY,
    ...(supportsEffort(call.model) ? { reasoning: { effort: 'low' } } : {}),
    plugins: [{ id: 'web', engine: 'native', max_results: Math.max(1, Math.min(5, call.maxSearches * 3)) }],
    messages: [
      { role: 'system', content: call.purpose === 'price' ? SEARCH_PRICE_SYSTEM : SEARCH_SYSTEM },
      { role: 'user', content: call.query },
    ],
  };
}

/**
 * The turn so far in the gateway's message shape: what the model asked for is an assistant message
 * of its words and its tool calls, carrying back the reasoning the gateway handed with it (a model
 * that thought before calling a tool must be given that thinking with the results), and each
 * tool's result is a message of its own answering its call by id. A refusal's words say it was one
 * (`turn/loop.ts`), which is all the gateway's format has room for.
 */
export function gatewayMessages(messages: AgentMessage[]): Record<string, unknown>[] {
  return messages.flatMap((m): Record<string, unknown>[] => {
    if (m.role === 'user') return [{ role: 'user', content: m.text }];
    if (m.role === 'assistant')
      return [
        {
          role: 'assistant',
          content: m.text,
          ...(m.toolUses.length
            ? {
                tool_calls: m.toolUses.map((t) => ({
                  id: t.id,
                  type: 'function',
                  function: { name: t.name, arguments: JSON.stringify(t.input) },
                })),
              }
            : {}),
          ...(m.reasoning != null ? { reasoning_details: m.reasoning } : {}),
        },
      ];
    return m.results.map((r) => ({ role: 'tool', tool_call_id: r.toolUseId, content: r.content }));
  });
}

/** The tools an answer asked for, or null when one of them cannot be read: an unusable answer, not a call to run. */
export function toolUsesOf(message: GatewayMessage | null | undefined): AgentToolUse[] | null {
  const uses: AgentToolUse[] = [];
  for (const call of message?.tool_calls ?? []) {
    const id = call?.id;
    const name = call?.function?.name;
    const args = call?.function?.arguments;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return null;
    let input: unknown = {};
    if (typeof args === 'string' && args.trim()) {
      try {
        input = JSON.parse(args);
      } catch {
        return null;
      }
    } else if (args && typeof args === 'object') input = args;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    uses.push({ id, name, input: input as Record<string, unknown> });
  }
  return uses;
}

/**
 * `strict` is only claimed for a schema every field of which is required. A provider enforcing
 * strict mode rejects a schema with an optional property outright, and a rejected call is an outage
 * where a loosely-followed one is an answer we can still check: the result is parsed against the
 * same zod schema either way, and a misfit comes back as an unusable `output`, never as a desk that
 * cannot answer.
 */
export function strictness(schema: unknown): { strict: true } | Record<string, never> {
  const shape = schema as
    { properties?: Record<string, unknown> | null; required?: string[] | null } | null | undefined;
  const props = Object.keys(shape?.properties ?? {});
  const required: string[] = shape?.required ?? [];
  return props.length > 0 && props.every((k) => required.includes(k)) ? { strict: true } : {};
}

/**
 * The gateway as a `ModelClient`. Never throws: every outcome is a result in our shape, so the desk
 * reads a refusal, an unusable answer and an unreachable gateway exactly as it reads them today.
 *
 * `failure: 'provider'` is what tells the layer to reach for the standby and `model-health.ts` that
 * the desk could not answer; a policy refusal is neither, and an answer that does not fit our own
 * schema is `output`, as it is on the direct route.
 */
export class GatewayModelClient implements ModelClient {
  constructor(private readonly deps: GatewayDeps = {}) {}

  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const t0 = Date.now();
    const slug = gatewaySlug(call.model);
    if (!slug)
      return {
        output: null,
        record: unanswered(call, t0),
        refused: false,
        error: `the gateway has no slug for ${call.model}`,
        failure: 'provider',
      };
    try {
      const res = await gatewayPost('/chat/completions', structuredBody(call, slug), this.deps);
      const kept = answeredRecord(call, res, t0);
      const choice = res?.choices?.[0];
      const text = choice?.message?.content;
      if (choice?.finish_reason === 'content_filter')
        return { output: null, record: kept, refused: true, error: 'the model declined the request' };
      // An answer that came back and could not be used is carried with the text it came in
      // (`StructuredResult.raw`), on this route as on the direct one: the error names the schema's
      // complaint but never what the model wrote, and the router reads what a failed reading NAMED
      // to decide the turn is a person's (desk/router.ts `fallbackNamed`; answer 212).
      const read = readAnswer(text, choice?.finish_reason, call.schema);
      if (!read.ok)
        return {
          output: null,
          record: kept,
          refused: false,
          error: read.error,
          failure: 'output',
          raw: read.raw,
        };
      return { output: read.output, record: kept, refused: false, error: null };
    } catch (error) {
      return { output: null, ...this.failed(error, call, t0) };
    }
  }

  /**
   * One round of the lead agent's tool loop. The model either asks for tools, which come back as
   * `toolUses` with the reasoning the next round must hand back, or calls none and gives its
   * closing answer, which is parsed against the closing schema exactly as a structured answer is.
   */
  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const t0 = Date.now();
    const slug = gatewaySlug(call.model);
    if (!slug)
      return {
        toolUses: [],
        output: null,
        text: null,
        record: unanswered(call, t0),
        refused: false,
        error: `the gateway has no slug for ${call.model}`,
        failure: 'provider',
      };
    try {
      const res = await gatewayPost('/chat/completions', stepBody(call, slug), this.deps);
      const record = answeredRecord(call, res, t0);
      const choice = res?.choices?.[0];
      const content = choice?.message?.content;
      const text = typeof content === 'string' && content.trim() ? content : null;
      const unusable = (error: string): AgentStepResult<T> => ({
        toolUses: [],
        output: null,
        text,
        record,
        refused: false,
        error,
        failure: 'output',
      });
      if (choice?.finish_reason === 'content_filter')
        return {
          toolUses: [],
          output: null,
          text,
          record,
          refused: true,
          error: 'the model declined the request',
        };
      const toolUses = toolUsesOf(choice?.message);
      if (!toolUses) return unusable('the gateway returned a tool call that cannot be read');
      const reasoning = choice?.message?.reasoning_details;
      if (toolUses.length)
        return {
          toolUses,
          output: null,
          text,
          record,
          refused: false,
          error: null,
          ...(reasoning != null ? { reasoning } : {}),
        };
      const read = readAnswer(content, choice?.finish_reason, call.final);
      if (!read.ok) return unusable(read.error);
      return { toolUses: [], output: read.output, text, record, refused: false, error: null };
    } catch (error) {
      return { toolUses: [], output: null, text: null, ...this.failed(error, call, t0) };
    }
  }

  /**
   * One web search through the gateway's web plugin on its native engine, which for a Claude model
   * is Anthropic's own search tool, under the data policy. `maxSearches` bounds requested results,
   * not provider search uses, on this route. The pages
   * come back as the answer's URL citations.
   */
  async search(call: SearchCall): Promise<SearchResult> {
    const t0 = Date.now();
    const slug = gatewaySlug(call.model);
    if (!slug)
      return {
        answer: null,
        sources: [],
        searches: 0,
        record: unanswered({ ...call, effort: 'low' }, t0),
        error: `the gateway has no slug for ${call.model}`,
        failure: 'provider',
      };
    const body = searchBody(call, slug);
    try {
      const res = await gatewayPost('/chat/completions', body, this.deps);
      const searches = gatewaySearchesOf(body, res);
      const record = withSearchFee(
        { ...answeredRecord({ ...call, effort: 'low' }, res, t0), effort: null },
        searches,
      );
      const message = res?.choices?.[0]?.message as
        (GatewayMessage & { annotations?: unknown }) | null | undefined;
      const content = message?.content;
      const answer = typeof content === 'string' && content.trim() ? content.trim() : null;
      const annotations = Array.isArray(message?.annotations) ? message.annotations : [];
      const sources = searchSources(
        annotations.map(
          (a) => (a as { url_citation?: { url?: unknown; title?: unknown } } | null)?.url_citation ?? {},
        ),
      );
      return {
        answer,
        sources,
        searches,
        record,
        error: answer ? null : 'no answer came back',
        ...(answer ? {} : { failure: 'output' as const }),
      };
    } catch (error) {
      const failed = this.failed(error, { ...call, effort: 'low' }, t0);
      return {
        answer: null,
        sources: [],
        searches: 0,
        record: failed.record,
        error: failed.error,
        ...(failed.failure ? { failure: failed.failure } : {}),
      };
    }
  }

  /**
   * A call that never came back usable. A policy refusal takes the desk's refusal path and never
   * the standby (answer 199); a dry account is told to the balance sink (answer 198); anything else
   * is a provider failure, which the layer's standby and `model-health.ts` read.
   */
  private failed(
    error: unknown,
    call: {
      role: ModelCallRecord['role'];
      model: string;
      effort: Effort;
      context?: StructuredCall<unknown>['context'];
    },
    t0: number,
  ): {
    record: ModelCallRecord;
    refused: boolean;
    error: string;
    failure?: 'provider';
    status?: number | null;
    billed?: true;
  } {
    const err: GatewayError =
      error instanceof GatewayError ? error : new GatewayError(null, String(thrownMessage(error)));
    if (err.policyRefusal)
      return {
        record: unanswered(call, t0),
        refused: true,
        error: `no provider free that will neither store nor train on this call: ${err.message}`,
      };
    if (err.creditExhausted) noteCreditExhausted(err.message, this.deps.balance);
    return {
      record: unanswered(call, t0),
      refused: false,
      error: err.message,
      failure: 'provider',
      status: err.status,
      ...(err.billed ? { billed: true as const } : {}),
    };
  }
}

type RecordedCall = Pick<StructuredCall<unknown>, 'role' | 'model' | 'effort' | 'context'>;

/** The record of a call no answer came back for: no tokens, the gateway's road. */
function unanswered(call: RecordedCall, t0: number): ModelCallRecord {
  return {
    ...emptyRecord(call.role, call.model, call.effort, Date.now() - t0, call.context),
    route: 'gateway' as ModelRoute,
  };
}

/**
 * The record of an answered call: its tokens priced as the model the gateway reports serving it
 * with, the id we asked for, and the id the gateway reported (answer 199). A model the gateway
 * names that is none of ours has no rate here, so the record is unpriced rather than priced as the
 * one asked for.
 */
function answeredRecord(call: RecordedCall, res: GatewayResponse, t0: number): ModelCallRecord {
  const reportedModel = typeof res?.model === 'string' ? res.model : null;
  const servedAs = reportedModel ? modelServedAs(reportedModel) : call.model;
  const usage = recordFromUsage(
    call.role,
    servedAs ?? call.model,
    call.effort,
    { ...usageOf(res?.usage), cacheWriteTtl: '1h' },
    Date.now() - t0,
    call.context,
  );
  return {
    ...usage,
    ...(servedAs ? {} : { costPence: null }),
    model: call.model,
    route: 'gateway',
    reportedModel,
  };
}

/** An answer's text read against its schema: the object, or why it could not be used and the text it came in. */
function readAnswer<T>(
  text: unknown,
  finishReason: string | null | undefined,
  schema: StructuredCall<T>['schema'],
): { ok: true; output: T } | { ok: false; error: string; raw: string | null } {
  if (typeof text !== 'string' || !text.trim())
    return {
      ok: false,
      error: `no parseable output (finish_reason ${finishReason ?? 'none'})`,
      raw: typeof text === 'string' ? text : null,
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A "length" finish is the token cap, not a malformed answer: the cap is the cure, so it is named.
    return {
      ok: false,
      error:
        finishReason === 'length'
          ? 'the answer was cut off at its token limit (finish_reason length)'
          : 'the gateway returned text that is not JSON',
      raw: text,
    };
  }
  const fit = schema.safeParse(parsed);
  if (!fit.success)
    return {
      ok: false,
      error: `the answer does not fit the schema: ${fit.error.message.slice(0, 300)}`,
      raw: text,
    };
  return { ok: true, output: fit.data };
}

/**
 * The gateway's own report that its account is dry, handed to the balance sink (ruling 198). Never
 * awaited: a dry account must reach somebody, but that must not be in the way of the call that
 * discovered it.
 */
export function noteCreditExhausted(detail: string, sink?: BalanceSink): void {
  tell(sink, { source: 'gateway', dry: true, detail });
}

// ---------------------------------------------------------------- the balance read

export interface GatewayCredits {
  /** Credit bought, and credit used, as the gateway reports them. */
  totalCredits: number;
  totalUsage: number;
  remaining: number;
}

const CREDIT_READ_TIMEOUT_MS = 20_000;

/** What the gateway says is left on the account. Throws a `GatewayError`; the alarm decides what to do. */
export async function gatewayCredits(deps: GatewayDeps = {}): Promise<GatewayCredits> {
  const key = keyOf(deps);
  const f = deps.fetch ?? globalThis.fetch;
  if (typeof f !== 'function') throw new GatewayError(null, 'no fetch available');
  const res = await f(`${deps.baseUrl ?? GATEWAY_BASE_URL}/credits`, {
    headers: { Authorization: `Bearer ${key}` },
    // A read that hangs would stop the credit watch, which waits for each read before the next.
    signal: AbortSignal.timeout(deps.timeoutMs ?? CREDIT_READ_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok)
    throw new GatewayError(
      res.status,
      `the gateway answered ${res.status} to the credit read: ${detailOf(text)}`,
      text,
    );
  let body: { data?: { total_credits?: unknown; total_usage?: unknown } | null } | null;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new GatewayError(
      res.status,
      'the credit read answered with something that is not JSON',
      text.slice(0, 300),
    );
  }
  const totalCredits = body?.data?.total_credits;
  const totalUsage = body?.data?.total_usage;
  if (typeof totalCredits !== 'number' || typeof totalUsage !== 'number')
    throw new GatewayError(res.status, 'the credit read answered without the balance', text.slice(0, 300));
  return { totalCredits, totalUsage, remaining: totalCredits - totalUsage };
}

// ---------------------------------------------------------------- media, and what the gateway cannot carry

/** Inline photos and videos use data URLs; callers must handle media outside this limit.
 * Video wire format: https://openrouter.ai/docs/guides/overview/multimodal/videos
 */
export const GATEWAY_MEDIA_LIMIT_BYTES = 20 * 1024 * 1024;

/** Can the gateway carry this media at all, or does it keep its direct line (answer 195)? */
export function gatewayCarriesMedia(kind: 'image' | 'video', bytes: number): boolean {
  return (kind === 'image' || kind === 'video') && bytes > 0 && bytes < GATEWAY_MEDIA_LIMIT_BYTES;
}

/**
 * A description asked for through the gateway, in the description path's own terms: the same
 * prompt, the same schema and the same cache, with the gateway in place of the direct Gemini call
 * (`ported/tools/describe-video.ts` takes this as its `vision` dependency). The model is unchanged
 * (answer 193); only the road to it is.
 */
export async function gatewayVisionCall(
  req: {
    bytes: Buffer;
    mimeType: string;
    system: string;
    userPrompt: string;
    model: string;
    maxOutputTokens: number;
    timeoutMs: number;
  },
  deps: GatewayDeps = {},
): Promise<{ text: string; usage: ModelUsage; model: string }> {
  const slug = gatewaySlug(req.model);
  if (!slug) throw new GatewayError(null, `the gateway has no slug for ${req.model}`);
  const res = await gatewayPost(
    '/chat/completions',
    {
      model: slug,
      max_tokens: req.maxOutputTokens,
      provider: DATA_POLICY,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: req.system },
        {
          role: 'user',
          content: [
            { type: 'text', text: req.userPrompt },
            req.mimeType === 'application/pdf'
              ? {
                  type: 'file',
                  file: {
                    filename: 'paper.pdf',
                    file_data: `data:${req.mimeType};base64,${req.bytes.toString('base64')}`,
                  },
                }
              : req.mimeType.startsWith('video/')
                ? {
                    type: 'video_url',
                    video_url: { url: `data:${req.mimeType};base64,${req.bytes.toString('base64')}` },
                  }
                : {
                    type: 'image_url',
                    image_url: { url: `data:${req.mimeType};base64,${req.bytes.toString('base64')}` },
                  },
          ],
        },
      ],
    },
    { ...deps, timeoutMs: deps.timeoutMs ?? req.timeoutMs },
  );
  const text = res?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim())
    throw new GatewayError(
      null,
      `the gateway described nothing (finish_reason ${res?.choices?.[0]?.finish_reason ?? 'none'})`,
    );
  return { text, usage: usageOf(res?.usage), model: typeof res?.model === 'string' ? res.model : slug };
}

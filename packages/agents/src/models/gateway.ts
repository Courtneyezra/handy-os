/**
 * The gateway the model layer routes to when its switch is on: OpenRouter.
 *
 * "Can we use openrouter for the ai models on this project so we can be ai agnostic. this applies
 * to all models on the project" (the captain, answer 193, 23 Sep 2026). This file is the gateway
 * half of answer 194's "small translation": `models/layer.ts` decides WHICH route serves a call,
 * and this file is what one of those routes says on the wire. Nothing above the layer knows it
 * exists, and with `COMMS_MODEL_GATEWAY` off nothing reaches it at all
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
 * Two shapes are served from the one wire call: our own structured call (`ModelClient`), and an
 * Anthropic-shaped facade (`gatewayMessagesClient`) for the shared agent runner
 * `server/agent-runner/runner.ts`, whose loop is written against Anthropic's message format and serves
 * agents outside this tree. That facade is how M1b covers the two calls M1a left speaking a
 * provider: the Handy Desk ask agent's reasoning loop and the Quoting estimator.
 *
 * Nothing is read at import time: no key, no client, no network. The suite runs with no
 * credentials present, and `OPENROUTER_API_KEY` is never logged.
 */
import {
  emptyRecord,
  recordFromUsage,
  supportsEffort,
  type ModelUsage,
  type StructuredCall,
  type StructuredResult,
  type ModelClient,
  type ModelRoute,
} from './shape';
import { cacheWriteTtlOf } from './cost';
import { GATEWAY_KEY_ENV } from './gateway-switch';
import { tell, type BalanceSink } from './balance';
import { noteModelCall, beforeProviderCall } from './spend-meter';
import { type ModelCallRecord } from '@handy-os/desk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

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
 * file makes, because every one of them carries a customer's words.
 */
export const DATA_POLICY = { data_collection: 'deny', zdr: true } as const;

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
  choices?: Array<{ finish_reason?: string | null; message?: { content?: unknown } | null } | null> | null;
} | null;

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
    beforeProviderCall();
    const res = await f(`${deps.baseUrl ?? GATEWAY_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'X-Title': 'HandyServices comms desk',
      },
      body: JSON.stringify(body),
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
      model: String(parsed?.model ?? (body as { model?: unknown } | null)?.model ?? 'unknown'),
      shape: gatewayCallShape(body),
      usage: usageOf(parsed?.usage),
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

/** What a gateway request is, for the spend meter: a tool loop, a schema's object, a photo or video's description. */
export function gatewayCallShape(body: unknown): string {
  const request = body as { tools?: unknown; response_format?: { type?: unknown } | null } | null | undefined;
  if (Array.isArray(request?.tools) && request.tools.length) return 'agent loop';
  if (request?.response_format?.type === 'json_schema') return 'structured';
  if (request?.response_format?.type === 'json_object') return 'media description';
  return 'other';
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
  throw new GatewayError(code, `the gateway answered 200 with an upstream error: ${detail}`, text);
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
  // The SDK's own rendering of the schema, the one the direct route sends (decision 7).
  const schema = zodOutputFormat(call.schema as unknown as Parameters<typeof zodOutputFormat>[0]).schema;
  const effort = supportsEffort(call.model) ? call.effort : null;
  return {
    model: slug,
    ...(fallbacks.length ? { models: [slug, ...fallbacks] } : {}),
    max_tokens: call.maxTokens ?? 4000,
    provider: DATA_POLICY,
    ...(effort ? { reasoning: { effort } } : {}),
    messages: [
      {
        role: 'system',
        content: [{ type: 'text', text: call.system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
      },
      { role: 'user', content: call.user },
    ],
    ...(call.tools?.length
      ? {
          tools: call.tools.map((tool, i) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.input_schema,
              strict: tool.strict,
            },
            ...(i === call.tools!.length - 1 ? { cache_control: { type: 'ephemeral', ttl: '1h' } } : {}),
          })),
          tool_choice: 'none',
        }
      : {}),
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'answer', ...strictness(schema), schema },
    },
  };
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
 * The gateway as a `ModelClient`. Never throws: every outcome is a `StructuredResult`, so the desk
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
    const record = (extra?: Partial<ModelCallRecord>) => ({
      ...emptyRecord(call.role, call.model, call.effort, Date.now() - t0, call.context),
      route: 'gateway' as ModelRoute,
      ...extra,
    });
    if (!slug)
      return {
        output: null,
        record: record(),
        refused: false,
        error: `the gateway has no slug for ${call.model}`,
        failure: 'provider',
      };
    try {
      const res = await gatewayPost('/chat/completions', structuredBody(call, slug), this.deps);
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
      // A model the gateway names that is none of ours has no rate here, so the record is unpriced rather than priced as the one asked for.
      const kept: ModelCallRecord = {
        ...usage,
        ...(servedAs ? {} : { costPence: null }),
        model: call.model,
        route: 'gateway',
        reportedModel,
      };
      const choice = res?.choices?.[0];
      const text = choice?.message?.content;
      if (choice?.finish_reason === 'content_filter')
        return { output: null, record: kept, refused: true, error: 'the model declined the request' };
      // An answer that came back and could not be used is carried with the text it came in
      // (`StructuredResult.raw`), on this route as on the direct one: the error names the schema's
      // complaint but never what the model wrote, and the router reads what a failed reading NAMED
      // to decide the turn is a person's (desk/router.ts `fallbackNamed`; answer 212).
      if (typeof text !== 'string' || !text.trim())
        return {
          output: null,
          record: kept,
          refused: false,
          error: `no parseable output (finish_reason ${choice?.finish_reason ?? 'none'})`,
          failure: 'output',
          raw: typeof text === 'string' ? text : null,
        };
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return {
          output: null,
          record: kept,
          refused: false,
          error: 'the gateway returned text that is not JSON',
          failure: 'output',
          raw: text,
        };
      }
      const fit = call.schema.safeParse(parsed);
      if (!fit.success)
        return {
          output: null,
          record: kept,
          refused: false,
          error: `the answer does not fit the schema: ${fit.error.message.slice(0, 300)}`,
          failure: 'output',
          raw: text,
        };
      return { output: fit.data as T, record: kept, refused: false, error: null };
    } catch (error) {
      const err: GatewayError =
        error instanceof GatewayError ? error : new GatewayError(null, String(thrownMessage(error)));
      if (err.policyRefusal)
        return {
          output: null,
          record: record(),
          refused: true,
          error: `no provider free that will neither store nor train on this call: ${err.message}`,
        };
      if (err.creditExhausted) noteCreditExhausted(err.message, this.deps.balance);
      return { output: null, record: record(), refused: false, error: err.message, failure: 'provider' };
    }
  }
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

/** What the gateway says is left on the account. Throws a `GatewayError`; the alarm decides what to do. */
export async function gatewayCredits(deps: GatewayDeps = {}): Promise<GatewayCredits> {
  const key = keyOf(deps);
  const f = deps.fetch ?? globalThis.fetch;
  if (typeof f !== 'function') throw new GatewayError(null, 'no fetch available');
  const res = await f(`${deps.baseUrl ?? GATEWAY_BASE_URL}/credits`, {
    headers: { Authorization: `Bearer ${key}` },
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
  const totalCredits = Number(body?.data?.total_credits ?? 0);
  const totalUsage = Number(body?.data?.total_usage ?? 0);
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
            req.mimeType.startsWith('video/')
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

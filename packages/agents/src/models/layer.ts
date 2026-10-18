/**
 * The one layer that translates our call shape (`models/shape.ts`) into whatever provider serves it,
 * and - since M1b - decides WHICH road each call takes.
 *
 * "Small translation" (answer 194): this is the only place in the product that speaks a provider's
 * own request or response format. A call site describes what it wants in our shape and asks the
 * layer for it; when a provider changes, this file changes and the call sites do not.
 *
 * THE ROUTES, and who chooses them. Answer 193 changes how a model is reached, never which model
 * runs, and the switch (`models/gateway-switch.ts`, `COMMS_MODEL_GATEWAY`, off by default) decides
 * the default road. Everything below is a routing decision made here, never provider code at a call
 * site (answer 194):
 *
 *   structured   The gateway (`models/gateway.ts`) when the switch is on, else Anthropic's Messages
 *                API through the project's client (server/anthropic.ts) exactly as before M1b. The
 *                gateway unreachable on one of the three calls inside a customer's turn - the
 *                router, a specialist, the composer - falls back SILENTLY to the direct Anthropic
 *                key, so a gateway outage or an empty gateway account does not stop the desk
 *                replying (answer 198). A refusal because no provider is free that will neither
 *                store nor train on the call is NOT an outage and never reaches the standby: it
 *                takes the desk's existing refusal path (answer 199), which would be pointless if
 *                the same words then went down a route the policy had just refused.
 *   describe     A photo or video, in words, through an injected `ModelLayerRoutes.describe`.
 *                Without a route, description is refused and the turn is read without it.
 *                `docs/object-storage.md` owns production wiring and provider routing.
 *   transcribe   A voice note: one route for every voice note whatever its format and whatever
 *                the switch says (ruling 206, "Deepgram, as built"), so what the privacy notice
 *                says is true of every note and the gateway never carries a customer's audio.
 *   recording    A recorded phone call: its own route with its own options (ruling 197). Both
 *                audio routes are the channel layer's adapters, handed in the same way.
 *
 * WHAT THE RECORD KEEPS. Every structured call's record says which road it took (`route`), and a
 * call the gateway served also keeps the model id the gateway reported (`reportedModel`): "the exact
 * dated model version is not recoverable through the gateway, so the record keeps whatever the
 * gateway reports instead" (answer 199). `model` stays the id we asked for, which is what
 * ./cost.ts prices and what rulings 30 and 189 are written in.
 *
 * Every provider is loaded on first use and every key is read inside that load, so importing this
 * module, or the whole desk above it, needs no credentials: the test suite runs with none present.
 */
import {
  emptyRecord,
  recordFromUsage,
  supportsEffort,
  type DescribeCall,
  type DescribeResult,
  type ModelClient,
  type ModelLayer,
  type StructuredCall,
  type StructuredResult,
  type TranscribeCall,
  type TranscribeResult,
  type TranscribeRecordingCall,
  type TranscribeRecordingResult,
} from './shape';
// A type alone: the SDK itself is still loaded on the first call and not before.
import type Anthropic from '@anthropic-ai/sdk';
import { gatewayEnabled } from './gateway-switch';
import { readsAsDryAccount, tell, type BalanceSink } from './balance';
import { noteModelCall, beforeProviderCall, providerSpendGuardActive } from './spend-meter';
import { tracedDescribe, tracedStructured, tracedTranscribe, tracedRecording } from './traced';
import { type ModelCallRecord } from '@handy-os/desk';

/** The three calls that sit inside a customer's turn, and so have the standby behind them (answer 198). */
const IN_TURN_ROLES: ReadonlySet<ModelCallRecord['role']> = new Set<ModelCallRecord['role']>([
  'router',
  'specialist',
  'composer',
]);

// ---------------------------------------------------------------- structured: Anthropic's Messages API

/** The project's Anthropic client, loaded on first use so a test run without a key never imports it. */
export class AnthropicModelClient implements ModelClient {
  private client: Anthropic | null = null;
  /** What the record calls this road: the route before M1b, or the standby the layer fell back to. */
  constructor(
    private readonly route: 'direct' | 'standby' = 'direct',
    private readonly balance?: BalanceSink,
  ) {}

  private async get(): Promise<Anthropic> {
    if (!this.client) {
      // The key is read here, by the SDK from the environment, and nowhere earlier.
      const { default: AnthropicClient } = await import('@anthropic-ai/sdk');
      this.client = new AnthropicClient();
    }
    return this.client;
  }

  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const t0 = Date.now();
    const effort = supportsEffort(call.model) ? call.effort : null;
    // What the model actually wrote (`StructuredResult.raw`), kept by `keepingRawText` below.
    let raw: string | null = null;
    // Why the answer did not fit the schema, kept by `neverThrowing` so the tokens it cost are still metered.
    let misfit: string | null = null;
    try {
      const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
      const client = await this.get();
      // The GA structured output (decision 7): the SDK renders the schema and parses the answer.
      // The helper is declared over zod v3's type and implemented over zod/v4's; the schema is v4.
      const format = neverThrowing(
        keepingRawText(
          zodOutputFormat(call.schema as unknown as Parameters<typeof zodOutputFormat>[0]),
          (text) => {
            raw = text;
          },
        ),
        (reason) => {
          misfit = reason;
        },
      );
      beforeProviderCall();
      const res = await client.messages.parse(
        {
          model: call.model,
          max_tokens: call.maxTokens ?? 4000,
          // One breakpoint over the stable system prompt, kept for an hour: a customer's next turn
          // is usually more than five minutes away (decision 8).
          system: [{ type: 'text', text: call.system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
          ...(call.tools?.length
            ? {
                tools: call.tools.map((tool, i) => ({
                  ...tool,
                  ...(i === call.tools!.length - 1
                    ? { cache_control: { type: 'ephemeral' as const, ttl: '1h' as const } }
                    : {}),
                })),
                tool_choice: { type: 'none' as const },
              }
            : {}),
          messages: [{ role: 'user', content: call.user }],
          output_config: { format, ...(effort ? { effort } : {}) },
        },
        providerSpendGuardActive() ? { maxRetries: 0 } : undefined,
      );
      const usage = usageOf(res.usage);
      const { cacheWriteTtl, ...tokens } = usage;
      const record = {
        ...recordFromUsage(call.role, call.model, call.effort, usage, Date.now() - t0, call.context),
        route: this.route,
      };
      // The eval runners' spend meter (./spend-meter.ts): a no-op unless this process switched it on.
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'structured',
        usage: tokens,
        cacheWriteTtl,
        response: res,
      });
      tell(this.balance, { source: 'anthropic', dry: false, detail: 'a direct call was paid for' });
      if (res.stop_reason === 'refusal')
        return { output: null, record, refused: true, error: 'the model declined the request' };
      if (misfit)
        return {
          output: null,
          record,
          refused: false,
          error: `Failed to parse structured output: ${misfit}`,
          failure: 'output',
          raw,
        };
      const output = (res.parsed_output ?? null) as T | null;
      if (output == null)
        return {
          output: null,
          record,
          refused: false,
          error: `no parseable output (stop_reason ${res.stop_reason ?? 'none'})`,
          failure: 'output',
          raw,
        };
      return { output, record, refused: false, error: null };
    } catch (err) {
      const thrown = (err as { message?: unknown } | null | undefined)?.message;
      const error = typeof thrown === 'string' ? thrown : String(thrown ?? err);
      const failure = await failureKindOf(err);
      // The one account the desk cannot do without: an Anthropic key with no credit is the
      // standby gone too (ruling 198), so the sink is told whenever the failure reads as one.
      if (failure === 'provider' && readsAsDryAccount(error))
        tell(this.balance, { source: 'anthropic', dry: true, detail: error.slice(0, 300) });
      return {
        output: null,
        record: {
          ...emptyRecord(call.role, call.model, call.effort, Date.now() - t0, call.context),
          route: this.route,
        },
        refused: false,
        error,
        failure,
        raw,
      };
    }
  }
}

/**
 * The SDK's output format with a parse that never throws: a schema misfit is reported to `report`
 * and the answer is left unparsed (`parsed_output` null), so `messages.parse` still hands back the
 * message with its usage and the misfit is metered with the tokens it was billed.
 */
export function neverThrowing<F extends { parse: (content: string) => unknown }>(
  format: F,
  report: (reason: string) => void,
): F {
  return {
    ...format,
    parse: (content: string) => {
      try {
        return format.parse(content);
      } catch (err) {
        report(String((err as { message?: unknown } | null | undefined)?.message ?? err));
        return null;
      }
    },
  };
}

/**
 * The SDK's output format with the model's own text kept as it goes past (`StructuredResult.raw`).
 *
 * The helper's parse throws on a mismatch with only the schema's complaint, so by the time the call
 * site has an error the text the model wrote is gone. Keeping it is the one
 * thing that makes such a failure readable: the router asks a failed reading what it NAMED before it
 * lets the fallback route answer the turn as an ordinary enquiry (desk/router.ts `fallbackNamed`;
 * answer 212). `keep` is called with the text whether or not the schema then accepts it, and this
 * wrapper changes nothing else: the same schema, the same throw, the same parsed output.
 */
export function keepingRawText<F extends { parse: (content: string) => unknown }>(
  format: F,
  keep: (text: string) => void,
): F {
  return {
    ...format,
    parse: (content: string) => {
      keep(content);
      return format.parse(content);
    },
  };
}

/** The provider's own usage field names, read into our counts. */
function usageOf(
  usage:
    | {
        input_tokens?: number | null;
        output_tokens?: number | null;
        cache_read_input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
      }
    | null
    | undefined,
) {
  return {
    inputTokens: usage?.input_tokens,
    outputTokens: usage?.output_tokens,
    cacheReadTokens: usage?.cache_read_input_tokens,
    cacheWriteTokens: usage?.cache_creation_input_tokens,
    cacheWriteTtl: '1h' as const,
  };
}

/**
 * What a throw from the client was: `provider` when the request never came back with an answer
 * (every HTTP status, auth, a spend cap, an outage, a timeout, an abort: each is an `APIError`),
 * `output` when an answer did come back and could not be used (the SDK's own structured-output
 * parse throws a plain `AnthropicError` when the model's JSON does not fit the schema, which is a
 * fight with our own schema, not a provider that cannot answer). Structural, never a reading of the
 * error's words, which is what model-health.ts asks of it: a specialist's unusable answer must not
 * page as a desk that cannot answer.
 */
export async function failureKindOf(err: unknown): Promise<'provider' | 'output'> {
  const { APIError } = await import('@anthropic-ai/sdk');
  return err instanceof APIError ? 'provider' : 'output';
}

// ---------------------------------------------------------------- structured: the gateway, with the standby behind it

/**
 * The default route once the switch is on: the gateway, and the direct key silently behind it for
 * the three calls inside a customer's turn (answer 198). Pure routing - neither half speaks a
 * provider here.
 */
export class GatewayFirstClient implements ModelClient {
  private readonly standby: ModelClient;
  private gateway: ModelClient | null;

  /** Both halves are injectable so the routing can be proved with no credentials and no network. */
  constructor(
    private readonly deps: { gateway?: ModelClient; standby?: ModelClient; balance?: BalanceSink } = {},
  ) {
    this.gateway = deps.gateway ?? null;
    this.standby = deps.standby ?? new AnthropicModelClient('standby', deps.balance);
  }

  /** The gateway, loaded on first use so no key is read and nothing is imported until a call is made. */
  private async route(): Promise<ModelClient> {
    if (!this.gateway) {
      const { GatewayModelClient } = await import('./gateway');
      this.gateway = new GatewayModelClient({ balance: this.deps.balance });
    }
    return this.gateway;
  }

  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const out = await (await this.route()).structured(call);
    if (out.failure !== 'provider' || !IN_TURN_ROLES.has(call.role)) return out;
    console.warn(
      `[comms-v2 models] the gateway could not serve the ${call.role} call (${out.error}); the direct standby takes it`,
    );
    const fallback = await this.standby.structured(call);
    // The gateway's own latency is part of what the turn cost, so it is added to the standby's.
    return {
      ...fallback,
      record: { ...fallback.record, durationMs: fallback.record.durationMs + (out.record?.durationMs ?? 0) },
    };
  }
}

// ---------------------------------------------------------------- describe and transcribe: routes handed in

/**
 * The routes the layer does not hold a provider for itself: each reads media the channel layer
 * stores, so each is handed in by whoever builds the layer. Every one never throws: what did not
 * happen comes back as a reason.
 */
export interface ModelLayerRoutes {
  /** The text client, in place of the one the gateway switch would choose. A test or the stub door hands a scripted one. */
  text?: ModelClient;
  describe?: (call: DescribeCall) => Promise<DescribeResult>;
  transcribe?: (call: TranscribeCall) => Promise<TranscribeResult>;
  transcribeRecording?: (call: TranscribeRecordingCall) => Promise<TranscribeRecordingResult>;
  /** Told what a call says about a provider account's credit. */
  balance?: BalanceSink;
}

const NO_DESCRIBE_ROUTE = 'no description route is configured';
const NO_TRANSCRIBE_ROUTE = 'no transcription route is configured';

// ---------------------------------------------------------------- the layer

/** Our shape in, the route that serves it out. The only thing a call site holds. */
class TranslatingModelLayer implements ModelLayer {
  private readonly text: ModelClient;
  constructor(
    env: NodeJS.ProcessEnv,
    private readonly routes: ModelLayerRoutes,
  ) {
    this.text =
      routes.text ??
      (gatewayEnabled(env)
        ? new GatewayFirstClient({ balance: routes.balance })
        : new AnthropicModelClient('direct', routes.balance));
  }
  // Each route is a span of the desk's trace where one is being taken (./traced.ts); otherwise the call goes straight through.
  structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    return tracedStructured(call, () => this.text.structured(call));
  }
  describe(call: DescribeCall): Promise<DescribeResult> {
    const route = this.routes.describe;
    return tracedDescribe(call, async () => (route ? route(call) : { ok: false, reason: NO_DESCRIBE_ROUTE }));
  }
  transcribe(call: TranscribeCall): Promise<TranscribeResult> {
    const route = this.routes.transcribe;
    return tracedTranscribe(call, async () =>
      route ? route(call) : { ok: false, reason: NO_TRANSCRIBE_ROUTE },
    );
  }
  async transcribeRecording(call: TranscribeRecordingCall): Promise<TranscribeRecordingResult> {
    const route = this.routes.transcribeRecording;
    return tracedRecording(async () => (route ? route(call) : { ok: false, reason: NO_TRANSCRIBE_ROUTE }));
  }
}

/**
 * The layer every call site asks for. Nothing is opened and no key is read until a call is made, so
 * a caller that never calls a model, and a test run with no credentials, cost nothing. The switch is
 * read here, once per layer, so a process that flips it mid-life is the next layer's problem and
 * never one turn's.
 */
export function modelLayer(routes: ModelLayerRoutes = {}, env: NodeJS.ProcessEnv = process.env): ModelLayer {
  return new TranslatingModelLayer(env, routes);
}

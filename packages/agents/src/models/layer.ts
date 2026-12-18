/**
 * The one layer that translates our call shape (`models/shape.ts`) into whatever provider serves it,
 * and - since M1b - decides WHICH road each call takes.
 *
 * "Small translation" (answer 194): this is the only place in the product that speaks a provider's
 * own request or response format. A call site describes what it wants in our shape and asks the
 * layer for it; when a provider changes, this file changes and the call sites do not.
 *
 * THE ROUTES, and who chooses them. Answer 193 changes how a model is reached, never which model
 * runs: every role reaches its model through the gateway by default, and a process reaches the
 * providers directly only when it opts out (`models/gateway-switch.ts`, `HANDY_MODELS_DIRECT=1`).
 * Everything below is a routing decision made here, never provider code at a call site (answer 194):
 *
 *   structured   The gateway (`models/gateway.ts`), or, on a process that opted out, Anthropic's
 *                Messages API through the project's client. The gateway unreachable on a call
 *                inside a customer's turn - the router, a specialist, the composer, a round of the
 *                lead agent - falls back SILENTLY to the direct Anthropic key where one is
 *                configured, so a gateway outage or an empty gateway account does not stop the desk
 *                replying (answer 198). The key is optional: without it there is no standby and
 *                the gateway's failure is the call's. A refusal because no provider is free that
 *                will neither store nor train on the call is NOT an outage and never reaches the
 *                standby: it takes the desk's existing refusal path (answer 199), which would be
 *                pointless if the same words then went down a route the policy had just refused.
 *   step         One round of the lead agent's tool loop (TECHNICAL-DECISIONS.md 5), on the same
 *                road as `structured`, with the same standby behind it. A text route with no step
 *                cannot run the lead agent, and says so in our shape rather than throwing.
 *   search       One web search for a linked product (`turn/product-pages.ts`), same road and standby:
 *                Anthropic's search tool on the direct route, the gateway's web plugin with its
 *                native engine (Anthropic's search, for a Claude model) through the gateway.
 *   describe    A photo or video, in words, through an injected `ModelLayerRoutes.describe`
 *                (`models/media-description.ts`: Gemini, through the gateway by default).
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
 * Providers load on first use; layer construction checks whether a standby key is present.
 * Importing this module needs no credentials: the test suite runs with none present.
 */
import {
  emptyRecord,
  recordFromUsage,
  searchSources,
  SEARCH_PRICE_SYSTEM,
  SEARCH_SYSTEM,
  claudeEffortFor,
  supportsEffort,
  withSearchFee,
  type SearchCall,
  type SearchResult,
  type AgentMessage,
  type AgentStepCall,
  type AgentStepResult,
  type AgentToolUse,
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
import { DIRECT_TEXT_KEY_ENV } from '@handy-os/contracts';
import { readsAsDryAccount, tell, type BalanceSink } from './balance';
import { noteModelCall, beforeProviderCall, providerSpendGuardActive } from './spend-meter';
import { webSearchRequestsOf } from './cost';
import { tracedDescribe, tracedStep, tracedStructured, tracedTranscribe, tracedRecording } from './traced';
import { type ModelCallRecord } from '@handy-os/desk';

/**
 * The calls that sit inside a customer's turn, and so have the standby behind them (answer 198):
 * the three it named, and the lead agent's rounds, which answer the customer in their place.
 */
const IN_TURN_ROLES: ReadonlySet<ModelCallRecord['role']> = new Set<ModelCallRecord['role']>([
  'router',
  'specialist',
  'composer',
  'lead',
]);

// ---------------------------------------------------------------- structured: Anthropic's Messages API

/** The project's Anthropic client, loaded on first use so a test run without a key never imports it. */
export class AnthropicModelClient implements ModelClient {
  private client: Anthropic | null = null;
  /** What the record calls this road: the direct route a process opted into, or the standby the layer fell back to. */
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
    const effort = claudeEffortFor(call.model, call.effort);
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
      const { error, failure, status } = await this.caught(err);
      return {
        output: null,
        record: {
          ...emptyRecord(call.role, call.model, call.effort, Date.now() - t0, call.context),
          route: this.route,
        },
        refused: false,
        error,
        failure,
        status,
        raw,
      };
    }
  }

  /**
   * One round of the lead agent's tool loop, on the same SDK path as `structured`: the strict tools
   * the model may call, the turn so far in the provider's own message shape, and the closing
   * answer's schema as the output format. The model either asks for tools, which come back as
   * `toolUses` for the loop to run, or calls none and gives its closing answer, which is parsed.
   */
  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const t0 = Date.now();
    const effort = claudeEffortFor(call.model, call.effort);
    let misfit: string | null = null;
    try {
      const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
      const client = await this.get();
      // The SDK parses every text block with the format, words beside a tool call included, so a
      // misfit is only an unusable answer when the model called no tool (below).
      const format = neverThrowing(
        zodOutputFormat(call.final as unknown as Parameters<typeof zodOutputFormat>[0]),
        (reason) => {
          misfit = reason;
        },
      );
      beforeProviderCall();
      const res = await client.messages.parse(
        {
          model: call.model,
          max_tokens: call.maxTokens ?? 4000,
          // The system prompt and the tools are the stable prefix of every round and every turn, so
          // both sit under the one-hour breakpoint (decision 8): the last tool closes the prefix.
          system: [{ type: 'text', text: call.system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
          tools: call.tools.map((tool, i) => ({
            ...tool,
            ...(i === call.tools.length - 1
              ? { cache_control: { type: 'ephemeral' as const, ttl: '1h' as const } }
              : {}),
          })),
          tool_choice: { type: call.toolChoice ?? 'auto' },
          messages: providerMessages(call.messages),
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
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'agent loop',
        usage: tokens,
        cacheWriteTtl,
        response: res,
      });
      tell(this.balance, { source: 'anthropic', dry: false, detail: 'a direct call was paid for' });
      const toolUses: AgentToolUse[] = [];
      const words: string[] = [];
      for (const block of res.content) {
        if (block.type === 'tool_use')
          toolUses.push({
            id: block.id,
            name: block.name,
            input: (block.input ?? {}) as Record<string, unknown>,
          });
        else if (block.type === 'text') words.push(block.text);
      }
      const text = words.length ? words.join('\n') : null;
      if (res.stop_reason === 'refusal')
        return {
          toolUses: [],
          output: null,
          text,
          record,
          refused: true,
          error: 'the model declined the request',
        };
      if (toolUses.length || res.stop_reason === 'tool_use')
        return { toolUses, output: null, text, record, refused: false, error: null };
      if (misfit)
        return {
          toolUses: [],
          output: null,
          text,
          record,
          refused: false,
          error: `Failed to parse structured output: ${misfit}`,
          failure: 'output',
        };
      const output = (res.parsed_output ?? null) as T | null;
      if (output == null)
        return {
          toolUses: [],
          output: null,
          text,
          record,
          refused: false,
          error: `no parseable output (stop_reason ${res.stop_reason ?? 'none'})`,
          failure: 'output',
        };
      return { toolUses: [], output, text, record, refused: false, error: null };
    } catch (err) {
      const { error, failure, status } = await this.caught(err);
      return {
        toolUses: [],
        output: null,
        text: null,
        record: {
          ...emptyRecord(call.role, call.model, call.effort, Date.now() - t0, call.context),
          route: this.route,
        },
        refused: false,
        error,
        failure,
        status,
      };
    }
  }

  /**
   * One web search on Anthropic's own search tool (`web_search_20250305`, the variant the desk's
   * Haiku takes), capped at the call's searches, answered in a few sentences. The fee for each
   * search it ran is metered beside its tokens and put on its record.
   */
  async search(call: SearchCall): Promise<SearchResult> {
    const t0 = Date.now();
    try {
      const client = await this.get();
      beforeProviderCall();
      const res = await client.messages.create(
        {
          model: call.model,
          max_tokens: 1500,
          system: call.purpose === 'price' ? SEARCH_PRICE_SYSTEM : SEARCH_SYSTEM,
          tools: [
            {
              type: 'web_search_20250305',
              name: 'web_search',
              max_uses: call.maxSearches,
              user_location: { type: 'approximate', country: 'GB' },
            },
          ],
          messages: [{ role: 'user', content: call.query }],
          ...(supportsEffort(call.model) ? { output_config: { effort: 'low' as const } } : {}),
        },
        providerSpendGuardActive() ? { maxRetries: 0 } : undefined,
      );
      const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usageOf(res.usage);
      const tokens = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
      const searches = webSearchRequestsOf(res.usage);
      noteModelCall({
        provider: 'anthropic',
        model: call.model,
        shape: 'web search',
        usage: tokens,
        webSearchRequests: searches,
        response: res,
      });
      tell(this.balance, { source: 'anthropic', dry: false, detail: 'a direct call was paid for' });
      const record = withSearchFee(
        {
          ...recordFromUsage(call.role, call.model, null, { ...tokens }, Date.now() - t0, call.context),
          route: this.route,
        },
        searches,
      );
      const words: string[] = [];
      const found: { title?: unknown; url?: unknown }[] = [];
      for (const block of res.content) {
        if (block.type === 'text') {
          words.push(block.text);
          for (const c of block.citations ?? []) if (c.type === 'web_search_result_location') found.push(c);
        }
      }
      for (const block of res.content)
        if (block.type === 'web_search_tool_result' && Array.isArray(block.content))
          found.push(...block.content);
      const answer = words.join('').trim() || null;
      return {
        answer,
        sources: searchSources(found),
        searches,
        record,
        error: answer ? null : `no answer came back (stop_reason ${res.stop_reason ?? 'none'})`,
        ...(answer ? {} : { failure: 'output' as const }),
      };
    } catch (err) {
      const { error, failure } = await this.caught(err);
      return {
        answer: null,
        sources: [],
        searches: 0,
        record: {
          ...emptyRecord(call.role, call.model, null, Date.now() - t0, call.context),
          route: this.route,
        },
        error,
        failure,
      };
    }
  }

  /** A throw from the client, in one line and with where it came from. */
  private async caught(
    err: unknown,
  ): Promise<{ error: string; failure: 'provider' | 'output'; status: number | null }> {
    const thrown = (err as { message?: unknown } | null | undefined)?.message;
    const error = typeof thrown === 'string' ? thrown : String(thrown ?? err);
    const failure = await failureKindOf(err);
    // The SDK's `APIError` carries the HTTP status it was answered with; a time-out or a dropped
    // connection carries none.
    const stated = failure === 'provider' ? (err as { status?: unknown } | null)?.status : null;
    const status = typeof stated === 'number' ? stated : null;
    // The one account the desk cannot do without: an Anthropic key with no credit is the
    // standby gone too (ruling 198), so the sink is told whenever the failure reads as one.
    if (failure === 'provider' && readsAsDryAccount(error))
      tell(this.balance, { source: 'anthropic', dry: true, detail: error.slice(0, 300) });
    return { error, failure, status };
  }
}

/**
 * The turn so far in the provider's message shape: what the model asked for is an assistant
 * message of its words and its tool calls, and what the tools said back is a user message of
 * results, each answering its call by id and marked when it was a refusal or a failure.
 */
export function providerMessages(messages: AgentMessage[]): Anthropic.MessageParam[] {
  return messages.map((m): Anthropic.MessageParam => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'assistant')
      return {
        role: 'assistant',
        content: [
          ...(m.text ? [{ type: 'text' as const, text: m.text }] : []),
          ...m.toolUses.map((t) => ({ type: 'tool_use' as const, id: t.id, name: t.name, input: t.input })),
        ],
      };
    return {
      role: 'user',
      content: m.results.map((r) => ({
        type: 'tool_result' as const,
        tool_use_id: r.toolUseId,
        content: r.content,
        is_error: r.isError,
      })),
    };
  });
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
 * The default route: the gateway, and the direct key silently behind it for the calls inside a
 * customer's turn where that key is configured (answer 198). Pure routing - neither half speaks a
 * provider here.
 */
export class GatewayFirstClient implements ModelClient {
  private readonly standby: ModelClient | null;
  private gateway: ModelClient | null;

  /** Both halves are injectable so the routing can be proved with no credentials and no network. */
  constructor(
    private readonly deps: {
      gateway?: ModelClient;
      /** The standby; null for none. Unset, it is the direct Anthropic key when `env` carries one. */
      standby?: ModelClient | null;
      balance?: BalanceSink;
      env?: Record<string, string | undefined>;
      /** The pause before a customer turn's failed gateway call is asked once more. */
      retryDelayMs?: number;
    } = {},
  ) {
    this.gateway = deps.gateway ?? null;
    this.standby =
      deps.standby !== undefined
        ? deps.standby
        : (deps.env ?? process.env)[DIRECT_TEXT_KEY_ENV]?.trim()
          ? new AnthropicModelClient('standby', deps.balance)
          : null;
  }

  /** The gateway, loaded on first use so no key is read and nothing is imported until a call is made. */
  private async route(): Promise<ModelClient> {
    if (!this.gateway) {
      const { GatewayModelClient } = await import('./gateway');
      this.gateway = new GatewayModelClient({ balance: this.deps.balance });
    }
    return this.gateway;
  }

  /**
   * A call inside a customer's turn that the gateway could not serve is asked of it once more after a
   * short pause: a gateway 500 is most often a moment's upstream fault, and a turn that fails sends the
   * customer nothing. Any other call, a refusal, or an output failure is not asked again.
   */
  private async retried<R extends { failure?: string; error: string | null; record: ModelCallRecord }>(
    role: ModelCallRecord['role'],
    ask: () => Promise<R>,
  ): Promise<R> {
    const first = await ask();
    if (first.failure !== 'provider' || !IN_TURN_ROLES.has(role)) return first;
    // Only a failure the provider did not bill (a 5xx, a time-out) is asked again: an answer it billed
    // and then failed (a 200 carrying an upstream error) would be paid for twice, so it goes straight
    // to the standby (gateway.ts `GatewayError.billed`).
    if ((first as { billed?: true }).billed) return first;
    console.warn(
      `[models] the gateway could not serve the ${role} call (${first.error}); asking it once more`,
    );
    await pause(this.deps.retryDelayMs ?? GATEWAY_RETRY_DELAY_MS);
    const second = await ask();
    return {
      ...second,
      record: { ...second.record, durationMs: second.record.durationMs + first.record.durationMs },
    };
  }

  /** The standby for a call the gateway could not serve, or null when this call has none. */
  private standbyFor(role: ModelCallRecord['role'], out: { failure?: string; error: string | null }) {
    if (out.failure !== 'provider' || !IN_TURN_ROLES.has(role) || !this.standby) return null;
    console.warn(
      `[models] the gateway could not serve the ${role} call (${out.error}); the direct standby takes it`,
    );
    return this.standby;
  }

  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const gateway = await this.route();
    const out = await this.retried(call.role, () => gateway.structured(call));
    const standby = this.standbyFor(call.role, out);
    if (!standby) return out;
    const fallback = await standby.structured(call);
    // The gateway's own latency is part of what the turn cost, so it is added to the standby's.
    return {
      ...fallback,
      record: { ...fallback.record, durationMs: fallback.record.durationMs + (out.record?.durationMs ?? 0) },
    };
  }

  async search(call: SearchCall): Promise<SearchResult> {
    const gateway = await this.route();
    const out = gateway.search
      ? await this.retried(call.role, () => gateway.search!(call))
      : cannotSearch(call);
    const standby = this.standbyFor(call.role, out);
    if (!standby?.search) return out;
    const fallback = await standby.search(call);
    return {
      ...fallback,
      record: { ...fallback.record, durationMs: fallback.record.durationMs + (out.record?.durationMs ?? 0) },
    };
  }

  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const gateway = await this.route();
    const out = gateway.step
      ? await this.retried(call.role, () => gateway.step!(call))
      : cannotRunToolLoop(call);
    const standby = this.standbyFor(call.role, out);
    if (!standby?.step) return out;
    const fallback = await standby.step(call);
    return {
      ...fallback,
      record: { ...fallback.record, durationMs: fallback.record.durationMs + (out.record?.durationMs ?? 0) },
    };
  }
}

/** How long a customer turn's failed gateway call waits before it is asked once more. */
export const GATEWAY_RETRY_DELAY_MS = 1_500;

const pause = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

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
export const NO_TOOL_LOOP = 'the text route cannot run a tool loop';

/** A step asked of a client that has none: a provider failure in our shape, so the lead agent's caller takes its fallback. */
export function cannotRunToolLoop<T>(call: AgentStepCall<T>): AgentStepResult<T> {
  return {
    toolUses: [],
    output: null,
    text: null,
    record: emptyRecord(call.role, call.model, call.effort, 0, call.context),
    refused: false,
    error: NO_TOOL_LOOP,
    failure: 'provider',
  };
}

export const NO_SEARCH = 'the text route cannot search the web';

/** A search asked of a client that has none, in our shape. */
export function cannotSearch(call: SearchCall): SearchResult {
  return {
    answer: null,
    sources: [],
    searches: 0,
    record: emptyRecord(call.role, call.model, null, 0, call.context),
    error: NO_SEARCH,
    failure: 'provider',
  };
}

// ---------------------------------------------------------------- the layer

/** Our shape in, the route that serves it out. The only thing a call site holds. */
class TranslatingModelLayer implements ModelLayer {
  private readonly text: ModelClient;
  private readonly requestProvider: string;
  constructor(
    env: NodeJS.ProcessEnv,
    private readonly routes: ModelLayerRoutes,
  ) {
    this.requestProvider = routes.text ? 'unknown' : gatewayEnabled(env) ? 'openrouter' : 'anthropic';
    this.text =
      routes.text ??
      (gatewayEnabled(env)
        ? new GatewayFirstClient({ balance: routes.balance, env })
        : new AnthropicModelClient('direct', routes.balance));
  }
  // Each route is a span of the desk's trace where one is being taken (./traced.ts); otherwise the call goes straight through.
  structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    return tracedStructured(call, () => this.text.structured(call), this.requestProvider);
  }
  step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const text = this.text;
    return tracedStep(
      call,
      async () => (text.step ? text.step(call) : cannotRunToolLoop(call)),
      this.requestProvider,
    );
  }
  async search(call: SearchCall): Promise<SearchResult> {
    return this.text.search ? this.text.search(call) : cannotSearch(call);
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
 * The layer every call site asks for. No provider connection opens until a call is made, so
 * a caller that never calls a model, and a test run with no credentials, cost nothing. The switch and
 * whether a standby key is present are read here, once per layer, so a process that changes either
 * mid-life is the next layer's problem and never one turn's.
 */
export function modelLayer(routes: ModelLayerRoutes = {}, env: NodeJS.ProcessEnv = process.env): ModelLayer {
  return new TranslatingModelLayer(env, routes);
}

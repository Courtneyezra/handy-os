/**
 * A model call as a span of the desk's trace (@handy-os/telemetry), with the GenAI attributes
 * hand-written on it: the operation, the provider, the model asked for and the one that answered,
 * the tokens in and out, the cache reads and writes, and what the call cost in pence.
 *
 * The model layer is where every call is made, so it is where every call is traced: the layer wraps
 * each of its routes in one of these, and the agent runner's client is wrapped the same way. With no
 * provider installed each wrapper calls straight through. The prompt and the answer are the span's
 * words: kept for an eval runner's collector, never exported from production.
 *
 * Nothing here names a provider's key or reads one.
 */
import {
  modelCallAttributes,
  modelSpanName,
  span,
  tracing,
  type ModelCallAttributes,
} from '@handy-os/telemetry';
import { computeCallCostPence, webSearchRequestsOf, cacheWriteTtlOf } from './cost';
import type {
  AgentStepCall,
  AgentStepResult,
  DescribeCall,
  DescribeResult,
  ModelClient,
  StructuredCall,
  StructuredResult,
  TranscribeCall,
  TranscribeResult,
  TranscribeRecordingResult,
} from './shape';

/** How many web searches a call ran, beside the conventions. */
export const ATTR_HANDY_WEB_SEARCH_REQUESTS = 'handy.web_search_requests';
export const ATTR_HANDY_STOP_REASON = 'handy.stop_reason';
/** The tools a round of the lead agent's loop asked to run, by name, in the order it asked. */
export const ATTR_HANDY_TOOL_USES = 'handy.tool_uses';

/** Which provider served a road of the layer: the gateway, or Anthropic directly (the default road and its standby). */
const providerOf = (route: string | null | undefined): string =>
  route === 'gateway' ? 'openrouter' : 'anthropic';

/** One structured call, traced: the prompt in, the object out, the record's tokens, cost and road. */
export function tracedStructured<T>(
  call: StructuredCall<T>,
  run: () => Promise<StructuredResult<T>>,
  requestProvider = 'unknown',
): Promise<StructuredResult<T>> {
  if (!tracing()) return run();
  return span(
    'model',
    modelSpanName('chat', call.model),
    async (s) => {
      s.set({
        metadata: modelCallAttributes({
          operation: 'chat',
          provider: requestProvider,
          requestModel: call.model,
          role: call.role,
          effort: call.effort,
        }),
      });
      const res = await run();
      const r = res.record;
      const attributes: ModelCallAttributes = {
        operation: 'chat',
        provider: requestProvider === 'scripted' ? 'scripted' : providerOf(r?.route),
        requestModel: call.model,
        responseModel: (r as { reportedModel?: string | null } | undefined)?.reportedModel ?? null,
        inputTokens: r?.inputTokens ?? 0,
        outputTokens: r?.outputTokens ?? 0,
        cacheReadTokens: r?.cacheReadTokens ?? 0,
        cacheWriteTokens: r?.cacheWriteTokens ?? 0,
        costPence: r?.costPence ?? null,
        role: call.role,
        route: r?.route ?? null,
        effort: call.effort,
        refused: res.refused,
        failure: res.failure ?? null,
        durationMs: r?.durationMs ?? null,
      };
      s.set({
        output: res.output ?? (res.raw ? { raw: res.raw } : null),
        metadata: modelCallAttributes(attributes),
        error: res.refused ? 'the model declined the request' : res.error,
      });
      return res;
    },
    { input: { system: call.system, user: call.user }, metadata: { ...call.context } },
  );
}

/**
 * One round of the lead agent's tool loop, traced like a structured call: the same counts and road,
 * and beside them the names of the tools the model asked for. The span's words are the system
 * prompt and the turn's messages in, as a structured span carries its prompt, and out either the
 * closing answer or the tool calls; each tool's own run is a span of the loop's.
 */
export function tracedStep<T>(
  call: AgentStepCall<T>,
  run: () => Promise<AgentStepResult<T>>,
  requestProvider = 'unknown',
): Promise<AgentStepResult<T>> {
  if (!tracing()) return run();
  return span(
    'model',
    modelSpanName('chat', call.model),
    async (s) => {
      s.set({
        metadata: modelCallAttributes({
          operation: 'chat',
          provider: requestProvider,
          requestModel: call.model,
          role: call.role,
          effort: call.effort,
        }),
      });
      const res = await run();
      const r = res.record;
      const attributes: ModelCallAttributes = {
        operation: 'chat',
        provider: requestProvider === 'scripted' ? 'scripted' : providerOf(r?.route),
        requestModel: call.model,
        responseModel: (r as { reportedModel?: string | null } | undefined)?.reportedModel ?? null,
        inputTokens: r?.inputTokens ?? 0,
        outputTokens: r?.outputTokens ?? 0,
        cacheReadTokens: r?.cacheReadTokens ?? 0,
        cacheWriteTokens: r?.cacheWriteTokens ?? 0,
        costPence: r?.costPence ?? null,
        role: call.role,
        route: r?.route ?? null,
        effort: call.effort,
        refused: res.refused,
        failure: res.failure ?? null,
        durationMs: r?.durationMs ?? null,
      };
      s.set({
        output: res.toolUses.length ? { toolUses: res.toolUses } : (res.output ?? null),
        metadata: {
          ...modelCallAttributes(attributes),
          [ATTR_HANDY_TOOL_USES]: res.toolUses.map((t) => t.name),
        },
        error: res.refused ? 'the model declined the request' : res.error,
      });
      return res;
    },
    {
      input: { system: call.system, messages: call.messages, tools: call.tools.map((t) => t.name) },
      metadata: { ...call.context },
    },
  );
}

/** A client whose structured calls are traced; the door wraps a scripted client in it, the layer traces its own. */
export function tracedModelClient(inner: ModelClient, requestProvider = 'unknown'): ModelClient {
  const step = inner.step?.bind(inner);
  return {
    ...(inner.search ? { search: inner.search.bind(inner) } : {}),
    structured: (call) => tracedStructured(call, () => inner.structured(call), requestProvider),
    // A client with no tool loop is handed on without one, so the lead agent's caller can tell.
    ...(step
      ? { step: <T>(call: AgentStepCall<T>) => tracedStep(call, () => step(call), requestProvider) }
      : {}),
  };
}

/** A photo or video description, traced. */
export function tracedDescribe(
  call: DescribeCall,
  run: () => Promise<DescribeResult>,
  provider?: string,
  model: string | null = null,
): Promise<DescribeResult> {
  if (!tracing()) return run();
  return span(
    'model',
    `describe ${call.kind}`,
    async (s) => {
      const res = await run();
      if (res.ok || res.usage) {
        const usage = {
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
          cacheReadTokens: res.usage?.cacheReadTokens ?? 0,
          cacheWriteTokens: res.usage?.cacheWriteTokens ?? 0,
        };
        // A description served from the cache called no provider and cost nothing.
        s.set({
          output: res.ok ? { description: res.description, confidence: res.confidence } : null,
          error: res.ok ? null : res.reason,
          metadata: modelCallAttributes({
            operation: 'describe',
            provider: provider ?? providerOf(res.route),
            responseModel: res.reportedModel,
            requestModel: res.model ?? model,
            ...usage,
            cached: res.cached ?? false,
            costPence: res.cached
              ? 0
              : computeCallCostPence(usage, res.model ?? model, 0, res.usage?.cacheWriteTtl),
            route: res.route ?? null,
            durationMs: res.durationMs,
          }),
        });
      } else s.set({ output: null, error: res.reason });
      return res;
    },
    {
      metadata: modelCallAttributes({
        operation: 'describe',
        provider: provider ?? 'anthropic',
        requestModel: model,
      }),
      input: {
        mediaId: call.mediaId,
        kind: call.kind,
        mimeType: call.mimeType,
        customerContext: call.customerContext,
      },
    },
  );
}

/** A voice note's transcription, traced. */
export function tracedTranscribe(
  call: TranscribeCall,
  run: () => Promise<TranscribeResult>,
): Promise<TranscribeResult> {
  if (!tracing()) return run();
  return span(
    'model',
    'transcribe voice note',
    async (s) => {
      const res = await run();
      s.set(
        res.ok
          ? {
              output: { text: res.text },
            }
          : { output: null, error: res.reason },
      );
      return res;
    },
    {
      input: { mime: call.mime, bytes: call.bytes.length },
      metadata: modelCallAttributes({
        operation: 'transcribe',
        provider: 'deepgram',
        requestModel: null,
      }),
    },
  );
}

export function tracedRecording<T extends TranscribeRecordingResult | string | null>(
  run: () => Promise<T>,
  model: string | null = null,
): Promise<T> {
  if (!tracing()) return run();
  return span(
    'model',
    'transcribe recording',
    async (s) => {
      const result = await run();
      s.set({
        output: typeof result === 'string' ? { text: result } : result?.ok ? { text: result.text } : null,
        error: result && typeof result === 'object' && !result.ok ? result.reason : null,
      });
      return result;
    },
    {
      metadata: modelCallAttributes({
        operation: 'transcribe',
        provider: 'deepgram',
        requestModel: model,
      }),
    },
  );
}

/** What a traced agent request shows of itself: its system prompt, its messages and its tools by name. */
function agentInput(body: AgentRequest): { system: unknown; messages: unknown; tools: unknown[] } {
  const tools: unknown[] = Array.isArray(body?.tools) ? body.tools : [];
  return {
    system: body?.system ?? null,
    messages: body?.messages ?? [],
    tools: tools.map((t) => {
      const tool = t as { name?: unknown; type?: unknown } | null | undefined;
      return tool?.name ?? tool?.type;
    }),
  };
}

/** The agent runner's client, as that runner holds it. */
interface MessagesClient {
  messages: { create(body: unknown, options?: unknown): Promise<unknown> };
}

/** An agent request and its answer, as far as the span reads them: both are a provider's own shapes, so nothing in them is taken to be there. */
type AgentRequest =
  { model?: unknown; system?: unknown; messages?: unknown; tools?: unknown } | null | undefined;
type AgentAnswer =
  | {
      content?: unknown;
      stop_reason?: unknown;
      model?: unknown;
      usage?: {
        input_tokens?: number | null;
        output_tokens?: number | null;
        cache_read_input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
      } | null;
    }
  | null
  | undefined;

/**
 * The agent runner's client with each `messages.create` traced. Asked while a provider is installed
 * only: otherwise the caller is handed back the very client it gave. `what` names the span: the
 * runner's own loop is `agent`, and the estimator's web search, a request of its own with the billed
 * search tool, is `web search`. The span carries the call's price, the search fee included, so a
 * trace shows what each of them cost.
 */
export function tracedAgentClient<C extends MessagesClient>(client: C, what = 'agent'): C {
  if (!tracing()) return client;
  const create = (request: unknown, options?: unknown) =>
    span(
      'model',
      `${what} ${String((request as AgentRequest)?.model ?? 'model')}`,
      async (s) => {
        const body = request as AgentRequest;
        const answer = await client.messages.create(request, options);
        const res = answer as AgentAnswer;
        const model = typeof body?.model === 'string' ? body.model : null;
        const usage = {
          inputTokens: res?.usage?.input_tokens ?? 0,
          outputTokens: res?.usage?.output_tokens ?? 0,
          cacheReadTokens: res?.usage?.cache_read_input_tokens ?? 0,
          cacheWriteTokens: res?.usage?.cache_creation_input_tokens ?? 0,
        };
        const webSearchRequests = webSearchRequestsOf(res?.usage);
        s.set({
          output: res?.content ?? null,
          metadata: {
            ...modelCallAttributes({
              operation: 'chat',
              provider: 'anthropic',
              requestModel: model,
              responseModel: typeof res?.model === 'string' ? res.model : null,
              ...usage,
              costPence: computeCallCostPence(usage, model, webSearchRequests, cacheWriteTtlOf(body)),
            }),
            [ATTR_HANDY_WEB_SEARCH_REQUESTS]: webSearchRequests,
            [ATTR_HANDY_STOP_REASON]: res?.stop_reason ?? null,
          },
        });
        return answer;
      },
      { input: agentInput(request as AgentRequest) },
    );
  // The runner calls `messages.create` and nothing else, so that is all the traced client carries.
  return { messages: { create } } as unknown as C;
}

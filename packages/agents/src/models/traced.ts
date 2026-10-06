/**
 * A model call as a span of the desk's trace (server/comms-v2/trace.ts).
 *
 * The model layer is where every call is made, so it is where every call is traced: the layer wraps
 * each of its routes in one of these, and the shared agent runner's client (server/agent-runner/
 * model-client.ts) is wrapped the same way for the two agents that reach a model through it. With no
 * trace collector installed, which is every production call, each wrapper calls straight through.
 *
 * Nothing here names a provider or reads a key.
 */
import { computeCallCostPence, webSearchRequestsOf } from './cost';
import { span, tracing } from '@handy-os/desk';
import type {
  DescribeCall,
  DescribeResult,
  ModelClient,
  StructuredCall,
  StructuredResult,
  TranscribeCall,
  TranscribeResult,
} from './shape';

/** One structured call, traced: the prompt in, the object out, the record's tokens, cost and road. */
export function tracedStructured<T>(
  call: StructuredCall<T>,
  run: () => Promise<StructuredResult<T>>,
): Promise<StructuredResult<T>> {
  if (!tracing()) return run();
  return span(
    'model',
    `${call.role} ${call.model}`,
    async (s) => {
      const res = await run();
      const r = res.record;
      s.set({
        output: res.output ?? (res.raw ? { raw: res.raw } : null),
        metadata: {
          role: call.role,
          model: call.model,
          effort: call.effort,
          route: r?.route ?? null,
          reportedModel: (r as { reportedModel?: string | null } | undefined)?.reportedModel ?? null,
          inputTokens: r?.inputTokens ?? 0,
          outputTokens: r?.outputTokens ?? 0,
          cacheReadTokens: r?.cacheReadTokens ?? 0,
          cacheWriteTokens: r?.cacheWriteTokens ?? 0,
          costPence: r?.costPence ?? null,
          durationMs: r?.durationMs ?? null,
          refused: res.refused,
          failure: res.failure ?? null,
        },
        error: res.refused ? 'the model declined the request' : res.error,
      });
      return res;
    },
    { input: { system: call.system, user: call.user } },
  );
}

/** A client whose structured calls are traced; the door wraps a scripted client in it, the layer traces its own. */
export function tracedModelClient(inner: ModelClient): ModelClient {
  return { structured: (call) => tracedStructured(call, () => inner.structured(call)) };
}

/** A photo or video description, traced. */
export function tracedDescribe(
  call: DescribeCall,
  run: () => Promise<DescribeResult>,
): Promise<DescribeResult> {
  if (!tracing()) return run();
  return span(
    'model',
    `describe ${call.kind}`,
    async (s) => {
      const res = await run();
      if (res.ok) {
        const usage = {
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
          cacheReadTokens: res.usage?.cacheReadTokens ?? 0,
          cacheWriteTokens: res.usage?.cacheWriteTokens ?? 0,
        };
        // A description served from the cache called no provider and cost nothing.
        s.set({
          output: { description: res.description, confidence: res.confidence },
          metadata: {
            model: res.model,
            route: res.route ?? null,
            cached: res.cached ?? false,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            costPence: res.cached ? 0 : computeCallCostPence(usage, res.model),
            durationMs: res.durationMs,
          },
        });
      } else s.set({ output: null, error: res.reason });
      return res;
    },
    {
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
      s.set(res.ok ? { output: { text: res.text } } : { output: null, error: res.reason });
      return res;
    },
    { input: { mime: call.mime, bytes: call.bytes.length } },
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

/** The shared agent runner's client, as that runner holds it. */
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
 * The agent runner's client with each `messages.create` traced. Asked while a trace is being taken
 * only: untraced, the caller is handed back the very client it gave. `what` names the span: the
 * runner's own loop is `agent`, and the estimator's web search, a request of its own with the billed
 * search tool (server/estimator/estimator-tools.ts), is `web search`. The span carries the call's
 * price, the search fee included, so a trace shows what each of them cost.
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
            model: body?.model ?? null,
            stopReason: res?.stop_reason ?? null,
            ...usage,
            webSearchRequests,
            costPence: computeCallCostPence(usage, model, webSearchRequests),
          },
        });
        return answer;
      },
      { input: agentInput(request as AgentRequest) },
    );
  // The runner calls `messages.create` and nothing else, so that is all the traced client carries.
  return { messages: { create } } as unknown as C;
}

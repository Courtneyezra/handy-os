/**
 * The desk's text models, and how a call site reaches any model at all.
 *
 * The lineup is TECHNICAL-DECISIONS.md decision 6: the router on Haiku 5.5, the lead agent's
 * specialists and the composer on Sonnet 5.5, and the quote agent on Sonnet 5.5 until the quote-edit
 * eval justifies Opus 5.5 (a one-line change here). The earlier rulings on models (answers 30 and 189)
 * named the previous generation; the decision supersedes them, and `./cost.ts` prices every id here.
 *
 * How a model is reached is not decided here. Every model call in the product is made in one
 * internal shape (`./shape.ts`) and one small layer translates that shape to whatever provider serves
 * it (`./layer.ts`, answer 194): a call site asks for `modelLayer()` and never names a provider. This
 * module names the models, which answer 193 does not change, and carries the doubles the door and the
 * tests stand in for the layer.
 *
 * Effort: every model here takes an effort control; thinking is adaptive by default and is left
 * unset. The router asks for "low", the cheapest reading the model allows.
 *
 * The client is a dependency so every module above this line is testable with a scripted fake.
 */
import { refuseProductionHost } from '@handy-os/contracts';
import { computeCostPence } from './cost';
import { type ModelCallRecord } from '@handy-os/desk';
import {
  emptyRecord,
  type AgentMessage,
  type AgentStepCall,
  type AgentStepResult,
  type AgentToolUse,
  type Effort,
  type ModelClient,
  type StructuredCall,
  type StructuredResult,
} from './shape';
import { cannotRunToolLoop } from './layer';
import { modelSetting } from './settings';

export {
  emptyRecord,
  recordFromUsage,
  supportsEffort,
  audioExtFor,
  withContext,
  recordFromTranscription,
} from './shape';
export type {
  AgentMessage,
  AgentStepCall,
  AgentStepResult,
  AgentToolResult,
  AgentToolUse,
  CallContext,
  Effort,
  ModelClient,
  ModelLayer,
  ModelUsage,
  StructuredCall,
  StructuredResult,
  DescribeCall,
  DescribeResult,
  TranscribeCall,
  TranscribeResult,
  SearchCall,
  SearchResult,
  SearchSource,
} from './shape';
export {
  AnthropicModelClient,
  cannotRunToolLoop,
  cannotSearch,
  failureKindOf,
  modelLayer,
  NO_SEARCH,
  NO_TOOL_LOOP,
} from './layer';
export { MODEL_SETTINGS, modelServes, modelSetting, type ModelSettingRole } from './settings';

// Each is the role's default; a deploy may name another with its setting (`./settings.ts`).
export const ROUTER_MODEL = modelSetting('router', 'claude-haiku-5-5');
export const SPECIALIST_MODEL = modelSetting('specialist', 'claude-sonnet-5-5');
export const COMPOSER_MODEL = modelSetting('composer', 'claude-sonnet-5-5');
/** The lead agent, whose turn loop calls the tools and gives the closing answer, on Sonnet 5.5 (decision 6). */
export const LEAD_MODEL = modelSetting('lead', 'claude-sonnet-5-5');
/** The web search for a linked product: the router's Haiku, which takes Anthropic's search tool. */
export const SEARCH_MODEL = ROUTER_MODEL;
/** The quote agent (WP5). Opus 5.5 when the quote-edit eval justifies it (decision 6). */
export const QUOTE_MODEL = modelSetting('quote', 'claude-sonnet-5-5');

/**
 * The sandbox door's fault switch (answer 170's drive, desk/sandbox-door.ts `POST /fault`): `router`
 * makes the router's call fail, so the fallback route runs; `router_and_fallback` makes every call on
 * the turn fail, so the fallback route fails too; `router_names_exception` makes the router's reading
 * fail with an exception name written where an intent belongs, the failure answer 212 describes, so the
 * hold and the page that gap asks for are drivable; `provider` makes the model provider
 * refuse every call (no answer comes back, `failure: 'provider'`, as a spent account or an outage looks
 * to the layer), so the model-health alarm's page and the health read's `cannot_answer` are drivable
 * (`§boxes` "Observability, cost tracker"; answer 170). `specialist` fails the specialist calls
 * alone, with an answer that came back unusable (`failure: 'output'`): the router reads the turn, the
 * composer still writes, and the desk answers what it can - which is the one failure that pages
 * nobody and raises no card where the reply is still right (answer 215), so it was drivable nowhere
 * until this existed and its only trace is the run record's `failures`. `off` passes every call
 * through.
 */
export const MODEL_FAULTS = [
  'off',
  'router',
  'router_and_fallback',
  'router_names_exception',
  'provider',
  'specialist',
] as const;
export type ModelFault = (typeof MODEL_FAULTS)[number];

/** What the provider says while the door's `provider` fault is on: a refusal in the provider's own voice, so the page carries words like the real thing's. */
export const PROVIDER_REFUSED_ERROR =
  "400 the door's fault switch made the model provider refuse: Your credit balance is too low to access the API (sandbox fault, not a real bill)";

/**
 * What the door's `router_names_exception` fault returns in place of a reading: a reading that writes
 * an exception name where an intent belongs, which is exactly what the installed SDK's zod helper lets
 * the model do (router.ts `routerOutputSchema`). It fails the schema, so the reading fails and its raw
 * output names `trust_doubt`: answer 212's silently skipped tier-one stop, drivable on the door. How
 * often a live reading fails this way rather than another has never been measured. It carries nobody's words, so what a reader takes from
 * it is the name alone.
 */
export const ROUTER_NAMED_EXCEPTION_RAW = JSON.stringify({
  continuity: 'continue',
  intent: 'quote_request',
  proposedStage: 'scoping',
  party: 'customer',
  exception: null,
  turnKind: 'question',
  asks: [
    { intent: 'trust_doubt', words: '' },
    { intent: 'quote_request', words: '' },
  ],
});
/** What the door's `router_names_exception` fault says went wrong, in the shape the SDK's helper words a schema mismatch. */
export const ROUTER_NAMED_EXCEPTION_ERROR =
  "the door's fault switch made the router call fail: Failed to parse structured output (an exception name where an intent belongs)";

/**
 * What the door's composer fault does to every composer call: `reply` writes these words in place of
 * the model, with the ids it claims to cite; `delayMs` holds the call open that long first, so a
 * message can be sent while the reply is being written (answers 2, 27, 91). Either or both.
 */
export interface ComposerScript {
  reply?: string;
  factIds?: string[];
  kbIds?: string[];
  delayMs?: number;
}

/** The longest the door's composer fault may hold a composer call open. */
export const COMPOSER_DELAY_MAX_MS = 60_000;

export class FaultModelClient implements ModelClient {
  constructor(
    private readonly inner: ModelClient,
    private readonly fault: () => ModelFault,
    private readonly composer: () => ComposerScript | null = () => null,
  ) {
    refuseProductionHost('the fault model client');
  }
  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const f = this.fault();
    if (f === 'provider') {
      return {
        output: null,
        record: emptyRecord(call.role, call.model, call.effort, 0, call.context),
        refused: false,
        error: PROVIDER_REFUSED_ERROR,
        failure: 'provider',
      };
    }
    if (f === 'router_names_exception' && call.role === 'router') {
      return {
        output: null,
        record: emptyRecord(call.role, call.model, call.effort, 0, call.context),
        refused: false,
        error: ROUTER_NAMED_EXCEPTION_ERROR,
        failure: 'output',
        raw: ROUTER_NAMED_EXCEPTION_RAW,
      };
    }
    if (
      f === 'router_and_fallback' ||
      (f === 'router' && call.role === 'router') ||
      (f === 'specialist' && call.role === 'specialist')
    ) {
      return {
        output: null,
        record: emptyRecord(call.role, call.model, call.effort, 0, call.context),
        refused: false,
        error: `the door's fault switch made the ${call.role} call fail`,
        failure: 'output',
      };
    }
    // The composer fault (`POST /fault { composer }`): the composer "writes" the scripted words, so a
    // guard can be driven against a reply no obedient model would write (Contract 4's done-lines).
    const script = call.role === 'composer' ? this.composer() : null;
    if (script?.delayMs) await new Promise((r) => setTimeout(r, script.delayMs));
    if (script?.reply !== undefined) {
      const parsed = call.schema.safeParse({
        reply: script.reply,
        factIds: script.factIds ?? [],
        kbIds: script.kbIds ?? [],
      });
      if (parsed.success)
        return {
          output: parsed.data,
          record: emptyRecord(call.role, call.model, call.effort, 0, call.context),
          refused: false,
          error: null,
        };
    }
    return this.inner.structured(call);
  }
  /**
   * The lead agent's round under the same switch: `provider` refuses it as the provider would, and
   * `router_and_fallback` fails it as it fails every call on the turn. The faults aimed at one role
   * of the old pipeline leave it alone, and so does the composer script.
   */
  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const f = this.fault();
    const record = emptyRecord(call.role, call.model, call.effort, 0, call.context);
    if (f === 'provider')
      return {
        toolUses: [],
        output: null,
        text: null,
        record,
        refused: false,
        error: PROVIDER_REFUSED_ERROR,
        failure: 'provider',
      };
    if (f === 'router_and_fallback')
      return {
        toolUses: [],
        output: null,
        text: null,
        record,
        refused: false,
        error: `the door's fault switch made the ${call.role} call fail`,
        failure: 'output',
      };
    return this.inner.step ? this.inner.step(call) : cannotRunToolLoop(call);
  }
}

/** A scripted provider failure: `{ error }`, with the HTTP status it came back with where a test names one. */
function isScriptedFailure(out: unknown): out is { error: unknown; status?: unknown } {
  if (!out || typeof out !== 'object' || !('error' in out)) return false;
  const keys = Object.keys(out);
  return keys.length === 1 || (keys.length === 2 && 'status' in out);
}

/**
 * A scripted client for tests: one handler per role, or a queue of outputs. A handler's `{ error }` is a provider failure, and `{ error, status }` one with that HTTP status.
 * The `lead` handler scripts the lead agent's rounds: `{ tools: [...] }` asks for tools, `{ final }` is
 * the closing answer, and `{ refused: true }` and `{ error }` are as for a structured call.
 */
export class FakeModelClient implements ModelClient {
  readonly calls: Array<{
    role: ModelCallRecord['role'];
    model: string;
    effort: Effort;
    system: string;
    user: string;
    tools?: StructuredCall<unknown>['tools'];
  }> = [];
  constructor(
    private readonly handlers: Partial<
      Record<
        ModelCallRecord['role'],
        (call: {
          user: string;
          system: string;
          tools?: StructuredCall<unknown>['tools'];
          n: number;
          /** The turn so far, on a lead agent's round only. */
          messages?: AgentMessage[];
        }) => unknown | { refused: true } | { error: string; status?: number }
      >
    >,
  ) {
    refuseProductionHost('the fake model client');
  }
  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    this.calls.push({
      role: call.role,
      model: call.model,
      effort: call.effort,
      system: call.system,
      user: call.user,
      tools: call.tools,
    });
    const n = this.calls.filter((c) => c.role === call.role).length;
    const h = this.handlers[call.role];
    const record = this.fakeRecord(call.role, call.model, call.effort, call.context);
    if (!h)
      return {
        output: null,
        record,
        refused: false,
        error: `no fake handler for ${call.role}`,
        failure: 'provider',
      };
    const out = await h({ user: call.user, system: call.system, tools: call.tools, n });
    if (out && typeof out === 'object' && 'refused' in out)
      return { output: null, record, refused: true, error: 'the model declined the request' };
    if (isScriptedFailure(out))
      return {
        output: null,
        record,
        refused: false,
        error: String(out.error),
        failure: 'provider',
        ...(typeof out.status === 'number' ? { status: out.status } : {}),
      };
    const parsed = call.schema.safeParse(out);
    // The scripted output as it was written, so a test can drive a reading that failed to parse and is
    // still asked what it named (`StructuredResult.raw`; router.ts `namedInFailedReading`).
    if (!parsed.success)
      return {
        output: null,
        record,
        refused: false,
        error: `fake output does not fit the schema: ${parsed.error.message}`,
        failure: 'output',
        raw: JSON.stringify(out),
      };
    return { output: parsed.data, record, refused: false, error: null };
  }

  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const last = call.messages.at(-1);
    const user = JSON.stringify(last ?? null);
    this.calls.push({
      role: call.role,
      model: call.model,
      effort: call.effort,
      system: call.system,
      user,
      tools: call.tools,
    });
    const n = this.calls.filter((c) => c.role === 'lead').length;
    const h = this.handlers['lead'];
    const record = this.fakeRecord(call.role, call.model, call.effort, call.context);
    const failed = (error: string, failure: 'provider' | 'output', status?: number): AgentStepResult<T> => ({
      toolUses: [],
      output: null,
      text: null,
      record,
      refused: false,
      error,
      failure,
      ...(status === undefined ? {} : { status }),
    });
    if (!h) return failed('no fake handler for lead', 'provider');
    const out = (await h({ user, system: call.system, tools: call.tools, n, messages: call.messages })) as {
      tools?: Array<{ name: string; input: Record<string, unknown>; id?: string }>;
      final?: unknown;
      refused?: boolean;
      error?: unknown;
      status?: unknown;
    } | null;
    if (out?.refused)
      return {
        toolUses: [],
        output: null,
        text: null,
        record,
        refused: true,
        error: 'the model declined the request',
      };
    if (typeof out?.error === 'string')
      return failed(out.error, 'provider', typeof out.status === 'number' ? out.status : undefined);
    if (Array.isArray(out?.tools)) {
      const toolUses: AgentToolUse[] = out.tools.map((t, i) => ({
        id: t.id ?? `toolu_fake_${n}_${i}`,
        name: t.name,
        input: t.input,
      }));
      return { toolUses, output: null, text: null, record, refused: false, error: null };
    }
    const parsed = call.final.safeParse(out?.final);
    if (!parsed.success)
      return failed(`fake output does not fit the schema: ${parsed.error.message}`, 'output');
    return { toolUses: [], output: parsed.data, text: null, record, refused: false, error: null };
  }

  /** The record every scripted call leaves: a small, priced call, the same for each shape. */
  private fakeRecord(
    role: ModelCallRecord['role'],
    model: string,
    effort: Effort,
    context: StructuredCall<unknown>['context'],
  ): ModelCallRecord {
    return {
      ...emptyRecord(role, model, effort, 1, context),
      inputTokens: 100,
      outputTokens: 50,
      costPence: computeCostPence(
        { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
        model,
      ),
    };
  }
}

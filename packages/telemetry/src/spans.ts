/**
 * The span API every step of the desk is recorded through, over the OpenTelemetry API.
 *
 * A failed journey has to show WHICH step went wrong: the router's reading, a lane's specialist, a
 * tool on its server, a model call, a guard, the composer or the one sender. Each of those is one
 * span here, nested under the span that was open when it began. Where it goes depends on what the
 * process installed: the Node SDK (`./node.ts`) exports it to the OTLP receiver, the collector
 * (`./collector.ts`) keeps it in memory for an eval runner, and with neither installed every call
 * here runs its function and returns, at the cost of one flag read.
 *
 * WHAT LEAVES THE PROCESS. A span exported from production carries ids and state, never a person's
 * words: the kind of step, the business and the event it is for, the model, the tokens, the cost,
 * the outcome. A span's `input` and `output` (a prompt, a reply, a tool's answer) are kept only
 * where a collector asked for them (`withTrace`), which the eval runners do and production never
 * does. The attribute names of a model call follow the GenAI semantic conventions, hand-written
 * because those conventions are still at development stability (TECHNICAL-DECISIONS.md, 20).
 */
import {
  context,
  createContextKey,
  SpanStatusCode,
  trace,
  type Attributes,
  type AttributeValue,
  type Context,
  type Span as OtelSpan,
} from '@opentelemetry/api';

/**
 * What a span is a step of. `door` is one call on the sandbox door; `turn` one customer turn through
 * the desk and `clock` one clock pass; `workflow` and `step` are a durable workflow and one of its
 * steps; the rest are the steps inside a turn.
 */
export const SPAN_KINDS = [
  'door',
  'turn',
  'clock',
  'workflow',
  'step',
  'router',
  'specialist',
  'tool',
  'model',
  'composer',
  'guards',
  'template',
  'sender',
  'hold',
  'human',
] as const;
export type SpanKind = (typeof SPAN_KINDS)[number];

export interface TraceSpan {
  /** OpenTelemetry identity, retained for external trace links. */
  traceId: string;
  businessId?: string;
  eventId?: string;
  caseId?: string;
  id: string;
  parentId: string | null;
  /** The order spans BEGAN in, across the collector: a parent's is lower than its children's. */
  seq: number;
  kind: SpanKind;
  name: string;
  startedAt: string;
  endedAt: string;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  /** The step failed: a model call that did not answer, a tool that refused, a guard that failed, a send refused. */
  error: string | null;
  /** The step worked and is still worth a look when the turn went wrong: a held item, a fallback route, an empty reply. */
  flag: string | null;
}

export interface SpanFields {
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  error?: string | null;
  flag?: string | null;
}

/** What a step says about itself while it runs. Every call merges; on a span nobody is collecting, each is a no-op. */
export interface SpanHandle {
  set(fields: SpanFields): void;
}

const NOOP: SpanHandle = { set() {} };

/** The longest string a span keeps, so a system prompt or a transcript cannot make a trace unreadable. */
export const SPAN_TEXT_MAX = 12_000;

/** The tracer every span here is started from. */
export const TRACER_NAME = 'handy-os';

/** The attribute names a span of ours carries. Ids and state only; the words are gated (`ATTR_INPUT`, `ATTR_OUTPUT`). */
export const ATTR_KIND = 'handy.kind';
export const ATTR_SEQ = 'handy.seq';
export const ATTR_ERROR = 'handy.error';
export const ATTR_FLAG = 'handy.flag';
export const ATTR_INPUT = 'handy.input';
export const ATTR_OUTPUT = 'handy.output';
export const ATTR_BUSINESS_ID = 'handy.business_id';
export const ATTR_EVENT_ID = 'handy.event_id';
/** The case a turn or a clock pass is for, from its `caseId` metadata, carried by every span inside it. */
export const ATTR_CASE_ID = 'handy.case_id';
export const ATTR_LANE = 'handy.lane';
/** A metadata key with no dot in it is exported under this prefix; a dotted one (`gen_ai.usage.input_tokens`) as itself. */
export const META_PREFIX = 'handy.meta.';

/** The attributes a whole turn carries, set once by whoever runs it and read by every span inside. */
export interface TraceAttributes {
  businessId?: string;
  eventId?: string;
  caseId?: string;
}

const LABEL_KEY = createContextKey('handy.lane');
const WORDS_KEY = createContextKey('handy.words');
const ATTRIBUTES_KEY = createContextKey('handy.attributes');

/** The steps a model call is made for: the router's reading, a lane's specialist, the composer. */
const LANE_KINDS: ReadonlySet<SpanKind> = new Set<SpanKind>(['router', 'specialist', 'composer']);

let installed = false;

/**
 * Told by the Node SDK and the collector that a recording tracer provider is in place. Until then
 * `span` runs its function and keeps nothing, so a process that installed neither pays one flag read
 * per step and nothing else.
 */
export function markTracingInstalled(): void {
  installed = true;
}

/** For tests that tear a provider down. */
export function markTracingUninstalled(): void {
  installed = false;
}

/** Whether the call in hand is being recorded. */
export function tracing(): boolean {
  return installed;
}

/**
 * The lane the call in hand is being made in: the name of the nearest router, specialist or composer
 * span around it ("router", "quoting", "composer (retry)"), or null outside any. The eval runners'
 * spend meter files each model call under it, so a run record says which lane spent what.
 */
export function traceLabel(): string | null {
  return (context.active().getValue(LABEL_KEY) as string | undefined) ?? null;
}

/** Whether a span in the call in hand may keep its words. Only a collector's `withTrace` says yes. */
export function wordsAllowed(): boolean {
  return context.active().getValue(WORDS_KEY) === true;
}

/** Run `fn` with every span inside it allowed its words. For the collector and tests; never production. */
export function withWords<T>(fn: () => T): T {
  return context.with(context.active().setValue(WORDS_KEY, true), fn);
}

/** The attributes the turn in hand carries. */
export function traceAttributes(): TraceAttributes {
  return (context.active().getValue(ATTRIBUTES_KEY) as TraceAttributes | undefined) ?? {};
}

/** Run `fn` with these attributes on every span inside it: the business and the event a turn is for. */
export function withTraceAttributes<T>(attributes: TraceAttributes, fn: () => T): T {
  const merged = { ...traceAttributes(), ...attributes };
  return context.with(context.active().setValue(ATTRIBUTES_KEY, merged), fn);
}

/** A value as a span keeps it: a plain copy, long strings cut. Anything that cannot be copied is named, never thrown. */
export function traceValue(value: unknown, textMax = SPAN_TEXT_MAX): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(
      JSON.stringify(value, (_k, v) =>
        typeof v === 'string' && v.length > textMax
          ? `${v.slice(0, textMax)}... [${v.length - textMax} more characters]`
          : v,
      ),
    );
  } catch {
    return '[a value that could not be copied]';
  }
}

function merge(into: SpanFields, fields: SpanFields): void {
  if (fields.input !== undefined) into.input = fields.input;
  if (fields.output !== undefined) into.output = fields.output;
  if (fields.metadata) into.metadata = { ...into.metadata, ...fields.metadata };
  if (fields.error !== undefined) into.error = fields.error;
  if (fields.flag !== undefined) into.flag = fields.flag;
}

/** A metadata value as an attribute: a scalar as itself, anything else as JSON, nothing for null. */
function attributeValue(value: unknown, full = false): AttributeValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  const copied = traceValue(value, full ? Infinity : SPAN_TEXT_MAX);
  return copied === undefined ? undefined : JSON.stringify(copied);
}

/** The attribute a metadata key is exported as. */
export function metadataAttribute(key: string): string {
  return key.includes('.') ? key : `${META_PREFIX}${key}`;
}

/** Everything a span is told, as its attributes, with the words only where they are allowed. */
function attributesOf(kind: SpanKind, fields: SpanFields, words: boolean): Attributes {
  const out: Attributes = { [ATTR_KIND]: kind };
  const turn = traceAttributes();
  if (turn.businessId) out[ATTR_BUSINESS_ID] = turn.businessId;
  if (turn.eventId) out[ATTR_EVENT_ID] = turn.eventId;
  if (turn.caseId) out[ATTR_CASE_ID] = turn.caseId;
  for (const [key, value] of Object.entries(fields.metadata ?? {})) {
    const attribute = attributeValue(value);
    if (attribute !== undefined) out[metadataAttribute(key)] = attribute;
  }
  if (fields.error) out[ATTR_ERROR] = words ? fields.error : 'error';
  if (fields.flag) out[ATTR_FLAG] = words ? fields.flag : 'flagged';
  if (words) {
    const input = attributeValue(fields.input, true);
    const output = attributeValue(fields.output, true);
    if (input !== undefined) out[ATTR_INPUT] = typeof input === 'string' ? input : JSON.stringify(input);
    if (output !== undefined) out[ATTR_OUTPUT] = typeof output === 'string' ? output : JSON.stringify(output);
  }
  return out;
}

function finish(otel: OtelSpan, kind: SpanKind, fields: SpanFields, words: boolean): void {
  // A span that cannot be kept must never be what fails the step it watched.
  try {
    otel.setAttributes(attributesOf(kind, fields, words));
    if (fields.error)
      otel.setStatus({
        code: SpanStatusCode.ERROR,
        ...(words ? { message: fields.error.slice(0, 500) } : {}),
      });
    otel.end();
  } catch {
    /* not kept */
  }
}

function childContext(kind: SpanKind, name: string, otel: OtelSpan): Context {
  const ctx = trace.setSpan(context.active(), otel);
  return LANE_KINDS.has(kind) ? ctx.setValue(LABEL_KEY, name) : ctx;
}

/**
 * One step, as a span around `fn`. Spans begun inside `fn` are its children. A throw is recorded as
 * the span's error and thrown on unchanged. With no provider installed, this is `fn(NOOP)`.
 */
export async function span<T>(
  kind: SpanKind,
  name: string,
  fn: (s: SpanHandle) => Promise<T> | T,
  fields: SpanFields = {},
): Promise<T> {
  if (!installed) return fn(NOOP);
  // A step for a case (a turn, a clock pass) puts the case on itself and on every span inside it.
  const caseId = fields.metadata?.caseId;
  if (typeof caseId === 'string' && traceAttributes().caseId !== caseId)
    return withTraceAttributes({ caseId }, () => span(kind, name, fn, fields));
  const words = wordsAllowed();
  const otel = trace.getTracer(TRACER_NAME).startSpan(name, { attributes: { [ATTR_KIND]: kind } });
  const kept: SpanFields = { ...fields };
  try {
    return await context.with(childContext(kind, name, otel), () => fn({ set: (f) => merge(kept, f) }));
  } catch (err) {
    kept.error =
      kept.error ?? `threw: ${String((err as { message?: unknown } | null | undefined)?.message ?? err)}`;
    throw err;
  } finally {
    finish(otel, kind, kept, words);
  }
}

/** A step that has already happened (a guard run, a held item), recorded as a span with no length. Untraced, nothing. */
export function note(kind: SpanKind, name: string, fields: SpanFields | (() => SpanFields) = {}): void {
  if (!installed) return;
  try {
    const resolved = typeof fields === 'function' ? fields() : fields;
    const otel = trace.getTracer(TRACER_NAME).startSpan(name, { attributes: { [ATTR_KIND]: kind } });
    finish(otel, kind, resolved, wordsAllowed());
  } catch {
    /* not kept */
  }
}

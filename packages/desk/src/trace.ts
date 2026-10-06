/**
 * Step-by-step tracing of the desk, for the eval runner and nobody else.
 *
 * A failed journey has to show WHICH step went wrong: the router's reading, a lane's specialist, a
 * tool on its server, a model call, a guard, the composer or the one sender. Each of those records
 * one span here, nested under the span that was open when it began, and the sandbox door hands the
 * spans to whoever drives it (`GET /trace`, desk/sandbox-door.ts). The eval runner turns them into
 * one trace per conversation (server/evals/comms-v2/journey-trace.ts).
 *
 * NEVER FROM PRODUCTION. Nothing is recorded unless a collector was installed for the call in hand
 * (`withTrace`), and only the sandbox door installs one. With none installed `span` runs its
 * function and returns what it returned, `note` does nothing, and no value is copied or kept: the
 * live desk pays one `AsyncLocalStorage` read per step and behaves exactly as before. This module
 * opens no network connection and names no provider; it only keeps spans in memory.
 *
 * The door's threads are the drama customer's (shared/sandbox-identity.ts), so a span's input and
 * output hold synthetic words only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * What a span is a step of. `door` is one call on the sandbox door; `turn` one customer turn through
 * the desk and `clock` one clock pass; the rest are the steps inside them.
 */
export const SPAN_KINDS = [
  'door',
  'turn',
  'clock',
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

/** The most spans a collector keeps; past it the oldest go, so a long-lived door cannot grow without bound. */
export const TRACE_SPANS_MAX = 5_000;

/** The spans of one door, in memory, newest last. */
export class TraceCollector {
  private spans: TraceSpan[] = [];
  private seq = 0;

  nextSeq(): number {
    return ++this.seq;
  }
  add(span: TraceSpan): void {
    this.spans.push(span);
    if (this.spans.length > TRACE_SPANS_MAX) this.spans.splice(0, this.spans.length - TRACE_SPANS_MAX);
  }
  /** Every span that began after `seq`, in the order they began. */
  since(seq = 0): TraceSpan[] {
    return this.spans.filter((s) => s.seq > seq).sort((a, b) => a.seq - b.seq);
  }
  /** The highest `seq` handed out, for a reader's next `since`. */
  get cursor(): number {
    return this.seq;
  }
  clear(): void {
    this.spans = [];
  }
}

interface Frame {
  collector: TraceCollector;
  parentId: string | null;
  label: string | null;
}
const frames = new AsyncLocalStorage<Frame>();

/** The steps a model call is made for: the router's reading, a lane's specialist, the composer. */
const LANE_KINDS: ReadonlySet<SpanKind> = new Set<SpanKind>(['router', 'specialist', 'composer']);

/**
 * The lane the call in hand is being made in: the name of the nearest router, specialist or composer
 * span around it ("router", "quoting", "composer (retry)"), or null outside any. The eval runners'
 * spend meter files each model call under it (server/model-spend-meter.ts), so a run record says
 * which lane spent what. Untraced, which is every production call, this is null.
 */
export function traceLabel(): string | null {
  return frames.getStore()?.label ?? null;
}

/** Whether the call in hand is being traced. */
export function tracing(): boolean {
  return frames.getStore() !== undefined;
}

/**
 * Run `fn` with `collector` taking its spans. Where a collector is already installed the call joins
 * it, so a turn the door drives nests under the door's own span; with no collector given and none
 * installed, `fn` simply runs.
 */
export function withTrace<T>(collector: TraceCollector | null | undefined, fn: () => T): T {
  if (!collector || frames.getStore()) return fn();
  return frames.run({ collector, parentId: null, label: null }, fn);
}

/** A value as a span keeps it: a plain copy, long strings cut. Anything that cannot be copied is named, never thrown. */
export function traceValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(
      JSON.stringify(value, (_k, v) =>
        typeof v === 'string' && v.length > SPAN_TEXT_MAX
          ? `${v.slice(0, SPAN_TEXT_MAX)}... [${v.length - SPAN_TEXT_MAX} more characters]`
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

function finished(
  frame: Frame,
  id: string,
  seq: number,
  kind: SpanKind,
  name: string,
  startedAt: Date,
  fields: SpanFields,
): TraceSpan {
  return {
    id,
    parentId: frame.parentId,
    seq,
    kind,
    name,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    input: traceValue(fields.input),
    output: traceValue(fields.output),
    ...(fields.metadata ? { metadata: traceValue(fields.metadata) as Record<string, unknown> } : {}),
    error: fields.error ?? null,
    flag: fields.flag ?? null,
  };
}

/**
 * One step, as a span around `fn`. Spans begun inside `fn` are its children. A throw is recorded as
 * the span's error and thrown on unchanged. Untraced, this is `fn(NOOP)` and nothing else.
 */
export async function span<T>(
  kind: SpanKind,
  name: string,
  fn: (s: SpanHandle) => Promise<T> | T,
  fields: SpanFields = {},
): Promise<T> {
  const frame = frames.getStore();
  if (!frame) return fn(NOOP);
  const id = `span_${randomUUID()}`;
  const seq = frame.collector.nextSeq();
  const startedAt = new Date();
  const kept: SpanFields = { ...fields };
  try {
    return await frames.run(
      { collector: frame.collector, parentId: id, label: LANE_KINDS.has(kind) ? name : frame.label },
      () => fn({ set: (f) => merge(kept, f) }),
    );
  } catch (err) {
    kept.error =
      kept.error ?? `threw: ${String((err as { message?: unknown } | null | undefined)?.message ?? err)}`;
    throw err;
  } finally {
    // A span that cannot be kept must never be what fails the step it watched.
    try {
      frame.collector.add(finished(frame, id, seq, kind, name, startedAt, kept));
    } catch {
      /* not kept */
    }
  }
}

/** A step that has already happened (a guard run, a held item), recorded as a span with no length. Untraced, nothing. */
export function note(kind: SpanKind, name: string, fields: SpanFields | (() => SpanFields) = {}): void {
  const frame = frames.getStore();
  if (!frame) return;
  try {
    const resolved = typeof fields === 'function' ? fields() : fields;
    frame.collector.add(
      finished(frame, `span_${randomUUID()}`, frame.collector.nextSeq(), kind, name, new Date(), resolved),
    );
  } catch {
    /* not kept */
  }
}

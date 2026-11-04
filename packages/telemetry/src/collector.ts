/**
 * The spans of one run, in memory, for an eval runner and the tests: a span processor that files
 * each finished span with the collector that was in context when it began. Installing one registers
 * a recording tracer provider for the whole process, once; a collector is then chosen per call with
 * `withTrace`, so two runners in one process never read each other's spans.
 *
 * Inside `withTrace` a span keeps its words (`handy.input`, `handy.output`): the runner that reads a
 * failed journey needs the prompt and the reply. That is the only place words are allowed, and no
 * production process ever calls it.
 */
import { context, createContextKey, type Context, type Span as OtelSpan } from '@opentelemetry/api';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import {
  ATTR_ERROR,
  ATTR_FLAG,
  ATTR_INPUT,
  ATTR_KIND,
  ATTR_OUTPUT,
  ATTR_SEQ,
  ATTR_BUSINESS_ID,
  ATTR_CASE_ID,
  ATTR_EVENT_ID,
  META_PREFIX,
  markTracingInstalled,
  SPAN_KINDS,
  withWords,
  type SpanKind,
  type TraceSpan,
} from './spans';

/** The most spans a collector keeps; past it the oldest go, so a long-lived door cannot grow without bound. */
export const TRACE_SPANS_MAX = 5_000;

const COLLECTOR_KEY = createContextKey('handy.collector');
const OWN_ATTRIBUTES = new Set<string>([
  ATTR_KIND,
  ATTR_SEQ,
  ATTR_ERROR,
  ATTR_FLAG,
  ATTR_INPUT,
  ATTR_OUTPUT,
  ATTR_BUSINESS_ID,
  ATTR_EVENT_ID,
]);

const toIso = (time: [number, number]): string =>
  new Date(time[0] * 1_000 + time[1] / 1_000_000).toISOString();

const parseJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const isKind = (value: unknown): value is SpanKind =>
  typeof value === 'string' && (SPAN_KINDS as readonly string[]).includes(value);

/** A finished OpenTelemetry span in the shape the journey readers and the runners keep. */
export function toTraceSpan(span: ReadableSpan, seq: number): TraceSpan {
  const attributes = span.attributes;
  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (OWN_ATTRIBUTES.has(key) || value === undefined) continue;
    metadata[key.startsWith(META_PREFIX) ? key.slice(META_PREFIX.length) : key] = parseJson(value);
  }
  const kind = attributes[ATTR_KIND];
  const out: TraceSpan = {
    traceId: span.spanContext().traceId,
    id: span.spanContext().spanId,
    parentId: span.parentSpanContext?.spanId ?? null,
    seq,
    kind: isKind(kind) ? kind : 'door',
    name: span.name,
    startedAt: toIso(span.startTime),
    endedAt: toIso(span.endTime),
    error: typeof attributes[ATTR_ERROR] === 'string' ? attributes[ATTR_ERROR] : null,
    flag: typeof attributes[ATTR_FLAG] === 'string' ? attributes[ATTR_FLAG] : null,
  };
  for (const [field, key] of [
    ['businessId', ATTR_BUSINESS_ID],
    ['eventId', ATTR_EVENT_ID],
    ['caseId', ATTR_CASE_ID],
  ] as const) {
    if (typeof attributes[key] === 'string') out[field] = attributes[key];
  }
  if (ATTR_INPUT in attributes) out.input = parseJson(attributes[ATTR_INPUT]);
  if (ATTR_OUTPUT in attributes) out.output = parseJson(attributes[ATTR_OUTPUT]);
  if (Object.keys(metadata).length) out.metadata = metadata;
  return out;
}

/** The spans of one run, newest last. */
export class TraceCollector {
  private spans: TraceSpan[] = [];
  private seq = 0;
  private dropped = 0;

  /** A synthetic conversation may retain all spans; long-lived collectors stay bounded by default. */
  constructor(private readonly maxSpans = TRACE_SPANS_MAX) {
    if (!(maxSpans > 0)) throw new RangeError('maxSpans must be positive');
  }

  get coverage(): { droppedSpans: number; complete: boolean } {
    return { droppedSpans: this.dropped, complete: this.dropped === 0 };
  }

  nextSeq(): number {
    return ++this.seq;
  }
  add(span: TraceSpan): void {
    this.seq = Math.max(this.seq, span.seq);
    this.spans.push(span);
    if (this.spans.length > this.maxSpans) {
      const removed = this.spans.splice(0, this.spans.length - this.maxSpans);
      this.dropped += removed.length;
    }
  }
  /** Finished spans that began after `seq`, in start order; earlier in-flight spans are absent. */
  since(seq = 0): TraceSpan[] {
    return this.spans.filter((s) => s.seq > seq).sort((a, b) => a.seq - b.seq);
  }
  /** Highest start sequence; not a completion watermark for live polling. */
  get cursor(): number {
    return this.seq;
  }
  clear(): void {
    this.spans = [];
    this.dropped = 0;
  }
}

/** Files each span with the collector in context when it began; a span begun under no collector is dropped. */
class CollectingProcessor implements SpanProcessor {
  private readonly owners = new WeakMap<object, { collector: TraceCollector; seq: number }>();
  onStart(span: OtelSpan, parent: Context): void {
    const collector = parent.getValue(COLLECTOR_KEY) as TraceCollector | undefined;
    if (!collector) return;
    const seq = collector.nextSeq();
    span.setAttribute(ATTR_SEQ, seq);
    this.owners.set(span, { collector, seq });
  }
  onEnd(span: ReadableSpan): void {
    const owner = this.owners.get(span);
    if (!owner) return;
    try {
      owner.collector.add(toTraceSpan(span, owner.seq));
    } catch {
      /* not kept */
    }
  }
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

let provider: NodeTracerProvider | null = null;

/** Register the collecting provider for this process. A second call changes nothing. */
export function installCollectorProvider(): void {
  if (provider) return;
  provider = new NodeTracerProvider({ spanProcessors: [new CollectingProcessor()] });
  provider.register();
  markTracingInstalled();
}

/**
 * Run `fn` with `collector` taking its spans. Where a collector is already in context the call joins
 * it, so a turn the door drives nests under the door's own span; with no collector given and none
 * in context, `fn` simply runs.
 */
export function withTrace<T>(collector: TraceCollector | null | undefined, fn: () => T): T {
  if (!collector || context.active().getValue(COLLECTOR_KEY)) return fn();
  installCollectorProvider();
  return context.with(context.active().setValue(COLLECTOR_KEY, collector), () => withWords(fn));
}

/**
 * Langfuse as a second destination for the same spans (TECHNICAL-DECISIONS.md, 20 and 21): a span
 * processor beside the OTLP exporter, so there is one tracing path and Langfuse reads what Railway's
 * receiver reads. It is on only when `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and
 * `LANGFUSE_BASE_URL` are all set, the names the nightly eval export reads.
 *
 * Langfuse is a processor (packages/compliance). What it receives is ids, state and counts: the
 * business, the event and the case, the model, the tokens, the latency, whether a step failed. A
 * span's words never reach it: `handy.input` and `handy.output` are dropped here even though no
 * production process keeps them, a credential-bearing quote or invoice path is cut to `:token`, and
 * anything in a string that looks like an email address or a phone number is masked. There is no
 * setting that sends a prompt, a reply or a person's details.
 *
 * Only our own spans go (the `handy-os` tracer); a database query or an HTTP call made inside a turn
 * is Railway's to show. Each span is given the Langfuse attributes its kind maps to, on a copy, so
 * the span the OTLP exporter sends is not changed.
 *
 * Langfuse refusing the spans, as it does once an organisation's allowance runs out, is written as
 * an error line the production error sweep files (`./export-watch.ts`).
 */
import type { Attributes, Context } from '@opentelemetry/api';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { watchExports } from './export-watch';
import {
  ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
} from './gen-ai';
import { redactCredentialPath } from './redact';
import {
  ATTR_BUSINESS_ID,
  ATTR_CASE_ID,
  ATTR_ERROR,
  ATTR_EVENT_ID,
  ATTR_FLAG,
  ATTR_INPUT,
  ATTR_KIND,
  ATTR_OUTPUT,
  TRACER_NAME,
  type SpanKind,
} from './spans';

export interface LangfuseConfig {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
}

/** The configuration from the environment, or null: all three variables, and an https base URL. */
export function langfuseConfig(env: NodeJS.ProcessEnv): LangfuseConfig | null {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  const baseUrl = env.LANGFUSE_BASE_URL?.trim().replace(/\/+$/, '');
  if (!publicKey || !secretKey || !baseUrl || !/^https:\/\//.test(baseUrl)) return null;
  return { publicKey, secretKey, baseUrl };
}

const LANGFUSE_VARIABLES = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL'] as const;

/**
 * Why Langfuse export is off although some of its variables are set, naming variables and never a
 * value; null when it is on, or when none is set and it is off on purpose.
 */
export function langfuseConfigProblem(env: NodeJS.ProcessEnv): string | null {
  const unset = LANGFUSE_VARIABLES.filter((name) => !env[name]?.trim());
  if (unset.length === LANGFUSE_VARIABLES.length) return null;
  if (unset.length) return `Langfuse export is off: ${unset.join(' and ')} not set`;
  if (!langfuseConfig(env)) return 'Langfuse export is off: LANGFUSE_BASE_URL must start with https://';
  return null;
}

/** The line every Langfuse export problem is written under, which the error sweep groups by. */
export const LANGFUSE_EXPORT_ABOUT = 'langfuse export';

/**
 * Write one error line when Langfuse export is off although some of its variables are set, which
 * the production error sweep files; a key left out is otherwise a silent end to the export.
 * Returns whether it wrote one.
 */
export function reportLangfuseConfigProblem(env: NodeJS.ProcessEnv): boolean {
  const problem = langfuseConfigProblem(env);
  if (problem)
    console.error(JSON.stringify({ about: LANGFUSE_EXPORT_ABOUT, message: problem, error: problem }));
  return problem !== null;
}

/** The exporter's compression type, an enum of a package this one does not depend on. */
type OtlpCompression = NonNullable<
  NonNullable<ConstructorParameters<typeof OTLPTraceExporter>[0]>['compression']
>;

/**
 * The OTLP exporter `@langfuse/otel` would make, made here so its answers can be watched: Langfuse's
 * OpenTelemetry endpoint, the project's keys as Basic authentication, and the header that routes
 * spans to Langfuse's current ingestion, as its OpenTelemetry guide gives them.
 */
export function langfuseExporter(config: LangfuseConfig): SpanExporter {
  return new OTLPTraceExporter({
    url: `${config.baseUrl}/api/public/otel/v1/traces`,
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`,
      'x-langfuse-ingestion-version': '4',
    },
    // What `@langfuse/otel` sends by default: gzip, and 5 seconds' wait rather than the exporter's 10.
    compression: 'gzip' as OtlpCompression,
    timeoutMillis: 5_000,
  });
}

/** The Langfuse observation type each kind of step is: a model call a generation, a guard a guardrail. */
export const LANGFUSE_OBSERVATION_TYPES: Record<SpanKind, string> = {
  door: 'span',
  turn: 'agent',
  clock: 'agent',
  workflow: 'chain',
  step: 'span',
  router: 'chain',
  specialist: 'agent',
  tool: 'tool',
  model: 'generation',
  composer: 'chain',
  guards: 'guardrail',
  template: 'span',
  sender: 'tool',
  hold: 'event',
  human: 'event',
};

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Eleven or more digits and spaces, optionally after a +, standing alone: a phone number as people write one.
// Never inside a word or after a dash, so an id's digits are left alone.
const PHONE = /(?<![\w+-])\+?\d[\d ]{9,}\d(?![\w-])/g;

/** A string as it may leave for Langfuse: credential path segments, email addresses and phone numbers cut. */
export function langfuseSafe(value: string): string {
  return redactCredentialPath(value).replace(EMAIL, '[email]').replace(PHONE, '[phone]');
}

const ID_ATTRIBUTES: ReadonlySet<string> = new Set([ATTR_BUSINESS_ID, ATTR_EVENT_ID, ATTR_CASE_ID]);

/**
 * A model call's tokens under the usage keys Langfuse prices. Ours count input as Anthropic does,
 * without the cache reads and writes; read from `gen_ai.usage.input_tokens` alone, Langfuse would
 * take the cache out of it a second time.
 */
function usageDetails(attributes: Attributes): Record<string, number> | null {
  const usage: Record<string, number> = {};
  for (const [key, attribute] of [
    ['input', ATTR_GEN_AI_USAGE_INPUT_TOKENS],
    ['output', ATTR_GEN_AI_USAGE_OUTPUT_TOKENS],
    ['input_cached_tokens', ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS],
    ['input_cache_creation', ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS],
  ] as const) {
    const value = attributes[attribute];
    if (typeof value === 'number') usage[key] = value;
  }
  return Object.keys(usage).length ? usage : null;
}

/** A span's attributes as Langfuse receives them: the words dropped, every string made safe, the Langfuse vocabulary added. */
export function langfuseAttributes(attributes: Attributes): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (key === ATTR_INPUT || key === ATTR_OUTPUT || value === undefined) continue;
    out[key] = typeof value === 'string' && !ID_ATTRIBUTES.has(key) ? langfuseSafe(value) : value;
  }
  const kind = attributes[ATTR_KIND];
  const type = typeof kind === 'string' ? LANGFUSE_OBSERVATION_TYPES[kind as SpanKind] : undefined;
  if (type) out['langfuse.observation.type'] = type;
  const usage = usageDetails(attributes);
  if (usage) out['langfuse.observation.usage_details'] = JSON.stringify(usage);
  if (attributes[ATTR_ERROR]) out['langfuse.observation.level'] = 'ERROR';
  else if (attributes[ATTR_FLAG]) out['langfuse.observation.level'] = 'WARNING';
  // Trace-level fields go on every span: Langfuse filters each observation by them.
  const caseId = attributes[ATTR_CASE_ID];
  if (typeof caseId === 'string') {
    out['langfuse.session.id'] = caseId;
    out['langfuse.trace.metadata.case_id'] = caseId;
  }
  const businessId = attributes[ATTR_BUSINESS_ID];
  if (typeof businessId === 'string') out['langfuse.trace.metadata.business_id'] = businessId;
  const eventId = attributes[ATTR_EVENT_ID];
  if (typeof eventId === 'string') out['langfuse.trace.metadata.event_id'] = eventId;
  return out;
}

/** Only the spans of our own tracer go to Langfuse. */
export function isHandySpan(span: ReadableSpan): boolean {
  return span.instrumentationScope.name === TRACER_NAME;
}

/** A copy of an ended span with Langfuse's attributes and a safe name; the original is left as it is. */
function forLangfuse(span: ReadableSpan): ReadableSpan {
  return Object.create(span, {
    name: { value: langfuseSafe(span.name), enumerable: true },
    attributes: { value: langfuseAttributes(span.attributes), enumerable: true },
  }) as ReadableSpan;
}

/** A Langfuse environment name: lower case letters, digits, `-` and `_`, never starting with "langfuse". */
export function langfuseEnvironment(name: string | undefined): string | undefined {
  const cleaned = name
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');
  return cleaned && !cleaned.startsWith('langfuse') ? cleaned : undefined;
}

export interface LangfuseProcessorOptions {
  config: LangfuseConfig;
  environment?: string;
  release?: string;
  /** An exporter handed in instead of Langfuse's own; the tests use an in-memory one. */
  exporter?: SpanExporter;
}

/** The processor `startTelemetry` adds when Langfuse is configured. */
export function langfuseSpanProcessor(options: LangfuseProcessorOptions): SpanProcessor {
  const environment = langfuseEnvironment(options.environment);
  const exporter = watchExports(options.exporter ?? langfuseExporter(options.config), {
    about: LANGFUSE_EXPORT_ABOUT,
    destination: 'Langfuse',
  });
  const inner = new LangfuseSpanProcessor({
    publicKey: options.config.publicKey,
    secretKey: options.config.secretKey,
    baseUrl: options.config.baseUrl,
    ...(environment ? { environment } : {}),
    ...(options.release ? { release: options.release } : {}),
    shouldExportSpan: ({ otelSpan }) => isHandySpan(otelSpan),
    // Nothing of ours carries media, and nothing should be uploaded beside the spans.
    mediaUploadEnabled: false,
    exporter,
    // An exporter handed in exports each span as it ends, so a test reads it at once.
    exportMode: options.exporter ? 'immediate' : 'batched',
  });
  return {
    onStart: (span: Span, parentContext: Context) => inner.onStart(span, parentContext),
    onEnd: (span: ReadableSpan) => inner.onEnd(isHandySpan(span) ? forLangfuse(span) : span),
    forceFlush: () => inner.forceFlush(),
    shutdown: () => inner.shutdown(),
  };
}

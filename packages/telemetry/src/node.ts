/**
 * The OpenTelemetry Node SDK for the two processes: auto-instrumentation, and OTLP/HTTP exporters for
 * traces (Railway's receiver) and for logs and metrics (Grafana Cloud or Axiom), every destination
 * read from the standard `OTEL_EXPORTER_OTLP_*` variables, so the receiver is configuration and never
 * code (TECHNICAL-DECISIONS.md, 20). With no endpoint configured nothing is started and nothing
 * leaves the process; the tests run that way.
 *
 * Loaded through `./preload.ts` (`node --import dist/telemetry.js dist/worker.js`), so the
 * instrumentation hook is in place before the process's own modules load.
 */
import { diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { SimpleLogRecordProcessor, type LogRecordExporter } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader, type PushMetricExporter } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { SimpleSpanProcessor, type SpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { markTracingInstalled, markTracingUninstalled } from './spans';

export type Signal = 'traces' | 'logs' | 'metrics';

export interface TelemetryEndpoints {
  traces: string | null;
  logs: string | null;
  metrics: string | null;
}

/** The generic endpoint takes the signal's path; a per-signal endpoint is used as given. */
export function telemetryEndpoints(env: NodeJS.ProcessEnv): TelemetryEndpoints {
  const generic = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || null;
  const per = (name: string, path: string): string | null => {
    const own = env[name]?.trim();
    if (own) return own;
    return generic ? `${generic.replace(/\/$/, '')}/v1/${path}` : null;
  };
  return {
    traces: per('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'traces'),
    logs: per('OTEL_EXPORTER_OTLP_LOGS_ENDPOINT', 'logs'),
    metrics: per('OTEL_EXPORTER_OTLP_METRICS_ENDPOINT', 'metrics'),
  };
}

/** `k=v,k2=v2`, as the OTLP exporters read it. */
export function telemetryHeaders(env: NodeJS.ProcessEnv, signal: Signal): Record<string, string> {
  const raw =
    env[`OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_HEADERS`] ?? env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export interface TelemetryOptions {
  serviceName: string;
  serviceVersion?: string;
  environment?: string;
  env?: NodeJS.ProcessEnv;
  /** Exporters handed in instead of the OTLP ones; the tests use in-memory ones. */
  exporters?: { traces?: SpanExporter; logs?: LogRecordExporter; metrics?: PushMetricExporter };
  /** Auto-instrument the process and detect its resource (host, process, container). On by default; off in tests. */
  instrument?: boolean;
  metricsIntervalMs?: number;
}

export interface Telemetry {
  endpoints: TelemetryEndpoints;
  shutdown(): Promise<void>;
}

function redactCredentialPath(value: string): string {
  return value.replace(
    /((?:\/public\/v1\/quotes|\/q)\/)[^/?#\s]+|((?:\/public\/v1\/invoices)\/)[^/?#\s]+?(?=\.pdf(?:[/?#\s]|$))/g,
    (_match, quote: string | undefined, invoice: string | undefined) => `${quote ?? invoice}:token`,
  );
}

function credentialSafeExporter(exporter: SpanExporter): SpanExporter {
  return {
    export: (spans, done) =>
      exporter.export(
        spans.map((span) => {
          const attributes = { ...span.attributes };
          for (const key of ['url.path', 'url.full', 'http.target', 'http.url']) {
            const value = attributes[key];
            if (typeof value === 'string') attributes[key] = redactCredentialPath(value);
          }
          return Object.create(span, {
            name: { value: redactCredentialPath(span.name), enumerable: true },
            attributes: { value: attributes, enumerable: true },
          }) as ReadableSpan;
        }),
        done,
      ),
    shutdown: () => exporter.shutdown(),
    ...(exporter.forceFlush ? { forceFlush: () => exporter.forceFlush!() } : {}),
  };
}

let started: Telemetry | null = null;

/**
 * Start the SDK, or do nothing when no destination is configured and none handed in. Returns what
 * was started; `null` means nothing was.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry | null {
  if (started) return started;
  const env = options.env ?? process.env;
  const endpoints = telemetryEndpoints(env);
  const traces =
    options.exporters?.traces ??
    (endpoints.traces
      ? new OTLPTraceExporter({ url: endpoints.traces, headers: telemetryHeaders(env, 'traces') })
      : null);
  const logs =
    options.exporters?.logs ??
    (endpoints.logs
      ? new OTLPLogExporter({ url: endpoints.logs, headers: telemetryHeaders(env, 'logs') })
      : null);
  const metrics =
    options.exporters?.metrics ??
    (endpoints.metrics
      ? new OTLPMetricExporter({ url: endpoints.metrics, headers: telemetryHeaders(env, 'metrics') })
      : null);
  if (!traces && !logs && !metrics) return null;
  if (env.OTEL_LOG_LEVEL) diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.WARN);
  const sdk = new NodeSDK({
    autoDetectResources: options.instrument !== false,
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: options.serviceName,
      ...(options.serviceVersion ? { [ATTR_SERVICE_VERSION]: options.serviceVersion } : {}),
      ...(options.environment ? { 'deployment.environment.name': options.environment } : {}),
    }),
    // An exporter handed in exports each span as it ends, so a test reads it at once; the OTLP one is batched.
    ...(options.exporters?.traces
      ? { spanProcessors: [new SimpleSpanProcessor(credentialSafeExporter(options.exporters.traces))] }
      : traces
        ? { traceExporter: credentialSafeExporter(traces) }
        : {}),
    ...(logs ? { logRecordProcessors: [new SimpleLogRecordProcessor({ exporter: logs })] } : {}),
    ...(metrics
      ? {
          metricReaders: [
            new PeriodicExportingMetricReader({
              exporter: metrics,
              exportIntervalMillis: options.metricsIntervalMs ?? 60_000,
            }),
          ],
        }
      : {}),
    instrumentations:
      options.instrument === false
        ? []
        : [
            getNodeAutoInstrumentations({
              '@opentelemetry/instrumentation-fs': { enabled: false },
              '@opentelemetry/instrumentation-dns': { enabled: false },
              '@opentelemetry/instrumentation-net': { enabled: false },
            }),
          ],
  });
  sdk.start();
  markTracingInstalled();
  started = {
    endpoints,
    shutdown: async () => {
      started = null;
      markTracingUninstalled();
      await sdk.shutdown();
    },
  };
  return started;
}

/** Flush and stop whatever `startTelemetry` started; nothing when nothing was. */
export async function shutdownTelemetry(): Promise<void> {
  await started?.shutdown();
}

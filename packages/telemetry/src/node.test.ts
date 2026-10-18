/**
 * The Node SDK: nothing starts without a destination; with one, a span of a turn leaves with the
 * service, the business, the event and the GenAI counts, and never with the words.
 */
import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { modelCallAttributes, ATTR_GEN_AI_USAGE_INPUT_TOKENS, ATTR_GEN_AI_REQUEST_MODEL } from './gen-ai';
import { shutdownTelemetry, startTelemetry, telemetryEndpoints, telemetryHeaders } from './node';
import {
  ATTR_BUSINESS_ID,
  ATTR_EVENT_ID,
  ATTR_INPUT,
  ATTR_KIND,
  span,
  note,
  tracing,
  withTraceAttributes,
} from './spans';

beforeAll(() => {
  // Another file in this process may have registered a provider of its own.
  trace.disable();
  context.disable();
});
afterEach(() => shutdownTelemetry());

describe('the destinations', () => {
  it('come from the standard variables: a per-signal endpoint as given, the generic one with the signal path', () => {
    expect(telemetryEndpoints({})).toEqual({ traces: null, logs: null, metrics: null });
    expect(
      telemetryEndpoints({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel.railway.internal:4318/',
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'https://logs.example.invalid/otlp/v1/logs',
      }),
    ).toEqual({
      traces: 'http://otel.railway.internal:4318/v1/traces',
      logs: 'https://logs.example.invalid/otlp/v1/logs',
      metrics: 'http://otel.railway.internal:4318/v1/metrics',
    });
    expect(
      telemetryHeaders(
        {
          OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic abc=,x-scope=1',
          OTEL_EXPORTER_OTLP_LOGS_HEADERS: 'k=v',
        },
        'logs',
      ),
    ).toEqual({ k: 'v' });
    expect(
      telemetryHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic abc=,x-scope=1' }, 'traces'),
    ).toEqual({
      Authorization: 'Basic abc=',
      'x-scope': '1',
    });
  });
});

describe('the SDK', () => {
  it('starts nothing when no destination is configured', () => {
    expect(startTelemetry({ serviceName: 'handy-test', env: {}, instrument: false })).toBeNull();
    expect(tracing()).toBe(false);
  });

  it('exports a turn span with the service, the business, the event and the GenAI counts, and without the words', async () => {
    const exporter = new InMemorySpanExporter();
    const started = startTelemetry({
      serviceName: 'handy-worker',
      serviceVersion: 'abc123',
      env: {},
      exporters: { traces: exporter },
      instrument: false,
    });
    expect(started).not.toBeNull();
    expect(tracing()).toBe(true);
    await withTraceAttributes({ businessId: 'b-1', eventId: 'e-1' }, () =>
      span(
        'turn',
        'turn: message on whatsapp',
        (turn) =>
          span(
            'model',
            'chat claude-sonnet-5-5',
            (s) => {
              s.set({
                output: { reply: 'a customer-facing reply' },
                error: 'private address in guard failure',
                flag: 'private address in specialist flag',
                metadata: modelCallAttributes({
                  operation: 'chat',
                  provider: 'anthropic',
                  requestModel: 'claude-sonnet-5-5',
                  inputTokens: 1200,
                  outputTokens: 80,
                  cacheReadTokens: 1000,
                  costPence: 0.3,
                  role: 'composer',
                }),
              });
              turn.set({ output: { decision: 'sent' } });
            },
            { input: { system: 'the prompt', user: 'the words a person wrote' } },
          ),
        { metadata: { caseId: 'case-1' } },
      ),
    );
    note('hold', 'held', { flag: 'private address in held reason' });
    const spans = exporter.getFinishedSpans();
    expect(spans.map((s) => s.name)).toEqual(['chat claude-sonnet-5-5', 'turn: message on whatsapp', 'held']);
    const [model, turn] = spans;
    expect(model!.resource.attributes[ATTR_SERVICE_NAME]).toBe('handy-worker');
    expect(model!.parentSpanContext?.spanId).toBe(turn!.spanContext().spanId);
    expect(model!.attributes).toMatchObject({
      [ATTR_KIND]: 'model',
      [ATTR_BUSINESS_ID]: 'b-1',
      [ATTR_EVENT_ID]: 'e-1',
      [ATTR_GEN_AI_REQUEST_MODEL]: 'claude-sonnet-5-5',
      [ATTR_GEN_AI_USAGE_INPUT_TOKENS]: 1200,
      'gen_ai.usage.cache_read_input_tokens': 1000,
      'handy.cost_pence': 0.3,
      'handy.role': 'composer',
    });
    expect(turn!.attributes).toMatchObject({ [ATTR_KIND]: 'turn', 'handy.meta.caseId': 'case-1' });
    for (const s of spans) {
      expect(s.attributes[ATTR_INPUT]).toBeUndefined();
      expect(s.attributes['handy.output']).toBeUndefined();
      expect(JSON.stringify(s.attributes)).not.toContain('a person wrote');
      expect(JSON.stringify({ attributes: s.attributes, status: s.status })).not.toContain('private address');
    }
    await started!.shutdown();
    expect(tracing()).toBe(false);
  });
});

/**
 * Langfuse beside the OTLP exporter: on only with all three variables, given only our own spans,
 * each with its observation type, the case as its session and the business as filterable metadata,
 * and never a span's words or a person's contact details. The span the OTLP exporter sends is the
 * same span, unchanged.
 */
import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { modelCallAttributes } from './gen-ai';
import { langfuseAttributes, langfuseConfig, langfuseEnvironment, langfuseSafe } from './langfuse';
import { shutdownTelemetry, startTelemetry } from './node';
import { ATTR_CASE_ID, note, span, tracing, withTraceAttributes } from './spans';

const KEYS = {
  LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
  LANGFUSE_SECRET_KEY: 'sk-lf-test',
  LANGFUSE_BASE_URL: 'https://langfuse.example.invalid/',
};

beforeAll(() => {
  trace.disable();
  context.disable();
});
afterEach(() => shutdownTelemetry());

/** An in-memory exporter that keeps what it was given through shutdown, so a test reads it after the flush. */
class KeepingExporter extends InMemorySpanExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

describe('the configuration', () => {
  it('needs all three variables and an https base URL', () => {
    expect(langfuseConfig(KEYS)).toEqual({
      publicKey: 'pk-lf-test',
      secretKey: 'sk-lf-test',
      baseUrl: 'https://langfuse.example.invalid',
    });
    expect(langfuseConfig({})).toBeNull();
    expect(langfuseConfig({ ...KEYS, LANGFUSE_BASE_URL: '' })).toBeNull();
    expect(langfuseConfig({ ...KEYS, LANGFUSE_SECRET_KEY: ' ' })).toBeNull();
    expect(langfuseConfig({ ...KEYS, LANGFUSE_BASE_URL: 'http://langfuse.example.invalid' })).toBeNull();
  });

  it('starts nothing without them', () => {
    expect(
      startTelemetry({
        serviceName: 'handy-test',
        env: { LANGFUSE_PUBLIC_KEY: 'pk-lf-test' },
        exporters: { langfuse: new InMemorySpanExporter() },
        instrument: false,
      }),
    ).toBeNull();
    expect(tracing()).toBe(false);
  });

  it('names the environment as Langfuse allows', () => {
    expect(langfuseEnvironment(' Staging ')).toBe('staging');
    expect(langfuseEnvironment('pr 12')).toBe('pr-12');
    expect(langfuseEnvironment('langfuse-x')).toBeUndefined();
    expect(langfuseEnvironment(undefined)).toBeUndefined();
  });
});

describe('what Langfuse is sent', () => {
  it('masks email addresses, phone numbers and credential paths, and leaves ids alone', () => {
    expect(langfuseSafe('ring +447700900123 or 07700 900123, mail amy@example.invalid')).toBe(
      'ring [phone] or [phone], mail [email]',
    );
    expect(langfuseSafe('GET /q/abc123def')).toBe('GET /q/:token');
    const id = '12345678-1234-5678-9012-345678901234';
    expect(langfuseSafe(id)).toBe(id);
    expect(langfuseAttributes({ 'handy.kind': 'turn', 'handy.case_id': id, 'handy.input': 'words' })).toEqual(
      {
        'handy.kind': 'turn',
        'handy.case_id': id,
        'langfuse.observation.type': 'agent',
        'langfuse.session.id': id,
        'langfuse.trace.metadata.case_id': id,
      },
    );
  });

  it('is our own spans, typed, with the case, the business and the GenAI counts, and without the words', async () => {
    const otlp = new KeepingExporter();
    const langfuse = new KeepingExporter();
    const started = startTelemetry({
      serviceName: 'handy-worker',
      serviceVersion: 'abc123',
      environment: 'staging',
      env: KEYS,
      exporters: { traces: otlp, langfuse },
      instrument: false,
    });
    expect(started?.langfuse).toBe(true);
    await withTraceAttributes({ businessId: 'b-1', eventId: 'e-1' }, () =>
      span(
        'turn',
        'turn: message on whatsapp',
        () =>
          span(
            'model',
            'chat claude-sonnet-5-5',
            (s) =>
              s.set({
                output: { reply: 'see you at 14 Acacia Avenue' },
                error: 'failed for amy@example.invalid',
                metadata: modelCallAttributes({
                  operation: 'chat',
                  provider: 'anthropic',
                  requestModel: 'claude-sonnet-5-5',
                  inputTokens: 1200,
                  outputTokens: 80,
                  cacheReadTokens: 1000,
                }),
              }),
            { input: { user: 'the words a person wrote, +447700900123' } },
          ),
        { metadata: { caseId: 'case-1' } },
      ),
    );
    note('guards', 'guards pass');
    // A span of another tracer, as an auto-instrumented database query would be.
    trace.getTracer('@opentelemetry/instrumentation-pg').startSpan('pg.query SELECT').end();
    await started!.shutdown();

    expect(otlp.getFinishedSpans().map((s) => s.name)).toEqual([
      'chat claude-sonnet-5-5',
      'turn: message on whatsapp',
      'guards pass',
      'pg.query SELECT',
    ]);
    const sent = langfuse.getFinishedSpans();
    expect(sent.map((s) => s.name)).toEqual([
      'chat claude-sonnet-5-5',
      'turn: message on whatsapp',
      'guards pass',
    ]);
    const [model, turn, guards] = sent;
    expect(model!.parentSpanContext?.spanId).toBe(turn!.spanContext().spanId);
    expect(model!.attributes).toMatchObject({
      'langfuse.observation.type': 'generation',
      'langfuse.observation.level': 'ERROR',
      'langfuse.session.id': 'case-1',
      'langfuse.trace.metadata.business_id': 'b-1',
      'langfuse.trace.metadata.event_id': 'e-1',
      'langfuse.environment': 'staging',
      'langfuse.release': 'abc123',
      'gen_ai.request.model': 'claude-sonnet-5-5',
      'gen_ai.usage.input_tokens': 1200,
      'gen_ai.usage.output_tokens': 80,
      'gen_ai.usage.cache_read_input_tokens': 1000,
      'langfuse.observation.usage_details': JSON.stringify({
        input: 1200,
        output: 80,
        input_cached_tokens: 1000,
      }),
      [ATTR_CASE_ID]: 'case-1',
    });
    expect(turn!.attributes).toMatchObject({
      'langfuse.observation.type': 'agent',
      'langfuse.session.id': 'case-1',
    });
    expect(guards!.attributes).toMatchObject({ 'langfuse.observation.type': 'guardrail' });
    for (const s of sent) {
      const out = JSON.stringify({ name: s.name, attributes: s.attributes, status: s.status });
      for (const words of ['a person wrote', 'Acacia', 'amy@', '7700900123', 'pk-lf-test', 'sk-lf-test'])
        expect(out).not.toContain(words);
    }
    // The OTLP exporter's copy is not given Langfuse's mapping.
    expect(otlp.getFinishedSpans()[0]!.attributes['langfuse.observation.type']).toBeUndefined();
  });
});

/** The Langfuse export (decision 21): configurable, refuses without keys, writes ids and verdicts only. */
import { describe, expect, it } from 'vitest';
import { langfuseEvalRuns } from './eval-history';
import { loadFixtures } from './fixtures';
import { labelTrial } from './label-trial';
import {
  eventsFor,
  evalOtlp,
  exportToLangfuse,
  langfuseConfig,
  runNameFor,
  type Fetch,
} from './langfuse-export';
import { runSuite } from './suite';

describe('langfuseConfig', () => {
  it('refuses plainly when a key is missing, and never invents one', () => {
    expect(langfuseConfig({})).toEqual({
      refusal:
        'no Langfuse export: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY not set; the nightly run keeps its report locally',
    });
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk' })).toMatchObject({
      refusal: expect.stringMatching(/LANGFUSE_SECRET_KEY not set/),
    });
  });

  it('reads the keys and the base URL, EU cloud by default, https only', () => {
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' })).toEqual({
      config: { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
    });
    expect(
      langfuseConfig({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'https://eu.example.invalid/',
      }),
    ).toEqual({
      config: { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://eu.example.invalid' },
    });
    expect(
      langfuseConfig({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'http://plain',
      }),
    ).toMatchObject({ refusal: expect.stringMatching(/https/) });
  });
});

describe('exportToLangfuse', () => {
  const router = loadFixtures('router').fixtures.slice(0, 2);

  it.each([0.312, 0, 2])('preserves a cost of %s pence in the OTLP HTTP payload', async (spentPence) => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: (f, c) => ({ ...labelTrial('router', f, c.trial), spentPence }),
      k: 1,
      mode: 'live',
    });
    const payloads: Array<ReturnType<typeof evalOtlp>> = [];
    await exportToLangfuse(
      report,
      { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.example.invalid' },
      async (url, init) => {
        if (url.endsWith('/otel/v1/traces')) payloads.push(JSON.parse(init.body!));
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'server-id' }) };
      },
    );
    expect(payloads).toHaveLength(1);
    const spans = payloads[0]!.resourceSpans[0]!.scopeSpans[0]!.spans;
    expect(spans).toHaveLength(1);
    const attrs = Object.fromEntries(spans[0]!.attributes.map((a) => [a.key, a.value]));
    expect(attrs['langfuse.observation.metadata.spentPence']).toEqual(
      Number.isInteger(spentPence) ? { intValue: String(spentPence) } : { doubleValue: spentPence },
    );
    for (const key of ['trial', 'k', 'expectedCases'])
      expect(attrs[`langfuse.observation.metadata.${key}`]).toEqual({ intValue: '1' });
  });

  it('writes a dataset, an item per fixture, a trace and scores per trial, and the run items', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router,
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 2,
      mode: 'live',
    });
    const calls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    const fetchImpl: Fetch = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization!, body: JSON.parse(init.body!) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'server-id' }) };
    };
    const out = await exportToLangfuse(
      report,
      { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
      fetchImpl,
    );
    expect(out).toEqual({
      datasetName: 'handy-os-router',
      runName: runNameFor(report),
      items: 2,
      traces: 4,
      scores: 4 * 3,
    });
    expect(calls[0]!.url).toBe('https://cloud.langfuse.com/api/public/v2/datasets');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('pk:sk').toString('base64')}`);
    const paths = calls.map((c) => c.url.replace('https://cloud.langfuse.com', ''));
    expect(paths.filter((p) => p === '/api/public/dataset-items')).toHaveLength(2);
    expect(paths.filter((p) => p === '/api/public/ingestion')).toHaveLength(2);
    expect(paths.filter((p) => p === '/api/public/otel/v1/traces')).toHaveLength(2);
    expect(paths).not.toContain('/api/public/dataset-run-items');
    for (const call of calls.filter((c) => c.url.endsWith('/ingestion')))
      expect((call.body.batch as Array<{ type: string }>).every((e) => e.type === 'score-create')).toBe(true);
    const text = JSON.stringify(calls.map((c) => c.body));
    expect(text).not.toContain(router[0]!.message.text);
  });

  it('carries ids, tags and grader reasons on the events, never the fixture', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 1,
      mode: 'label',
    });
    const events = eventsFor(report, 'run-1', report.cases[0]!);
    expect(events.map((e) => e.type)).toEqual(['score-create', 'score-create', 'score-create']);
    const spans = evalOtlp(report, 'run-1', report.cases[0]!, 'dataset-id', 'item-id').resourceSpans[0]!
      .scopeSpans[0]!.spans;
    const span = spans[0]!;
    expect(span.traceId).toMatch(/^[a-f0-9]{32}$/);
    expect(span.spanId).toMatch(/^[a-f0-9]{16}$/);
    expect(events[0]!.body).toMatchObject({ traceId: span.traceId, observationId: span.spanId });
    const attrs = Object.fromEntries(span.attributes.map((a) => [a.key, a.value]));
    expect(attrs['langfuse.trace.tags']).toMatchObject({
      arrayValue: { values: expect.arrayContaining([{ stringValue: 'invented' }]) },
    });
    expect(attrs['langfuse.observation.metadata.expectedCases']).toEqual({ intValue: '1' });
    expect(attrs['langfuse.experiment.dataset.id']).toEqual({ stringValue: 'dataset-id' });
    expect(attrs['langfuse.experiment.item.id']).toEqual({ stringValue: 'item-id' });
    expect(attrs['langfuse.experiment.item.root_observation_id']).toEqual({ stringValue: span.spanId });
    expect(events[1]!.body.name).toBe('schemaValid');
  });

  it('fails on a refused call without keeping the body', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: (f, c) => labelTrial('router', f, c.trial),
      k: 1,
      mode: 'live',
    });
    const fetchImpl: Fetch = async () => ({ ok: false, status: 401, text: async () => 'secret stuff' });
    await expect(
      exportToLangfuse(
        report,
        { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' },
        fetchImpl,
      ),
    ).rejects.toThrow('Langfuse /api/public/v2/datasets answered 401; the body is not kept');
  });
});

it('reads exported OTLP trials back through v2 observations without retired calls', async () => {
  const report = await runSuite({
    suite: 'router',
    fixtures: loadFixtures('router').fixtures.slice(0, 2),
    agent: (f, c) => labelTrial('router', f, c.trial),
    k: 2,
    mode: 'label',
  });
  type Span = ReturnType<typeof evalOtlp>['resourceSpans'][number]['scopeSpans'][number]['spans'][number];
  const spans: Span[] = [];
  const scores: Array<{ traceId: string; observationId: string }> = [];
  const config = { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.example.invalid' };
  const calls: string[] = [];
  const transport: Fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(`${init.method} ${pathname}`);
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from('pk:sk').toString('base64')}`);
    let body: unknown = {};
    if (init.method === 'POST') {
      const sent = JSON.parse(init.body!);
      switch (pathname) {
        case '/api/public/v2/datasets':
          body = { id: 'dataset-from-server' };
          break;
        case '/api/public/dataset-items':
          body = { id: sent.id };
          break;
        case '/api/public/otel/v1/traces':
          expect(init.headers['x-langfuse-ingestion-version']).toBe('4');
          spans.push(...sent.resourceSpans[0].scopeSpans[0].spans);
          break;
        case '/api/public/ingestion':
          for (const event of sent.batch) {
            expect(event.type).toBe('score-create');
            scores.push(event.body);
          }
          break;
        default:
          throw new Error(`Unexpected endpoint ${pathname}`);
      }
    } else {
      expect(pathname).toBe('/api/public/v2/observations');
      expect(searchParams.get('fields')!.split(',')).toEqual(
        expect.arrayContaining(['io', 'metadata', 'trace_context']),
      );
      const offset = Number(searchParams.get('cursor') ?? 0);
      // Include an empty page with a continuation cursor; it must still be followed.
      body =
        offset === 0
          ? { data: [], meta: { cursor: '1' } }
          : {
              data: spans.map((span) => {
                const attributes = Object.fromEntries(span.attributes.map((a) => [a.key, a.value]));
                const value = (key: string) => (attributes[key] as { stringValue: string }).stringValue;
                expect(value('langfuse.experiment.dataset.id')).toBe('dataset-from-server');
                expect(value('langfuse.experiment.item.root_observation_id')).toBe(span.spanId);
                return {
                  id: span.spanId,
                  traceId: span.traceId,
                  parentObservationId: null,
                  startTime: new Date(Number(BigInt(span.startTimeUnixNano) / 1_000_000n)).toISOString(),
                  tags: (
                    attributes['langfuse.trace.tags'] as {
                      arrayValue: { values: Array<{ stringValue: string }> };
                    }
                  ).arrayValue.values.map((v) => v.stringValue),
                  metadata: Object.fromEntries(
                    span.attributes
                      .filter((a) => a.key.startsWith('langfuse.observation.metadata.'))
                      .map((a) => [
                        a.key.slice('langfuse.observation.metadata.'.length),
                        (a.value as { stringValue?: string; intValue?: string }).stringValue ??
                          (a.value as { intValue?: string }).intValue,
                      ]),
                  ),
                  output: value('langfuse.observation.output'),
                };
              }),
              meta: {},
            };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const result = await exportToLangfuse(report, config, transport);
  expect(spans).toHaveLength(result.traces);
  expect(scores).toHaveLength(result.scores);
  for (const score of scores)
    expect(spans.some((span) => span.traceId === score.traceId && span.spanId === score.observationId)).toBe(
      true,
    );
  const [history] = await langfuseEvalRuns(config, transport).history(['router']);
  expect(history!.latestLabelRun).toMatchObject({
    runName: result.runName,
    k: 2,
    complete: true,
    synthetic: { cases: 2, passed: report.cases.filter((c) => c.trials.every((t) => t.pass)).length },
  });
  expect(calls.filter((call) => call.startsWith('GET'))).toEqual([
    'GET /api/public/v2/observations',
    'GET /api/public/v2/observations',
  ]);
});

it('keeps failed and successful same-day executions separate through HTTP export and history', async () => {
  type Span = ReturnType<typeof evalOtlp>['resourceSpans'][number]['scopeSpans'][number]['spans'][number];
  const spans: Span[] = [];
  const scores: Array<ReturnType<typeof eventsFor>[number]> = [];
  const config = { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.example.invalid' };
  const attrsOf = (span: Span) => Object.fromEntries(span.attributes.map((a) => [a.key, a.value]));
  const transport: Fetch = async (url, init) => {
    const path = new URL(url).pathname;
    let body: unknown = { id: 'server-id' };
    if (init.method === 'POST') {
      const sent = JSON.parse(init.body!);
      if (path === '/api/public/otel/v1/traces') spans.push(...sent.resourceSpans[0].scopeSpans[0].spans);
      else if (path === '/api/public/ingestion') scores.push(...sent.batch);
      else expect(['/api/public/v2/datasets', '/api/public/dataset-items']).toContain(path);
    } else {
      expect(path).toBe('/api/public/v2/observations');
      body = {
        data: spans.map((span) => {
          const attrs = attrsOf(span);
          return {
            traceId: span.traceId,
            startTime: new Date(Number(BigInt(span.startTimeUnixNano) / 1_000_000n)).toISOString(),
            tags: attrs['langfuse.trace.tags']!.arrayValue!.values.map((v) => v.stringValue),
            metadata: Object.fromEntries(
              span.attributes
                .filter((a) => a.key.startsWith('langfuse.observation.metadata.'))
                .map((a) => [
                  a.key.slice('langfuse.observation.metadata.'.length),
                  a.value.stringValue ?? a.value.intValue ?? a.value.doubleValue,
                ]),
            ),
            output: attrs['langfuse.observation.output']!.stringValue,
          };
        }),
        meta: {},
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const report = await runSuite({
    suite: 'router',
    fixtures: loadFixtures('router').fixtures.slice(0, 1),
    agent: (f, c) => ({ ...labelTrial('router', f, c.trial), mode: 'live' }),
    k: 1,
    mode: 'live',
    now: () => new Date('2026-11-08T02:00:00.000Z'),
  });
  const failed = {
    ...report,
    cases: report.cases.map((c) => ({
      ...c,
      pass: false,
      trials: c.trials.map((t) => ({ ...t, pass: false })),
    })),
  };
  const first = await exportToLangfuse(failed, config, transport);
  const second = await exportToLangfuse({ ...report, ranAt: '2026-11-08T09:00:00.000Z' }, config, transport);
  expect(first.runName).not.toBe(second.runName);
  expect(spans).toHaveLength(2);
  for (const field of ['traceId', 'spanId'] as const)
    expect(new Set(spans.map((s) => s[field])).size).toBe(2);
  for (const key of ['langfuse.experiment.id', 'langfuse.experiment.name'])
    expect(new Set(spans.map((s) => attrsOf(s)[key]!.stringValue)).size).toBe(2);
  expect(new Set(scores.map((s) => s.id)).size).toBe(scores.length);
  expect(new Set(scores.map((s) => s.body.id)).size).toBe(scores.length);
  for (const score of scores)
    expect(spans.some((s) => s.traceId === score.body.traceId && s.spanId === score.body.observationId)).toBe(
      true,
    );
  const [history] = await langfuseEvalRuns(config, transport).history(['router']);
  expect(history!.trend.map((r) => [r.runName, r.complete, r.synthetic.passed])).toEqual([
    [first.runName, true, 0],
    [second.runName, true, 1],
  ]);
  expect(history!.lastRun).toEqual(history!.trend[1]);
});

it.each([
  ['/api/public/ingestion', { errors: [{ message: 'private detail' }] }, 'refused 1 events'],
  [
    '/api/public/otel/v1/traces',
    { partialSuccess: { rejectedSpans: '1', errorMessage: 'private detail' } },
    'refused 1 spans',
  ],
])('fails on partial rejection from %s without retaining its detail', async (endpoint, response, message) => {
  const report = await runSuite({
    suite: 'router',
    fixtures: loadFixtures('router').fixtures.slice(0, 1),
    agent: (f, c) => labelTrial('router', f, c.trial),
    k: 1,
    mode: 'live',
  });
  await expect(
    exportToLangfuse(
      report,
      { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.example.invalid' },
      async (url) => ({
        ok: true,
        status: url.endsWith('/ingestion') ? 207 : 200,
        text: async () => JSON.stringify(url.endsWith(endpoint) ? response : { id: 'server-id' }),
      }),
    ),
  ).rejects.toThrow(`Langfuse ${endpoint} ${message}; the body is not kept`);
});

/**
 * The eval view's history (WP9): the last nightly run per suite, its pass rate and the ten-run
 * trend, read from the export's format. Langfuse is played by a recorded fetch over invented trace
 * pages (recorded-langfuse/traces.json).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  evalRunsFromEnv,
  langfuseEvalRuns,
  summariseRuns,
  trialOf,
  type ExportedTrace,
} from './eval-history';
import type { Fetch } from './langfuse-export';

const recorded = JSON.parse(
  fs.readFileSync(new URL('../recorded-langfuse/traces.json', import.meta.url), 'utf8'),
) as { responses: Record<string, Array<{ data: unknown[]; meta: { cursor: string | null } }>> };

const config = {
  publicKey: 'test-public-key',
  secretKey: 'test-secret-key',
  baseUrl: 'https://langfuse.example.invalid',
};

/** Langfuse, as the recording answers it: a page of a suite's traces, by the request's tags and page. */
function recordedFetch(calls: Array<{ url: string; method: string; auth: string | undefined }>): Fetch {
  return async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization });
    const query = new URL(url).searchParams;
    expect(new URL(url).pathname).toBe('/api/public/v2/observations');
    const filter = JSON.parse(query.get('filter')!);
    const pages = recorded.responses[filter[0].value[0]];
    const page = pages?.[Number(query.get('cursor') ?? 0)];
    const body = page ?? {
      data: [],
      meta: {},
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
}

describe('the eval history', () => {
  it('reads the last nightly run per suite and the trend over ten runs from Langfuse, GET only', async () => {
    const calls: Array<{ url: string; method: string; auth: string | undefined }> = [];
    const source = langfuseEvalRuns(config, recordedFetch(calls), {
      now: () => new Date('2026-10-15T00:00:00Z'),
    });
    const [router, gate, quote] = await source.history(['router', 'gate', 'quote']);

    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    const query = new URL(calls[0]!.url).searchParams;
    expect(query.get('fields')).toBe('core,basic,io,metadata,trace_context');
    expect(query.get('fromStartTime')).toBe('2026-09-15T00:00:00.000Z');
    expect(query.get('toStartTime')).toBe('2026-10-15T00:00:00.000Z');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('test-public-key:test-secret-key').toString('base64')}`);
    expect(calls.slice(0, 2).map((c) => new URL(c.url).searchParams.get('cursor'))).toEqual([null, '1']);

    expect(router!.trend).toHaveLength(10);
    expect(router!.trend.map((r) => r.ranAt)).toEqual([...router!.trend.map((r) => r.ranAt)].sort());
    expect(router!.lastRun).toEqual({
      runName: 'router-2026-10-14-live-k3',
      ranAt: '2026-10-14T02:00:00.000Z',
      mode: 'live',
      k: 3,
      complete: true,
      // pass^3: the production case failed one trial of three that night.
      reported: { cases: 1, passed: 0, passRate: 0 },
      // The invented cases are counted apart, and never in the reported rate.
      synthetic: { cases: 2, passed: 2, passRate: 1 },
    });
    expect(router!.trend.map((r) => r.reported.passRate)).toEqual([1, 1, 0, 1, 1, 1, 1, 1, 1, 0]);
    expect(router!.trend.map((r) => r.synthetic.passed)).toEqual([2, 2, 2, 1, 2, 2, 2, 1, 2, 2]);
    expect(gate!.trend.map((r) => r.reported.passRate)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
    // A suite with no runs yet says so.
    expect(quote).toEqual({ suite: 'quote', lastRun: null, latestLabelRun: null, trend: [] });
  });

  it('keeps only the last ten runs in the trend', () => {
    const traces = Array.from({ length: 12 }, (_, night) => ({
      id: `gate-2026-09-${String(night + 10).padStart(2, '0')}-live-k1-gate-a-1`,
      timestamp: `2026-09-${String(night + 10).padStart(2, '0')}T02:00:00.000Z`,
      tags: ['gate', 'production', 'regression', 'general_fixing', 'live'],
      metadata: { fixtureId: 'gate-a', trial: 1, k: 1, expectedCases: 1 },
      output: { pass: night % 2 === 0 },
    }));
    const [gate] = summariseRuns(
      traces.map((trace) => trialOf(trace)!),
      ['gate'],
    );
    expect(gate!.trend).toHaveLength(10);
    expect(gate!.trend[0]!.runName).toBe('gate-2026-09-12-live-k1');
    expect(gate!.lastRun!.runName).toBe('gate-2026-09-21-live-k1');
  });

  it.each([
    { trials: [1], expectedCases: 1 },
    { trials: [1, 1, 1], expectedCases: 1 },
    { trials: [0, 1, 2], expectedCases: 1 },
    { trials: [1, 2, 4], expectedCases: 1 },
    { trials: [1, 2, 3], expectedCases: 2 },
    { trials: [1, 2, 3], expectedCases: undefined },
  ])('marks partial and invalid exports incomplete: %j', ({ trials, expectedCases }) => {
    const records = trials.map((trial) => ({
      suite: 'router',
      runName: 'router-nightly',
      fixtureId: 'fixture-a',
      trial,
      k: 3,
      expectedCases,
      mode: 'live',
      source: 'production',
      pass: true,
      ranAt: '2026-10-14T02:00:00.000Z',
    }));
    const [suite] = summariseRuns(records, ['router']);
    expect(suite!.lastRun).toMatchObject({ complete: false, reported: { passRate: null } });
  });

  it('keeps complete recent runs usable when the page cap cuts an older run', async () => {
    const traces = [1, 2, 3].map((trial) => ({
      id: `router-2026-10-14-live-k3-fixture-a-${trial}`,
      timestamp: '2026-10-14T02:00:00.000Z',
      tags: ['router', 'production'],
      metadata: { fixtureId: 'fixture-a', trial, k: 3, expectedCases: 1 },
      output: { pass: true },
    }));
    const source = langfuseEvalRuns(
      config,
      async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: [
              ...traces.map(asObservation),
              {
                ...traces[0],
                id: 'router-2026-10-13-live-k3-fixture-a-1',
                traceId: 'router-2026-10-13-live-k3-fixture-a-1',
                startTime: '2026-10-13T02:00:00.000Z',
              },
            ],
            meta: { cursor: 'older-page' },
          }),
      }),
      { maxPages: 1 },
    );
    const [suite] = await source.history(['router']);
    expect(suite!.trend[0]).toMatchObject({ complete: false, reported: { passRate: null } });
    expect(suite!.lastRun).toMatchObject({ complete: true, reported: { passRate: 1 } });
  });

  it('refuses a trace that is not one of the export’s', () => {
    expect(trialOf({ id: 'something-else', timestamp: '2026-10-14T02:00:00Z', tags: ['router'] })).toBeNull();
    expect(
      trialOf({
        id: 'gate-2026-10-14-live-k1-gate-a-1',
        timestamp: '2026-10-14T02:00:00Z',
        tags: ['router', 'invented'],
        metadata: { fixtureId: 'gate-a', trial: 1, k: 1, expectedCases: 1 },
      }),
    ).toBeNull();
  });

  it('chooses Langfuse when its keys are set, and says why there is no source when nothing is', () => {
    const langfuse = evalRunsFromEnv({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' });
    expect('source' in langfuse && langfuse.source.kind).toBe('langfuse');
    const none = evalRunsFromEnv({});
    expect('reason' in none && none.reason).toMatch(/LANGFUSE_PUBLIC_KEY/);
  });
});

it('uses ten live runs as evidence even with newer label self-check exports', async () => {
  const traces = Array.from({ length: 24 }, (_, index) => {
    const mode = index % 2 ? 'label' : 'live';
    const day = String(index + 1).padStart(2, '0');
    return {
      id: `router-2026-09-${day}-${mode}-k1-fixture-a-1`,
      timestamp: `2026-09-${day}T02:00:00.000Z`,
      tags: ['router', 'production', 'regression', 'general_fixing', mode],
      metadata: { fixtureId: 'fixture-a', trial: 1, k: 1, expectedCases: 1 },
      output: { pass: mode === 'label' },
    };
  });
  const source = langfuseEvalRuns(config, async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ data: traces.map(asObservation), meta: {} }),
  }));
  const [suite] = await source.history(['router']);
  expect(suite!.lastRun).toMatchObject({ mode: 'live', ranAt: '2026-09-23T02:00:00.000Z' });
  expect(suite!.latestLabelRun).toMatchObject({ mode: 'label', ranAt: '2026-09-24T02:00:00.000Z' });
  expect(suite!.trend).toHaveLength(10);
  expect(suite!.trend.every((run) => run.mode === 'live' && run.reported.passRate === 0)).toBe(true);
  expect(suite!.trend[0]!.ranAt).toBe('2026-09-05T02:00:00.000Z');
  const [labelOnly] = summariseRuns(
    traces.filter((trace) => trace.tags[4] === 'label').map((trace) => trialOf(trace)!),
    ['router'],
  );
  expect(labelOnly).toMatchObject({ lastRun: null, trend: [], latestLabelRun: { mode: 'label' } });
});

/** Historical trace-only records returned as synthetic root observations by v2. */
function asObservation(trace: ExportedTrace) {
  return { ...trace, traceId: trace.id, startTime: trace.timestamp, output: JSON.stringify(trace.output) };
}

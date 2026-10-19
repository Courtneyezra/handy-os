/**
 * The eval view's history (WP9): the last nightly run per suite, its pass rate and the ten-run
 * trend, read from the export's format. Langfuse is played by a recorded fetch over invented trace
 * pages (recorded-langfuse/traces.json); the local reader is fed a suite report through the export's
 * own `eventsFor`, so both read the same records.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evalRunsFromEnv,
  langfuseEvalRuns,
  readReportsDir,
  reportEvalRuns,
  summariseRuns,
  trialOf,
  type ExportedTrace,
} from './eval-history';
import type { Fetch } from './langfuse-export';
import type { SuiteReport } from './suite';

const recorded = JSON.parse(
  fs.readFileSync(new URL('../recorded-langfuse/traces.json', import.meta.url), 'utf8'),
) as { responses: Record<string, Array<{ data: ExportedTrace[]; meta: { totalPages: number } }>> };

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
    const pages = recorded.responses[query.get('tags') ?? ''];
    const page = pages?.[Number(query.get('page')) - 1];
    const body = page ?? {
      data: [],
      meta: { page: Number(query.get('page')), totalPages: pages?.length ?? 0 },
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
    expect(calls[0]!.url).toContain(
      '/api/public/traces?tags=router&page=1&limit=100&fromTimestamp=2026-09-15',
    );
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('test-public-key:test-secret-key').toString('base64')}`);
    // The router's two pages are both read, and then it stops.
    expect(
      calls.filter((c) => c.url.includes('tags=router')).map((c) => new URL(c.url).searchParams.get('page')),
    ).toEqual(['1', '2']);

    expect(router!.trend).toHaveLength(10);
    expect(router!.trend.map((r) => r.ranAt)).toEqual([...router!.trend.map((r) => r.ranAt)].sort());
    expect(router!.lastRun).toEqual({
      runName: 'router-2026-10-14-live-k3',
      ranAt: '2026-10-14T02:00:00.000Z',
      mode: 'live',
      k: 3,
      // pass^3: the production case failed one trial of three that night.
      reported: { cases: 1, passed: 0, passRate: 0 },
      // The invented cases are counted apart, and never in the reported rate.
      synthetic: { cases: 2, passed: 2, passRate: 1 },
    });
    expect(router!.trend.map((r) => r.reported.passRate)).toEqual([1, 1, 0, 1, 1, 1, 1, 1, 1, 0]);
    expect(router!.trend.map((r) => r.synthetic.passed)).toEqual([2, 2, 2, 1, 2, 2, 2, 1, 2, 2]);
    expect(gate!.trend.map((r) => r.reported.passRate)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 1]);
    // A suite with no runs yet says so.
    expect(quote).toEqual({ suite: 'quote', lastRun: null, trend: [] });
  });

  it('keeps only the last ten runs in the trend', () => {
    const traces = Array.from({ length: 12 }, (_, night) => ({
      id: `gate-2026-09-${String(night + 10).padStart(2, '0')}-live-k1-gate-a-1`,
      timestamp: `2026-09-${String(night + 10).padStart(2, '0')}T02:00:00.000Z`,
      tags: ['gate', 'production', 'regression', 'general_fixing', 'live'],
      metadata: { fixtureId: 'gate-a', trial: 1, k: 1 },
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

  it('refuses a trace that is not one of the export’s', () => {
    expect(trialOf({ id: 'something-else', timestamp: '2026-10-14T02:00:00Z', tags: ['router'] })).toBeNull();
    expect(
      trialOf({
        id: 'gate-2026-10-14-live-k1-gate-a-1',
        timestamp: '2026-10-14T02:00:00Z',
        tags: ['router', 'invented'],
        metadata: { fixtureId: 'gate-a', trial: 1, k: 1 },
      }),
    ).toBeNull();
  });

  it('reads a local suite report through the export’s own format', async () => {
    const report: SuiteReport = {
      suite: 'router',
      k: 2,
      mode: 'label',
      ranAt: '2026-10-14T02:00:00.000Z',
      unbound: null,
      stopped: null,
      cases: [
        {
          id: 'router-a',
          membership: 'regression',
          source: 'invented',
          category: 'complaint',
          pr_gate: true,
          trials: [1, 2].map((trial) => ({
            trial,
            mode: 'label' as const,
            pass: true,
            graders: {},
            spentPence: 0,
          })),
          pass: true,
        },
        {
          id: 'router-b',
          membership: 'regression',
          source: 'production',
          category: 'new_enquiry',
          pr_gate: true,
          trials: [1, 2].map((trial) => ({
            trial,
            mode: 'label' as const,
            pass: trial === 1,
            graders: {},
            spentPence: 0,
          })),
          pass: false,
        },
      ],
      summary: {
        all: { cases: 2, passed: 1 },
        bySource: {},
        byMembership: {},
        byCategory: {},
        spentPence: 0,
      },
    };
    const [router] = await reportEvalRuns([report]).history(['router']);
    expect(router!.lastRun).toMatchObject({
      runName: 'router-2026-10-14-label-k2',
      reported: { cases: 1, passed: 0, passRate: 0 },
      synthetic: { cases: 1, passed: 1, passRate: 1 },
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-history-'));
    try {
      fs.writeFileSync(path.join(dir, 'router.report.json'), JSON.stringify(report));
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a report');
      expect(readReportsDir(dir)).toHaveLength(1);
      const fromEnv = evalRunsFromEnv({ EVAL_REPORTS_DIR: dir });
      if (!('source' in fromEnv)) throw new Error(fromEnv.reason);
      expect(fromEnv.source.kind).toBe('reports');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('chooses Langfuse when its keys are set, and says why there is no source when nothing is', () => {
    const langfuse = evalRunsFromEnv({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' });
    expect('source' in langfuse && langfuse.source.kind).toBe('langfuse');
    const none = evalRunsFromEnv({});
    expect('reason' in none && none.reason).toMatch(/LANGFUSE_PUBLIC_KEY.*EVAL_REPORTS_DIR/);
  });
});

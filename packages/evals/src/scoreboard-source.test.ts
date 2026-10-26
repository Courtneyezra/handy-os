/**
 * The founder's scoreboard page: the harness's latest run per tier, from a results directory or from
 * Langfuse. The directory is a temporary one holding invented runs; Langfuse is played by a fake
 * fetch answering invented pages of its v2 observations API. No network and no keys.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvalScoreboardView, type EvalScoreboard, type EvalTier } from '@handy-os/contracts';
import {
  directoryScoreboards,
  langfuseScoreboards,
  NO_SCOREBOARD_SOURCE,
  scoreboardSourceFrom,
  scoreboardView,
  type ScoreboardFetch,
  type ScoreboardSource,
} from './scoreboard-source';

/** An invented run of the harness. */
function run(
  runId: string,
  tier: EvalTier,
  endedAt: string,
  over: Partial<EvalScoreboard> = {},
): EvalScoreboard {
  return {
    version: 1,
    runId,
    tier,
    startedAt: new Date(Date.parse(endedAt) - 600_000).toISOString(),
    endedAt,
    commit: 'abc1234',
    pass: false,
    finishLine: {
      pass: false,
      rows: [
        {
          measure: 'quotes_reached',
          label: 'Quotes reached',
          n: 17,
          of: 20,
          rate: 0.85,
          bar: 'at least 85%',
          pass: true,
        },
      ],
    },
    sets: [
      {
        set: 'golden',
        status: 'failed',
        items: 20,
        passed: 17,
        outside: 1,
        spentPence: tier === 'live' ? 240 : 0,
        durationMs: 61_000,
        note: null,
      },
    ],
    topFailures: [
      {
        set: 'golden',
        id: 'golden-boiler-leak',
        misses: ['stall'],
        detail: 'Asked the same question twice.',
      },
    ],
    failureCount: 1,
    spentPence: tier === 'live' ? 240 : 0,
    ...over,
  };
}

const config = {
  publicKey: 'test-public-key',
  secretKey: 'test-secret-key',
  baseUrl: 'https://langfuse.example.invalid',
};

let dir: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scoreboards-'));
  const write = (name: string, body: string) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'scoreboard.json'), body);
  };
  // Two runs per tier; the later one is not the one whose directory sorts last.
  write('gate-b', JSON.stringify(run('gate-b', 'gate', '2026-10-24T09:00:00.000Z')));
  write('gate-a', JSON.stringify(run('gate-a', 'gate', '2026-10-25T09:00:00.000Z', { pass: true })));
  write('live-1', JSON.stringify(run('live-1', 'live', '2026-10-25T21:00:00.000Z')));
  write('live-0', JSON.stringify(run('live-0', 'live', '2026-10-20T21:00:00.000Z')));
  // Passed over: a later file that is not a scoreboard, one that is not JSON, and a run with none.
  write('later-but-broken', JSON.stringify({ ...run('x', 'gate', '2026-10-26T09:00:00.000Z'), version: 2 }));
  write('not-json', '{ "runId": ');
  fs.mkdirSync(path.join(dir, 'unfinished'));
  fs.writeFileSync(path.join(dir, 'stray.json'), '{}');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the scoreboard from a results directory', () => {
  it('reads the latest run of each tier by when it ended, passing over files that do not parse', async () => {
    const source = directoryScoreboards(dir);
    expect(source.kind).toBe('directory');
    expect((await source.latest('gate'))?.runId).toBe('gate-a');
    expect((await source.latest('live'))?.runId).toBe('live-1');

    const view = EvalScoreboardView.parse(await scoreboardView(source));
    expect(view.source).toBe('directory');
    expect(view.unavailable).toBeNull();
    expect(view.tiers.map((t) => [t.tier, t.latest?.runId])).toEqual([
      ['gate', 'gate-a'],
      ['live', 'live-1'],
    ]);
  });

  it('says a tier has no run when the directory holds none of it', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'scoreboards-empty-'));
    try {
      const view = await scoreboardView(directoryScoreboards(empty));
      expect(view).toEqual({
        source: 'directory',
        tiers: [
          { tier: 'gate', latest: null },
          { tier: 'live', latest: null },
        ],
        unavailable: null,
      });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it('says so in one line when the directory cannot be read', async () => {
    const missing = path.join(dir, 'no-such-directory');
    const view = await scoreboardView(directoryScoreboards(missing));
    expect(view.tiers.every((t) => t.latest === null)).toBe(true);
    expect(view.unavailable).toBe(`The results directory ${missing} could not be read.`);
  });
});

/** Langfuse's v2 observations, as the recording answers them: the tier the filter names, a page each. */
function recordedFetch(
  pages: Record<string, unknown[][]>,
  calls: Array<{ url: string; method: string; auth: string | undefined; signal: boolean }>,
): ScoreboardFetch {
  return async (url, init) => {
    calls.push({
      url,
      method: init.method,
      auth: init.headers.Authorization,
      signal: init.signal instanceof AbortSignal,
    });
    const params = new URL(url).searchParams;
    const filter = JSON.parse(params.get('filter') ?? '[]') as Array<{ column: string; value: unknown }>;
    const tier = (filter.find((f) => f.column === 'tags')?.value as string[] | undefined)?.[0] ?? '';
    const at = Number(params.get('cursor') ?? 0);
    const tierPages = pages[tier] ?? [];
    const cursor = at + 1 < tierPages.length ? String(at + 1) : null;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: tierPages[at] ?? [], meta: { cursor } }),
    };
  };
}

/** A root span as the v2 API answers it: its output the raw string it was sent as. */
const span = (board: unknown) => ({ id: 'span', traceId: 'trace', output: JSON.stringify(board) });

describe('the scoreboard from Langfuse', () => {
  it('reads the latest root span of each tier whose output is a scoreboard, every page, GET only and timed', async () => {
    const calls: Array<{ url: string; method: string; auth: string | undefined; signal: boolean }> = [];
    const pages = {
      gate: [
        [
          // An output that is not a scoreboard, or not JSON, is passed over.
          { id: 'broken', output: JSON.stringify({ pass: true }) },
          { id: 'not-json', output: '{ "runId": ' },
          // A scoreboard of the other tier is not this tier's.
          span(run('live-9', 'live', '2026-10-26T08:00:00.000Z')),
          span(run('gate-6', 'gate', '2026-10-24T09:00:00.000Z')),
        ],
        // In no order the API promises: the latest is found on any page.
        [span(run('gate-7', 'gate', '2026-10-25T09:00:00.000Z'))],
      ],
      live: [[span(run('live-3', 'live', '2026-10-25T21:00:00.000Z'))]],
    };
    const source = langfuseScoreboards(config, recordedFetch(pages, calls), {
      now: () => Date.parse('2026-10-26T12:00:00.000Z'),
    });
    const view = EvalScoreboardView.parse(await scoreboardView(source));

    expect(view.source).toBe('langfuse');
    expect(view.unavailable).toBeNull();
    expect(view.tiers.map((t) => [t.tier, t.latest?.runId])).toEqual([
      ['gate', 'gate-7'],
      ['live', 'live-3'],
    ]);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET']);
    expect(calls.every((c) => c.signal)).toBe(true);
    const first = new URL(calls[0]!.url);
    expect(first.origin + first.pathname).toBe('https://langfuse.example.invalid/api/public/v2/observations');
    expect(first.searchParams.get('fields')).toBe('core,io');
    expect(JSON.parse(first.searchParams.get('filter')!)).toEqual([
      { type: 'string', column: 'name', operator: '=', value: 'eval-harness' },
      { type: 'arrayOptions', column: 'tags', operator: 'any of', value: ['gate'] },
      { type: 'datetime', column: 'startTime', operator: '>=', value: '2026-10-12T12:00:00.000Z' },
    ]);
    expect(calls.filter((c) => new URL(c.url).searchParams.get('cursor') === '1')).toHaveLength(1);
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('test-public-key:test-secret-key').toString('base64')}`);
  });

  it('says a tier has no run when Langfuse holds none of it', async () => {
    const view = await scoreboardView(langfuseScoreboards(config, recordedFetch({}, [])));
    expect(view.tiers).toEqual([
      { tier: 'gate', latest: null },
      { tier: 'live', latest: null },
    ]);
    expect(view.unavailable).toBeNull();
  });

  it('says only the status when Langfuse refuses, never the keys or the body', async () => {
    const refusing: ScoreboardFetch = async () => ({
      ok: false,
      status: 401,
      text: async () => 'invalid credentials for test-public-key',
    });
    const view = await scoreboardView(langfuseScoreboards(config, refusing));
    expect(view).toMatchObject({ source: 'langfuse', tiers: [{ latest: null }, { latest: null }] });
    expect(view.unavailable).toBe('Langfuse observations answered 401; the body is not kept.');
    expect(JSON.stringify(view)).not.toMatch(/test-public-key|test-secret-key/);
  });

  it('gives up on a request that takes too long', async () => {
    const hanging: ScoreboardFetch = (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)),
      );
    const view = await scoreboardView(langfuseScoreboards(config, hanging, { timeoutMs: 20 }));
    expect(view.unavailable).toBe('Langfuse did not answer in time.');
  });
});

describe('the scoreboard’s source', () => {
  it('is none when nothing is configured, and the page says what to set', async () => {
    expect(scoreboardSourceFrom({})).toBeNull();
    expect(await scoreboardView(null)).toEqual({
      source: 'none',
      tiers: [
        { tier: 'gate', latest: null },
        { tier: 'live', latest: null },
      ],
      unavailable: NO_SCOREBOARD_SOURCE,
    });
    expect(NO_SCOREBOARD_SOURCE).toMatch(/LANGFUSE_PUBLIC_KEY.*HANDY_EVAL_RESULTS_DIR/);
  });

  it('is Langfuse when its keys are set, else the results directory', () => {
    expect(
      scoreboardSourceFrom({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        HANDY_EVAL_RESULTS_DIR: dir,
      })?.kind,
    ).toBe('langfuse');
    expect(scoreboardSourceFrom({ LANGFUSE_PUBLIC_KEY: 'pk', HANDY_EVAL_RESULTS_DIR: dir })?.kind).toBe(
      'directory',
    );
  });

  it('reads one tier even when the other fails', async () => {
    const half: ScoreboardSource = {
      kind: 'directory',
      latest: async (tier) => {
        if (tier === 'live') throw new Error('The results directory /x could not be read.');
        return run('gate-1', 'gate', '2026-10-25T09:00:00.000Z');
      },
    };
    const view = await scoreboardView(half);
    expect(view.tiers.map((t) => t.latest?.runId ?? null)).toEqual(['gate-1', null]);
    expect(view.unavailable).toBe('The results directory /x could not be read.');
  });
});

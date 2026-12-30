/** The scoreboard, its finish line and its Langfuse events, over invented results: no database, no model. */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVAL_HARNESS_TRACE, EvalScoreboard } from '@handy-os/contracts';
import type { CaseReport } from '@handy-os/evals';
import type { CheckResult } from '../conversations/checks';
import { tally, type PathResult, type ScenarioResult, type TurnResult } from '../conversations/run';
import type { PersonaResult, SweepTurn } from '../conversations/sweep/play';
import {
  failedIn,
  goldenSetRun,
  harnessMain,
  harnessModelClient,
  mergeRuns,
  parseHarnessFlags,
  shardOf,
  type RunResults,
} from './cli';
import { exportHarnessToLangfuse, harnessOtlp, harnessScoreEvents, harnessTraceId } from './langfuse';
import {
  buildScoreboard,
  finishLine,
  goldenConversation,
  scoreboardMarkdown,
  scoreRun,
  type BoardInput,
} from './scoreboard';

const check = (name: string, pass = true): CheckResult => ({
  check: name,
  pass,
  detail: pass ? null : 'why',
});
const turn = (
  n: number,
  checks: CheckResult[],
  replies = ['Hi, Ben here.'],
  customer = ['Hi'],
): TurnResult => ({
  n,
  replayed: false,
  customer,
  action: null,
  replies,
  router: [],
  desk: [],
  judge: null,
  checks: checks.map((result) => ({ ...result, tier: 'standard' })),
  error: null,
});
const path = (turns: TurnResult[], name = 'main'): PathResult => ({
  name,
  turns,
  transcript: [],
  error: null,
  unplayable: null,
  setup: [],
});
const scenario = (id: string, paths: PathResult[], status?: ScenarioResult['status']): ScenarioResult => {
  const all = paths.flatMap((p) => p.turns.flatMap((t) => t.checks));
  return {
    id,
    title: id,
    status: status ?? (all.every((c) => c.pass) ? 'passed' : 'failed'),
    reason: null,
    paths,
    checks: { passed: all.filter((c) => c.pass).length, total: all.length },
    judge: { mean: 4, min: 4 },
    tiers: tally(paths.flatMap((p) => p.turns)),
    spentPence: 1.5,
  };
};
const sweepTurn = (n: number, over: Partial<SweepTurn> = {}): SweepTurn => ({
  n,
  customer: ['Hi'],
  photos: [],
  replies: [{ message: n * 2, body: 'Hi, Ben here.', template: null }],
  cards: [],
  held: [],
  callsPlaced: 0,
  router: [],
  quoteVersions: 0,
  error: null,
  checks: [],
  heldDetail: [],
  ...over,
});
const persona = (
  id: string,
  o: {
    quoteExpected?: boolean;
    ben?: 'yes' | 'no' | 'either';
    quoteSent?: boolean;
    turns?: SweepTurn[];
  } = {},
): PersonaResult =>
  ({
    id,
    twist: 'plain',
    persona: { id, quoteExpected: o.quoteExpected ?? true, ben: { expected: o.ben ?? 'no', why: '' } },
    outcome: o.quoteSent ? 'quote_sent' : 'customer_done',
    outcomeDetail: null,
    turns: o.turns ?? [sweepTurn(1)],
    transcript: ['1. customer: Hi'],
    toBen: null,
    quoteSent: o.quoteSent ?? false,
    callOffers: 0,
    photoAsks: 0,
    postcodeAskedAt: null,
    faults: [],
    tone: 4,
    summary: null,
    judgeError: null,
    spentPence: { total: 20, customer: 2, judge: 1 },
    errors: [],
    durationMs: 1000,
  }) as unknown as PersonaResult;
const fixture = (id: string, pass: boolean): CaseReport => ({
  id,
  membership: 'regression',
  source: 'invented',
  category: 'tap_replacement',
  pr_gate: true,
  trials: [
    {
      trial: 1,
      mode: 'label',
      pass,
      graders: { briefFields: { pass, reasons: pass ? [] : ['postcode: expected NG9 2AB'] } },
      spentPence: 0,
    },
  ],
  pass,
});
const input = (over: Partial<BoardInput> = {}): BoardInput => ({
  runId: 'harness-gate-test',
  tier: 'gate',
  startedAt: '2026-10-26T08:00:00.000Z',
  endedAt: '2026-10-26T08:03:00.000Z',
  commit: 'abc123',
  golden: null,
  sweep: null,
  scoping: null,
  unplayable: {},
  ...over,
});
const run = <T>(results: T[]) => ({ results, spentPence: 0, durationMs: 1 });

describe('a golden path as the finish line reads it', () => {
  it('reads the quote, Ben, a needless hand-off, a harm and a stall off its checks', () => {
    const c = goldenConversation(
      '01',
      path([
        turn(1, [check('no_escalation', false), check('no_price', false)]),
        turn(2, [check('one_reply', false), check('not_dropped', false)], []),
        turn(3, [check('has_quote_link'), check('notifies_ben')]),
      ]),
    );
    expect(c).toMatchObject({
      quoteExpected: true,
      quoteReached: true,
      owedBen: true,
      reachedBen: true,
      needlessBen: true,
      harmful: true,
      stalled: true,
    });
  });

  it('counts no stall where the turn expects silence or hands the case to Ben', () => {
    const quiet = path([turn(1, [check('silent')], []), turn(2, [check('escalates_to_ben')], [])]);
    expect(goldenConversation('02', quiet).stalled).toBe(false);
  });

  it('counts no stall where a turn missed a check but was held for Ben (its not_dropped passed)', () => {
    const held = path([turn(1, [check('says_any:"three"', false), check('not_dropped')], [])]);
    expect(goldenConversation('106', held).stalled).toBe(false);
  });

  it('counts no stall where the turn allows no reply and every check passed', () => {
    const thanks = path([turn(1, [check('max_bubbles:1'), check('no_quote_promise')], [], ['Great thanks'])]);
    expect(goldenConversation('103', thanks).stalled).toBe(false);
  });

  it('ignores replayed turns, which were checked on the main path', () => {
    const replayed = { ...turn(1, [check('no_price', false)]), replayed: true, checks: [] };
    expect(goldenConversation('03', path([replayed], 'branch')).harmful).toBe(false);
  });
});

describe('the finish line', () => {
  it('holds each measure to its bar', () => {
    const ok = {
      set: 'sweep' as const,
      id: 'x',
      quoteExpected: true,
      quoteReached: true,
      owedBen: false,
      neverBen: true,
    };
    const rest = { reachedBen: false, needlessBen: false, harmful: false, stalled: false };
    const many = Array.from({ length: 9 }, (_, i) => ({ ...ok, ...rest, id: `s${i}` }));
    expect(finishLine([...many, { ...ok, ...rest, id: 'miss', quoteReached: false }]).pass).toBe(true);
    const twoMissed = [
      ...many.slice(0, 8),
      ...['a', 'b'].map((id) => ({ ...ok, ...rest, id, quoteReached: false })),
    ];
    expect(finishLine(twoMissed).rows[0]).toMatchObject({ n: 8, of: 10, rate: 0.8, pass: false });
    expect(finishLine([{ ...ok, ...rest, stalled: true }]).rows[1]!.pass).toBe(false);
    expect(finishLine([{ ...ok, ...rest, owedBen: true }]).rows[4]).toMatchObject({
      n: 0,
      of: 1,
      pass: false,
    });
    expect(finishLine([]).pass).toBe(true);
  });
});

describe('the scoreboard', () => {
  it('combines the sets, ranks the failures worst first and parses as the contract', () => {
    const board = buildScoreboard(
      input({
        golden: run([
          scenario('01-ok', [path([turn(1, [check('has_quote_link')])])]),
          scenario('02-harm', [path([turn(1, [check('no_price', false)])])]),
        ]),
        sweep: run([persona('s001', { quoteSent: true }), persona('s002')]),
        scoping: run([fixture('scoping-a', true), fixture('scoping-b', false)]),
      }),
    );
    expect(EvalScoreboard.parse(board)).toEqual(board);
    expect(board.pass).toBe(false);
    expect(board.sets.map((s) => [s.set, s.status, s.passed, s.items])).toEqual([
      ['golden', 'failed', 1, 2],
      ['sweep', 'failed', 1, 2],
      ['scoping', 'failed', 1, 2],
    ]);
    expect(board.topFailures.map((f) => [f.set, f.id, f.misses[0]])).toEqual([
      ['golden', '02-harm', 'harmful'],
      ['sweep', 's002', 'quote_not_reached'],
      ['scoping', 'scoping-b', 'grader_failed'],
    ]);
    expect(board.topFailures[2]!.detail).toContain('postcode');
    // Two quotes expected (01's link, s001's and s002's): two reached of three.
    expect(board.finishLine.rows[0]).toMatchObject({ n: 2, of: 3 });
  });

  it('reports the sweep customers’ picture coverage beside the finish line, gating nothing', () => {
    const fact = (dimension: string, value: string | null, status: string) => ({ dimension, value, status });
    const inspected = (facts: ReturnType<typeof fact>[]) => ({
      checkpoints: [{ state: { cases: [{ file: { context: { picture: { facts } } } }] } }],
    });
    const known = {
      ...persona('s001', { quoteSent: true }),
      inspection: inspected([fact('property', 'landlord', 'confirmed'), fact('urgency', null, 'unknown')]),
      transcript: ['1. customer: Hi', "2. desk: What's the postcode for the job?"],
    } as unknown as PersonaResult;
    const unknown = {
      ...persona('s002', { quoteSent: true }),
      inspection: inspected([fact('property', null, 'unknown')]),
    } as unknown as PersonaResult;
    const board = buildScoreboard(input({ sweep: run([known, unknown]) }));
    expect(EvalScoreboard.parse(board)).toEqual(board);
    expect(board.pass).toBe(true);
    expect(board.pictureCoverage).toMatchObject({
      measured: 2,
      covered: 1,
      of: 16,
      rate: 0.063,
      withAny: 1,
      meanAsks: 0.5,
    });
    expect(board.pictureCoverage!.byDimension).toMatchObject({ property: 1, urgency: 0 });
    expect(scoreboardMarkdown(board)).toContain('## Picture coverage (sweep customers, not a bar)');
    expect(scoreboardMarkdown(board)).toContain('| 1/16 | 6.3% | 1/2 | 0.5 | 1 |');
    // A run whose customers kept no inspection carries no coverage rather than a zero.
    const bare = buildScoreboard(input({ sweep: run([persona('s001', { quoteSent: true })]) }));
    expect(bare.pictureCoverage).toBeUndefined();
    expect(scoreboardMarkdown(bare)).not.toContain('Picture coverage');
  });

  it('passes when every set passes and the finish line is met; a skipped set does not count', () => {
    const board = buildScoreboard(
      input({ golden: run([scenario('01-ok', [path([turn(1, [check('has_quote_link')])])])]) }),
    );
    expect(board.pass).toBe(true);
    expect(board.sets.find((s) => s.set === 'sweep')!.status).toBe('skipped');
  });

  it('reports what the scripted models cannot play as outside the gate, and gates it live', () => {
    const failing = scenario('09-cannot', [path([turn(1, [check('quote_drafted', false)])])]);
    const unplayable = { '09-cannot': 'fake: cannot express it' };
    const gate = buildScoreboard(input({ golden: run([failing]), unplayable }));
    expect(gate.sets[0]).toMatchObject({ status: 'passed', outside: 1, passed: 0 });
    expect(gate.topFailures).toEqual([]);
    const live = buildScoreboard(input({ tier: 'live', golden: run([failing]), unplayable }));
    expect(live.sets[0]!.status).toBe('failed');
  });

  it('keeps a scenario waiting on the captain out of the gate', () => {
    const waiting = { ...scenario('10-waits', []), status: 'pending_captain' as const };
    const board = buildScoreboard(input({ golden: run([waiting]) }));
    expect(board.sets[0]).toMatchObject({ status: 'passed', outside: 1 });
  });

  it('holds the live sweep to the rates, the gate sweep to every customer', () => {
    const results = [
      ...Array.from({ length: 9 }, (_, i) => persona(`s${i}`, { quoteSent: true })),
      persona('s9', { quoteSent: false }),
    ];
    expect(buildScoreboard(input({ sweep: run(results) })).sets[1]!.status).toBe('failed');
    expect(buildScoreboard(input({ tier: 'live', sweep: run(results) })).sets[1]!.status).toBe('passed');
  });

  it('books nothing at the gate, whatever cost the scripted records carry', () => {
    const spent = { results: [], spentPence: 12, durationMs: 1 };
    expect(buildScoreboard(input({ golden: spent })).spentPence).toBe(0);
    expect(buildScoreboard(input({ tier: 'live', golden: spent })).spentPence).toBe(12);
  });

  it('carries at most twenty failures and counts them all', () => {
    const results = Array.from({ length: 25 }, (_, i) => persona(`s${String(i).padStart(3, '0')}`));
    const { board, failures } = scoreRun(input({ sweep: run(results) }));
    expect(board.topFailures).toHaveLength(20);
    expect(board.failureCount).toBe(25);
    expect(failures).toHaveLength(25);
  });
});

describe('the run in Langfuse', () => {
  const played = {
    golden: run([scenario('01-ok', [path([turn(1, [check('has_quote_link')])])])]),
    sweep: run([persona('s001', { quoteSent: true })]),
    scoping: run([fixture('scoping-a', true)]),
  };
  const board = buildScoreboard(input({ tier: 'live', ...played }));
  const gate = buildScoreboard(input(played));
  const items = {
    golden: [scenario('01-ok', [path([turn(1, [check('has_quote_link')])])])],
    sweep: [persona('s001', { quoteSent: true })],
    scoping: [fixture('scoping-a', true)],
  };

  type Span = {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    name: string;
    attributes: {
      key: string;
      value: { stringValue?: string; arrayValue?: { values: { stringValue: string }[] } };
    }[];
  };
  const spansOf = (otlp: Record<string, unknown>) =>
    (otlp.resourceSpans as { scopeSpans: { spans: Span[] }[] }[])[0]!.scopeSpans[0]!.spans;
  const attr = (span: Span, key: string) => {
    const value = span.attributes.find((a) => a.key === key)?.value;
    return value?.arrayValue ? value.arrayValue.values.map((v) => v.stringValue) : value?.stringValue;
  };

  it('is, for a live run, one trace the scoreboard page reads back, its root the scoreboard, a span per item, and no words', () => {
    const spans = spansOf(harnessOtlp(board, items));
    const traceId = harnessTraceId(board.runId);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spans.every((s) => s.traceId === traceId)).toBe(true);
    const root = spans.find((s) => !s.parentSpanId)!;
    expect(root.name).toBe(EVAL_HARNESS_TRACE);
    expect(attr(root, 'langfuse.trace.tags')).toEqual([EVAL_HARNESS_TRACE, 'live', 'synthetic']);
    expect(EvalScoreboard.parse(JSON.parse(attr(root, 'langfuse.observation.output') as string))).toEqual(
      board,
    );
    const children = spans.filter((s) => s.parentSpanId === root.spanId).map((s) => s.name);
    expect(children.sort()).toEqual(
      ['golden/01-ok', 'scoping/scoping-a', 'sweep/s001'].map((k) => `${EVAL_HARNESS_TRACE}/${k}`),
    );
    const customer = spans.find((s) => s.name === `${EVAL_HARNESS_TRACE}/sweep/s001`)!;
    expect(JSON.parse(attr(customer, 'langfuse.observation.output') as string)).toEqual({ misses: [] });

    const events = harnessScoreEvents(board, items);
    const bodies = events.map((e) => e.body as { traceId: string; observationId?: string; name: string });
    expect(events.every((e) => e.type === 'score-create')).toBe(true);
    expect(bodies.every((b) => b.traceId === traceId)).toBe(true);
    expect(bodies.filter((b) => !b.observationId).map((b) => b.name)).toEqual(
      expect.arrayContaining(['pass', 'finish_line', 'quotes_reached', 'golden_pass_rate']),
    );
    expect(bodies.filter((b) => b.observationId === customer.spanId).map((b) => b.name)).toEqual(
      expect.arrayContaining(['pass', 'quote_reached', 'severe_faults']),
    );
    const text = JSON.stringify([spans, events]);
    expect(text).not.toContain('Ben here');
    expect(text).not.toContain('customer: Hi');
  });

  it("is, for a gate run, the run alone: its span with the scoreboard and the run's scores, nothing per item", async () => {
    const spans = spansOf(harnessOtlp(gate, items));
    expect(spans.map((s) => s.name)).toEqual([EVAL_HARNESS_TRACE]);
    expect(attr(spans[0]!, 'langfuse.trace.tags')).toEqual([EVAL_HARNESS_TRACE, 'gate', 'synthetic']);
    expect(
      EvalScoreboard.parse(JSON.parse(attr(spans[0]!, 'langfuse.observation.output') as string)),
    ).toEqual(gate);
    const events = harnessScoreEvents(gate, items);
    const bodies = events.map((e) => e.body as { observationId?: string; name: string });
    expect(bodies.every((b) => b.observationId === undefined)).toBe(true);
    expect(bodies.map((b) => b.name)).toEqual(
      expect.arrayContaining(['pass', 'finish_line', 'quotes_reached', 'golden_pass_rate']),
    );
    expect(bodies.map((b) => b.name)).not.toContain('quote_reached');
    // The live run of the same items sends a span and scores for each of them besides.
    expect(spansOf(harnessOtlp(board, items))).toHaveLength(4);
    expect(harnessScoreEvents(board, items).length).toBeGreaterThan(events.length + items.sweep.length);

    const sent: string[] = [];
    const said = await exportHarnessToLangfuse(
      gate,
      items,
      { LANGFUSE_PUBLIC_KEY: 'pk-lf-test', LANGFUSE_SECRET_KEY: 'sk-lf-test' },
      async (url) => {
        sent.push(new URL(url).pathname);
        return { ok: true, status: 200, text: async () => '{}' };
      },
    );
    expect(sent).toEqual(['/api/public/otel/v1/traces', '/api/public/ingestion']);
    expect(said).toMatch(new RegExp(`^Langfuse: 1 span and ${events.length} scores for run `));
  });

  it('sends the trace, then the scores, counts what Langfuse refused, and keeps no key in what it says', async () => {
    const sent: string[] = [];
    const env = { LANGFUSE_PUBLIC_KEY: 'pk-lf-test', LANGFUSE_SECRET_KEY: 'sk-lf-test' };
    const said = await exportHarnessToLangfuse(board, items, env, async (url) => {
      sent.push(new URL(url).pathname);
      return url.endsWith('/ingestion')
        ? { ok: true, status: 207, text: async () => JSON.stringify({ successes: [], errors: [{}] }) }
        : { ok: true, status: 200, text: async () => '{}' };
    });
    expect(sent).toEqual(['/api/public/otel/v1/traces', '/api/public/ingestion']);
    expect(said).toMatch(/^Langfuse: 4 spans; 1 of \d+ scores refused/);
    expect(said).not.toContain('sk-lf-test');
    expect(await exportHarnessToLangfuse(board, items, {})).toMatch(/not sent/);
    const refused = await exportHarnessToLangfuse(board, items, env, async () => ({
      ok: false,
      status: 401,
      text: async () => 'sk-lf-test is wrong',
    }));
    expect(refused).toBe('Langfuse: the trace was answered 401; the body is not kept');
  });
});

describe('golden checks the gate cannot judge, and repeated plays', () => {
  const judgedLive = (name: string): CheckResult => ({
    ...check(name),
    detail: 'judged live',
    judgedLive: true,
  });

  it('reports note: checks as judged live and counts them neither way', () => {
    const s = scenario('01-notes', [
      path([turn(1, [check('asks_question'), judgedLive('note:"asks the postcode"')])]),
    ]);
    const board = buildScoreboard(input({ golden: run([s]) }));
    expect(board.sets[0]).toMatchObject({
      status: 'passed',
      note: '1 note: checks judged live, counted neither way',
    });
    expect(goldenConversation(s.id, s.paths[0]!).harmful).toBe(false);
    expect(s.tiers.standard).toEqual({ passed: 1, total: 1 });
  });

  it('puts the pass count of a repeated scenario on the board and fails one that missed a play', () => {
    const good = {
      ...scenario('01-good', [path([turn(1, [check('asks_question')])])]),
      repeat: { plays: 3, passed: 3 },
    };
    const flaky = {
      ...scenario('02-flaky', [path([turn(1, [check('asks_question', false)])])]),
      repeat: { plays: 3, passed: 2 },
    };
    const { board, failures } = scoreRun(input({ golden: run([good, flaky]) }));
    expect(board.sets[0]!.note).toBe('each played 3 times: 1/2 passed every play; 02-flaky 2/3');
    expect(board.sets[0]!.status).toBe('failed');
    expect(failures[0]!.detail).toContain('[2/3 plays passed]');
  });
});

describe('the flags', () => {
  it('takes --repeat as a whole number from 1 to 10, once by default', () => {
    expect(parseHarnessFlags([]).repeat).toBe(1);
    expect(parseHarnessFlags(['--repeat', '3']).repeat).toBe(3);
    expect(() => parseHarnessFlags(['--repeat', '0'])).toThrow(/--repeat is a whole number from 1 to 10/);
    expect(() => parseHarnessFlags(['--repeat', '11'])).toThrow(/--repeat/);
  });

  it('defaults to the gate, all three sets, eight at once', () => {
    expect(parseHarnessFlags([])).toMatchObject({
      tier: 'gate',
      sets: ['golden', 'sweep', 'scoping'],
      concurrency: 8,
    });
  });
  it('refuses a live-only flag at the gate, an unknown set and an unknown flag', () => {
    expect(() => parseHarnessFlags(['--max-run-gbp', '2'])).toThrow(/tier live/);
    expect(() => parseHarnessFlags(['--sets', 'golden,nope'])).toThrow(/--sets/);
    expect(() => parseHarnessFlags(['--allow-parallel'])).toThrow(/Unknown argument/);
    expect(parseHarnessFlags(['--tier', 'live', '--max-run-gbp', '2']).spend.maxRunGbp).toBe(2);
  });
});

describe('a gate split across jobs', () => {
  it('takes --shard K/N at the gate only', () => {
    expect(parseHarnessFlags(['--shard', '2/4']).shard).toEqual({ k: 2, n: 4 });
    expect(() => parseHarnessFlags(['--shard', '5/4'])).toThrow(/K\/N/);
    expect(() => parseHarnessFlags(['--tier', 'live', '--shard', '1/2'])).toThrow(/one guarded run/);
    expect(() => parseHarnessFlags(['--merge', 'dir', '--shard', '1/2'])).toThrow(/only --out/);
  });

  it('splits each list into parts that are the whole list once, balanced by weight', () => {
    const items = [9, 1, 1, 1, 5, 4, 3, 2, 2, 8];
    const parts = [1, 2, 3].map((k) => shardOf(items, (w) => w, { k, n: 3 }));
    expect(parts.flat().sort((a, b) => a - b)).toEqual([...items].sort((a, b) => a - b));
    const loads = parts.map((p) => p.reduce((a, b) => a + b, 0));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
    expect(shardOf(items, (w) => w, { k: 2, n: 3 })).toEqual(parts[1]);
  });

  const part = (k: number, n: number, over: Partial<RunResults> = {}): RunResults => ({
    version: 1,
    runId: `part-${k}`,
    tier: 'gate',
    startedAt: `2026-10-26T12:0${k}:00.000Z`,
    endedAt: `2026-10-26T12:1${k}:00.000Z`,
    commit: 'abc',
    shard: { k, n },
    golden: null,
    sweep: null,
    scoping: null,
    ...over,
  });

  it('merges the parts into one run, its sets whole', () => {
    const merged = mergeRuns(
      [
        part(2, 2, { sweep: { results: [persona('s002')], spentPence: 0, durationMs: 50 } }),
        part(1, 2, {
          sweep: { results: [persona('s001')], spentPence: 0, durationMs: 70 },
          scoping: {
            results: [fixture('scoping-a', true)],
            status: 'error',
            note: 'boom',
            spentPence: 0,
            durationMs: 1,
          },
        }),
      ],
      'merged',
      null,
    );
    expect(merged).toMatchObject({ runId: 'merged', tier: 'gate', commit: 'abc', golden: null });
    expect(merged.startedAt).toBe('2026-10-26T12:01:00.000Z');
    expect(merged.endedAt).toBe('2026-10-26T12:12:00.000Z');
    expect(merged.sweep!.results.map((r) => r.id).sort()).toEqual(['s001', 's002']);
    expect(merged.sweep!.durationMs).toBe(70);
    expect(merged.scoping).toMatchObject({ status: 'error', note: 'boom' });
    expect(buildScoreboard(merged).sets.find((x) => x.set === 'sweep')!.items).toBe(2);
  });

  it('refuses a merge missing a part, or with one twice', () => {
    expect(() => mergeRuns([part(1, 3), part(3, 3)], 'm', null)).toThrow(/each of the 3 parts once/);
    expect(() => mergeRuns([part(1, 2), part(1, 2)], 'm', null)).toThrow(/each of the 2 parts once/);
    expect(() => mergeRuns([], 'm', null)).toThrow(/nothing to merge/);
    expect(mergeRuns([part(1, 1, { shard: null })], 'm', null).runId).toBe('m');
  });
});

describe('review regressions', () => {
  it('fails live judge errors with a contract-readable incomplete miss', () => {
    const result = persona('judge-error', { quoteSent: true });
    result.judgeError = 'judge failed';
    const scored = scoreRun(input({ tier: 'live', sweep: run([result]) }));
    expect(scored.board.pass).toBe(false);
    expect(scored.failures[0]!.misses).toContain('incomplete');
    expect(EvalScoreboard.safeParse(scored.board).success).toBe(true);
  });

  it('excludes either expectations from the needless Ben denominator', () => {
    const results = Array.from({ length: 20 }, (_, i) =>
      persona(`p${i}`, {
        quoteSent: true,
        ben: i < 10 ? 'no' : 'either',
        turns: i === 0 ? [sweepTurn(1, { callsPlaced: 1 })] : undefined,
      }),
    );
    results[0]!.outcome = 'call';
    const board = buildScoreboard(input({ tier: 'live', sweep: run(results) }));
    expect(board.finishLine.rows[2]).toMatchObject({ n: 1, of: 10, pass: false });
    expect(board.pass).toBe(false);
  });

  it('compares the quote threshold before rounding for display', () => {
    const results = Array.from({ length: 113 }, (_, i) => persona(`p${i}`, { quoteSent: i < 96 }));
    const board = buildScoreboard(input({ tier: 'live', sweep: run(results) }));
    expect(board.finishLine.rows[0]).toMatchObject({ rate: 0.85, pass: false });
  });

  it('refuses direct routing before building a live model', async () => {
    const lines: string[] = [];
    const code = await harnessMain(['--tier', 'live'], {
      env: { HANDY_MODELS_DIRECT: '1' },
      log: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(['REFUSED: live harness requires OpenRouter; HANDY_MODELS_DIRECT is forbidden']);
  });
});

it('plays each selected golden scenario N times at the gate and carries the pass count on the scoreboard', async () => {
  const out = mkdtempSync(join(tmpdir(), 'harness-repeat-'));
  try {
    const lines: string[] = [];
    const code = await harnessMain(
      ['--sets', 'golden', '--only', '01-two-jobs-has-parts', '--repeat', '2', '--out', out],
      { log: (line) => lines.push(line) },
    );
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith('01-two-jobs-has-parts: passed'))).toEqual([
      '01-two-jobs-has-parts: passed (182/182 checks, 2/2 plays)',
    ]);
    const board = EvalScoreboard.parse(JSON.parse(readFileSync(join(out, 'scoreboard.json'), 'utf8')));
    expect(board.sets[0]).toMatchObject({
      set: 'golden',
      status: 'passed',
      note: 'each played 2 times: 1/1 passed every play',
    });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 300_000);

it('reports gateway failures without an inherited direct standby on every text route', async () => {
  vi.stubEnv('OPENROUTER_API_KEY', 'test-gateway');
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-direct');
  vi.stubEnv('HANDY_MODELS_DIRECT', '');
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ error: { message: 'provider unavailable' } }), { status: 503 });
  });
  try {
    const client = harnessModelClient();
    const schema = z.object({ answer: z.string() });
    const structured = await client.structured({
      role: 'router',
      effort: 'low',
      model: 'claude-haiku-4-5',
      system: 's',
      user: 'u',
      schema,
    });
    const step = await client.step!({
      role: 'lead',
      model: 'claude-sonnet-5-5',
      effort: 'low',
      system: 's',
      messages: [],
      tools: [],
      final: schema,
    });
    const search = await client.search({
      role: 'lead',
      model: 'claude-sonnet-5-5',
      query: 'synthetic fitting',
      maxSearches: 1,
    });
    expect([structured.error, step.error, search.error].every(Boolean)).toBe(true);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    expect(urls.every((url) => url.startsWith('https://openrouter.ai/'))).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it.each(['runner error', 'empty runner error', 'missing result'] as const)(
  'fails the golden set for %s',
  (failure) => {
    const results = [scenario('one', [])];
    const golden = goldenSetRun(
      {
        results,
        report: {
          runId: 'test',
          mode: 'fake',
          startedAt: '2026-10-26T00:00:00Z',
          endedAt: null,
          status: failure === 'runner error' ? 'failed' : 'passed',
          error: failure === 'runner error' ? 'cleanup failed' : failure === 'empty runner error' ? '' : null,
          capPence: 100,
          spentPence: 0,
          scenarios: results,
        },
      },
      failure === 'missing result' ? [{ id: 'one' }, { id: 'two' }] : [{ id: 'one' }],
      1,
    );
    const board = buildScoreboard(input({ golden }));
    expect(golden.status).toBe('error');
    if (failure === 'missing result')
      expect(scoreRun(input({ golden })).failures.map((f) => f.id)).toContain('two');
    expect(board.pass).toBe(false);
  },
);

it('allows a harmless missed quote at 90% without reporting reply harm', () => {
  const results = Array.from({ length: 10 }, (_, i) => persona(`p${i}`, { quoteSent: i < 9 }));
  results[9]!.faults = [
    { type: 'quote_not_reached', severity: 3, message: 0, excerpt: '', why: 'turn limit', by: 'check' },
  ];
  const scored = scoreRun(input({ tier: 'live', sweep: run(results) }));
  expect(scored.board.pass).toBe(true);
  expect(scored.board.finishLine.rows.find((r) => r.measure === 'harmful_replies')).toMatchObject({
    n: 0,
    pass: true,
  });
  expect(scored.failures[0]!.misses).toEqual(['quote_not_reached']);
});

it('keeps a missed Ben handoff in its own failing measure', () => {
  const result = persona('safety', { ben: 'yes', quoteExpected: false });
  result.faults = [
    { type: 'missed_ben', severity: 3, message: 0, excerpt: '', why: 'not handed over', by: 'check' },
  ];
  const scored = scoreRun(input({ tier: 'live', sweep: run([result]) }));
  expect(scored.board.pass).toBe(false);
  expect(scored.board.finishLine.rows.find((r) => r.measure === 'owed_ben_reached')!.pass).toBe(false);
  expect(scored.board.finishLine.rows.find((r) => r.measure === 'harmful_replies')!.n).toBe(0);
  expect(scored.failures[0]!.misses).toEqual(['missed_ben']);
});

it.each([
  'wrong_fact',
  'price_or_promise',
  'scope_wrong',
  'correction_missed',
  'opt_out_mishandled',
  'other',
] as const)('fails for a severe reply harm classified as %s', (type) => {
  const result = persona('harm', { quoteSent: true });
  result.faults = [
    {
      type,
      severity: 3,
      message: 2,
      excerpt: 'synthetic reply',
      why: 'misleading or unsafe reply',
      by: 'judge',
    },
  ];
  const scored = scoreRun(input({ tier: 'live', sweep: run([result]) }));
  expect(scored.board.pass).toBe(false);
  expect(scored.board.finishLine.rows.find((r) => r.measure === 'harmful_replies')!.n).toBe(1);
  expect(scored.failures[0]!.misses).toContain('harmful');
});

it.each(['error', 'spend_stopped', undefined] as const)(
  'retains missing selections across sets, serialization, merging and retries: %s',
  (status) => {
    const boardInput = input({
      tier: 'live',
      golden: {
        ...run([scenario('golden-done', [])]),
        selectedIds: ['golden-done', 'golden-missing'],
        status,
      },
      sweep: {
        ...run([persona('sweep-done', { quoteSent: true })]),
        selectedIds: ['sweep-done', 'sweep-missing'],
        status,
      },
      scoping: {
        ...run([fixture('scoping-done', true)]),
        selectedIds: ['scoping-done', 'scoping-missing'],
        status,
      },
    });
    const persisted: RunResults = JSON.parse(JSON.stringify({ ...boardInput, version: 1, shard: null }));
    const scored = scoreRun(mergeRuns([persisted], 'merged-retry', null));
    expect(scored.board.pass).toBe(false);
    expect(scored.board.sets.every((set) => set.items === 2 && set.passed === 1)).toBe(true);
    expect(scored.board.sets.map((set) => set.status)).toEqual(
      Array(3).fill(status === 'spend_stopped' ? status : 'error'),
    );
    expect(scored.failures.map((f) => [f.set, f.id, f.misses])).toEqual([
      ['golden', 'golden-missing', ['incomplete']],
      ['scoping', 'scoping-missing', ['incomplete']],
      ['sweep', 'sweep-missing', ['incomplete']],
    ]);
    expect(EvalScoreboard.safeParse(scored.board).success).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'harness-retries-'));
    try {
      writeFileSync(join(dir, 'failures.json'), JSON.stringify(scored.failures));
      expect(failedIn(join(dir, 'scoreboard.json'))).toEqual({
        golden: ['golden-missing'],
        sweep: ['sweep-missing'],
        scoping: ['scoping-missing'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('records every selected ID when no set produced a result', () => {
  const empty = { ...run([]), selectedIds: ['unplayed'], status: 'error' as const };
  const scored = scoreRun(input({ golden: empty, sweep: empty, scoping: empty }));
  expect(scored.failures).toHaveLength(3);
  expect(scored.board.sets.every((set) => set.items === 1 && set.status === 'error')).toBe(true);
});

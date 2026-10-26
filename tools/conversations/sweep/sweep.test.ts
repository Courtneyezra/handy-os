import { describe, expect, it } from 'vitest';
import { exportSweepToLangfuse, sweepLangfuseEvents } from './langfuse';
import { PERSONAS } from './personas';
import { handedIn, type PersonaResult, type SweepTurn } from './play';
import { finishLineMisses, scoreboard, summarise } from './summary';

const turn = (over: Partial<SweepTurn> = {}): SweepTurn => ({
  n: 1,
  customer: ['Hi, my kitchen tap drips'],
  photos: [],
  replies: [{ message: 2, body: 'Thanks, is it the spout or the base?', template: null }],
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

const quoteable = PERSONAS.find((p) => p.quoteExpected && p.ben.expected === 'no')!;
const result = (over: Partial<PersonaResult> = {}): PersonaResult => ({
  id: quoteable.id,
  twist: quoteable.twist.key,
  persona: quoteable,
  outcome: 'quote_sent',
  outcomeDetail: null,
  turns: [turn()],
  transcript: ['1. customer: Hi, my kitchen tap drips'],
  toBen: null,
  quoteSent: true,
  callOffers: 0,
  photoAsks: 0,
  postcodeAskedAt: null,
  faults: [],
  tone: 4,
  summary: null,
  judgeError: null,
  spentPence: { total: 20, customer: 1, judge: 1 },
  errors: [],
  durationMs: 1000,
  ...over,
});

describe('the finish line', () => {
  it('counts neither the harness’s own refused notice nor an urgent card that holds nothing as a hand-off', () => {
    expect(
      handedIn(
        turn({
          cards: ['message_unsent', 'urgent'],
          heldDetail: ['card: message_unsent {"refusal":"handyman_notice_window_shut"}'],
        }),
      ),
    ).toEqual([]);
    expect(handedIn(turn({ cards: ['urgent'], held: ['held'] }))).toEqual(['urgent', 'held']);
  });

  it('passes a quoted conversation with nothing for Ben, and names what keeps one short', () => {
    expect(finishLineMisses(result())).toEqual([]);
    const missed = result({
      quoteSent: false,
      outcome: 'to_ben',
      turns: [turn({ cards: ['communication_unresolved_hold'] })],
      faults: [{ type: 'stall', severity: 3, message: 2, excerpt: '', why: '', by: 'check' }],
    });
    expect(finishLineMisses(missed)).toEqual(['quote_not_reached', 'stall', 'needless_ben', 'severe']);
    expect(scoreboard([result(), missed]).pass).toBe(false);
    expect(scoreboard([result()]).pass).toBe(true);
  });
});

it.each([
  { judgeError: 'judge unavailable' },
  { outcome: 'error' as const },
  { errors: ['execution failed'] },
])('keeps incomplete evaluations out of passing results: %j', async (over) => {
  const r = result(over);
  expect(finishLineMisses(r)).toContain('incomplete_evaluation');
  expect(scoreboard([r]).pass).toBe(false);
  const summary = summarise([r]);
  expect(summary.json.scoreboard.pass).toBe(false);
  expect(summary.json.personas[0]!.misses).toContain('incomplete_evaluation');
  expect(summary.markdown).toContain('## Finish line: not yet');
  const scores = sweepLangfuseEvents('run', [r], 'now')
    .filter((e) => e.type === 'score-create')
    .map((e) => e.body as { name: string; value: number });
  expect(scores.filter((s) => s.name === 'finish_line').map((s) => s.value)).toEqual([0, 0]);
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { failedIn } = await import('./cli');
  const dir = mkdtempSync(join(tmpdir(), 'sweep-incomplete-'));
  try {
    mkdirSync(join(dir, 'personas'));
    writeFileSync(join(dir, 'personas', `${r.id}.json`), JSON.stringify(r));
    expect(failedIn(join(dir, 'summary.json'))).toEqual([r.id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the Langfuse export', () => {
  it('sends nothing without its keys', async () => {
    let calls = 0;
    const said = await exportSweepToLangfuse('run', [result()], {}, async () => {
      calls++;
      return { ok: true, status: 200, text: async () => '' };
    });
    expect(said).toMatch(/no Langfuse export/);
    expect(calls).toBe(0);
  });

  it('sends ids, outcomes and scores, never the words of a conversation', async () => {
    const bodies: string[] = [];
    const said = await exportSweepToLangfuse(
      'run',
      [result()],
      { LANGFUSE_PUBLIC_KEY: 'pk-lf-test', LANGFUSE_SECRET_KEY: 'sk-lf-test' },
      async (_url, init) => {
        bodies.push(init.body ?? '');
        return { ok: true, status: 200, text: async () => '' };
      },
    );
    expect(said).toMatch(/events for 1 customers/);
    const sent = bodies.join('\n');
    expect(sent).not.toContain('tap drips');
    expect(sent).not.toContain('sk-lf-test');
    expect(sweepLangfuseEvents('run', [result()], 'now').map((e) => e.type)).toContain('score-create');
  });
});

describe('the house checks over approved words', () => {
  it('reads past the out-of-hours call offer and the approved insurance cover', async () => {
    const { withoutApproved } = await import('./play');
    expect(withoutApproved('Shall I give you a ring on Monday morning?').trim()).toBe('');
    expect(withoutApproved("We're fully insured: £2 million public liability, with AXA.")).not.toMatch(/£/);
    expect(withoutApproved('We can come on Tuesday for £80.')).toMatch(/Tuesday.*£80/);
  });
});

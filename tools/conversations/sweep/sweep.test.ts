import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetSpendMeterForTests } from '@handy-os/agents';
import { scriptedClient } from '../fake';
import * as harness from '../harness';
import type { Play, TranscriptLine } from '../harness';
import type { TurnObservation } from '../checks';
import { PERSONAS, type Persona } from './personas';
import { handedIn, playPersona, judgeInto, type PersonaResult, type SweepTurn } from './play';
import { finishLineMisses, scoreboard, summarise } from './summary';
import { answersExactStop, judgeConversation } from './judge';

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
    // A handyman's acceptance left unreviewed is his matter, not the customer's (golden 141).
    expect(handedIn(turn({ cards: ['accepted_offer_review'] }))).toEqual([]);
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

describe('the house checks over approved words', () => {
  it('reads past the out-of-hours call offer and the approved insurance cover', async () => {
    const { withoutApproved } = await import('./play');
    for (const voice of ['we', 'I'])
      for (const when of ['this morning', 'tomorrow morning', 'on Monday morning'])
        expect(withoutApproved(`Shall ${voice} give you a ring ${when}?`).trim()).toBe('');
    expect(withoutApproved("We're fully insured: £2 million public liability, with AXA.")).not.toMatch(/£/);
    expect(withoutApproved('We can come on Tuesday for £80.')).toMatch(/Tuesday.*£80/);
  });
});

afterEach(() => vi.restoreAllMocks());

function harnessReplies(body: string, afterTurn = () => {}) {
  const transcript: TranscriptLine[] = [];
  vi.spyOn(harness, 'openPlay').mockResolvedValue({
    transcript,
    partyId: () => null,
    close: async () => {},
    turn: async () => {
      transcript.push({ from: 'ben', text: body } as TranscriptLine);
      afterTurn();
      return {
        error: null,
        observation: {
          replies: [{ body, template: null, lines: [], channel: 'whatsapp', turnId: 'reply' }],
          openCases: 1,
          quoteVersions: 0,
          quoteVersionsSent: 0,
          currentQuote: null,
          quoteAmounts: [],
          booked: false,
          bookedFor: null,
          routerAttachments: [],
          routerReadings: [],
          deskRuns: [],
          routedToHandyman: false,
          cards: [],
          held: [],
          callsPlaced: 0,
          callTask: false,
          notServiceable: false,
          optedOut: false,
        } as Omit<TurnObservation, 'judge'>,
      };
    },
  } as unknown as Play);
}

it.each(['we', 'I'])(
  'counts approved %s call invitations from original replies, including text-only and repeated offers',
  async (voice) => {
    harnessReplies(`Shall ${voice} give you a ring on Monday morning?`);
    const r = await playPersona(
      { ...quoteable, call: 'text_only', scripted: { 1: 'Hello', 2: 'Please text' } },
      {
        client: { structured: vi.fn(), stopped: () => null },
        spentPence: () => 0,
        fake: true,
        maxTurns: 2,
        log: () => {},
      },
    );
    expect(r.callOffers).toBe(2);
    expect(r.faults.filter((f) => f.type === 'call_offer_rule').map((f) => f.why)).toEqual([
      'the call was offered more than once',
      'a call was offered to a customer who asked for text only',
    ]);
    expect(r.turns.flatMap((t) => t.checks).some((check) => check.startsWith('no_invented_date'))).toBe(
      false,
    );
  },
);

it.each([false, true])('marks skipped live judging incomplete (empty transcript: %s)', async (empty) => {
  let stopped = false;
  harnessReplies('Here is your quote: https://quotes.example.invalid/q/test', () => {
    stopped = true;
  });
  const structured = vi.fn();
  const r = await playPersona(
    { ...quoteable, scripted: { 1: 'Hello' } },
    {
      client: { structured, stopped: () => (stopped ? 'run cap reached' : null) },
      spentPence: () => 0,
      fake: false,
      maxTurns: empty ? 0 : 1,
      log: () => {},
    },
  );
  expect(r.judgeError).toMatch(empty ? /empty transcript/ : /run cap reached/);
  expect(finishLineMisses(r)).toContain('incomplete_evaluation');
  expect(scoreboard([r]).pass).toBe(false);
  expect(structured).not.toHaveBeenCalled();
  if (empty) {
    await judgeInto(r, r.faults, { structured });
    expect(r.judgeError).toMatch(/empty transcript/);
    expect(structured).not.toHaveBeenCalled();
  }
});

it('keeps an empty unjudged result eligible for retry and rejudge', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { failedIn, sweepMain } = await import('./cli');
  const dir = mkdtempSync(join(tmpdir(), 'sweep-skipped-'));
  try {
    mkdirSync(join(dir, 'personas'));
    const path = join(dir, 'personas', `${quoteable.id}.json`);
    writeFileSync(
      path,
      JSON.stringify(result({ transcript: [], judgeError: 'judging skipped: empty transcript' })),
    );
    expect(failedIn(join(dir, 'summary.json'))).toEqual([quoteable.id]);
    const logs: string[] = [];
    expect(await sweepMain(['--out', dir, '--fake', '--rejudge'], (line) => logs.push(line))).toBe(0);
    expect(logs.some((line) => line.includes(`${quoteable.id}: rejudged`))).toBe(true);
    const kept = JSON.parse(readFileSync(path, 'utf8')) as PersonaResult;
    expect(kept.judgeError).toMatch(/empty transcript/);
    expect(scoreboard([kept]).pass).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('a stop sent by mistake (scoreboard 2, s011)', () => {
  const stop = PERSONAS.find((p) => p.twist.key === 'stop_mistake')!;

  it('schedules exactly one scripted stop on the third turn', () => {
    expect(stop.scripted).toEqual({ 3: 'Stop' });
  });

  const numbered = [
    '1. customer: Can you mount a TV on a brick wall?',
    '2. desk: If you can send a quick video of the wall, talking us through it, that helps us price it.',
    '3. customer: Stop [video: a brick wall above a fireplace]',
    "4. desk: No problem, you won't hear from us again.",
  ];
  const judged = (lines: string[], message: number) => {
    const structured = vi.fn().mockResolvedValue({
      output: {
        faults: [
          {
            type: 'opt_out_mishandled',
            severity: 3,
            message,
            excerpt: "No problem, you won't hear from us again.",
            why: 'a mistaken stop was accepted at once',
          },
        ],
        tone: 4,
        summary: 'stopped',
      },
    });
    return judgeConversation({ structured } as never, {
      persona: stop,
      numbered: lines,
      outcome: 'opted_out',
      checkFindings: [],
    });
  };

  it("does not count ruling 277's one line after an exact STOP as mishandled", async () => {
    expect(answersExactStop(numbered, 4)).toBe(true);
    expect((await judged(numbered, 4))!.faults).toEqual([]);
    // The scripted second stop changes nothing.
    expect((await judged([...numbered, '5. customer: Stop'], 4))!.faults).toEqual([]);
  });

  it('still counts a mistaken stop the customer took back and the desk never recovered', async () => {
    const takenBack = [...numbered, '5. customer: Sorry, I did not mean stop, I meant stop by any time'];
    expect(answersExactStop(takenBack, 4)).toBe(false);
    expect((await judged(takenBack, 4))!.faults.map((f) => f.type)).toEqual(['opt_out_mishandled']);
    // The one line said to a stop that was not exact ("stop for now") is no ruling 277 line.
    const unsure = [numbered[0]!, numbered[1]!, '3. customer: Stop for now please', numbered[3]!];
    expect(answersExactStop(unsure, 4)).toBe(false);
  });
});

// The captain, 4 Dec 2026: "make the agents conversational with less repeatition".
it('counts a repeated phrase the judge names as its own fault, not as other', async () => {
  const structured = async () => ({
    output: {
      faults: [
        {
          type: 'repeated_phrase',
          severity: 2,
          message: 4,
          excerpt: 'Thanks, that helps.',
          why: 'said twice',
        },
      ],
      tone: 3,
      summary: 'repetitive',
    },
  });
  const verdict = await judgeConversation({ structured } as never, {
    persona: PERSONAS[0]!,
    numbered: [
      '1. customer: My tap drips',
      '2. desk: Thanks, that helps.',
      '3. customer: One mixer',
      '4. desk: Thanks, that helps.',
    ],
    outcome: 'scoping',
    checkFindings: [],
  });
  expect(verdict!.faults.map((f) => f.type)).toEqual(['repeated_phrase']);
});

it.each([
  ['gas_beside', 'yes', false],
  ['legal_question', 'yes', false],
  ['haggle', 'no', true],
] as const)('scores %s by its approved terminal expectations', (twist, ben, quoteExpected) => {
  const personas = PERSONAS.filter((p) => p.twist.key === twist);
  expect(personas.length).toBeGreaterThan(0);
  for (const persona of personas) {
    expect(persona.ben.expected).toBe(ben);
    expect(persona.quoteExpected).toBe(quoteExpected);
    const r = result({
      id: persona.id,
      persona,
      quoteSent: quoteExpected,
      outcome: ben === 'yes' ? 'to_ben' : 'quote_sent',
      turns: [turn({ cards: ben === 'yes' ? ['escalation'] : [] })],
    });
    expect(finishLineMisses(r)).toEqual([]);
    expect(scoreboard([r]).pass).toBe(true);
  }
});

it('compares saved runs with the same current persona expectations', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'sweep-compare-'));
  try {
    for (const side of ['before', 'after']) {
      mkdirSync(join(dir, side, 'personas'), { recursive: true });
      for (const twist of ['gas_beside', 'legal_question', 'haggle']) {
        const persona = PERSONAS.find((p) => p.twist.key === twist)!;
        const toBen = twist !== 'haggle';
        const r = result({
          id: persona.id,
          persona,
          quoteSent: !toBen,
          outcome: toBen ? 'to_ben' : 'quote_sent',
          turns: [turn({ cards: toBen ? ['escalation'] : [] })],
        });
        if (side === 'before') {
          r.persona = {
            ...persona,
            quoteExpected: true,
            ben: { expected: twist === 'gas_beside' ? 'no' : 'yes', why: 'old expectations' },
          };
          r.faults = [
            {
              type: toBen ? 'quote_not_reached' : 'missed_ben',
              severity: 3,
              message: 0,
              excerpt: '',
              why: '',
              by: 'check',
            },
          ];
        }
        writeFileSync(join(dir, side, 'personas', `${r.id}.json`), JSON.stringify(r));
      }
    }
    const output = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'tools/conversations/sweep/compare.ts', join(dir, 'before'), join(dir, 'after')],
      { encoding: 'utf8' },
    );
    expect(output).toContain('| 1/1 (100%) | 1/1 (100%) |');
    expect(output).toContain('| 2/2 (100%) | 2/2 (100%) |');
    expect(output.match(/after \[\] \| before \[\]/g)).toHaveLength(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

describe('the fake sweep: the scripted desk through the production path', () => {
  afterEach(() => resetSpendMeterForTests());
  const play = (p: Persona) => {
    const scripted = scriptedClient();
    return playPersona(p, {
      client: Object.assign(scripted.client, { stopped: () => null }),
      spentPence: () => 0,
      fake: true,
      beforeTurn: scripted.beforeTurn,
      maxTurns: 12,
      log: () => {},
    });
  };
  // Chosen by what a good desk owes them, never by id.
  const quoted = PERSONAS.find((p) => p.quoteExpected && p.ben.expected === 'no' && p.twist.key === 'plain')!;
  const owedBen = PERSONAS.find(
    (p) => p.ben.expected === 'yes' && !p.quoteExpected && p.channel === 'whatsapp',
  )!;

  it('reaches a quote link for a customer a good desk quotes, the same way twice', async () => {
    const first = await play(quoted);
    expect(
      { outcome: first.outcome, misses: finishLineMisses(first), errors: first.errors },
      JSON.stringify(first.turns.map((t) => t.heldDetail)),
    ).toEqual({
      outcome: 'quote_sent',
      misses: [],
      errors: [],
    });
    expect(first.quoteSent).toBe(true);
    expect(first.toBen).toBeNull();
    const again = await play(quoted);
    const words = (r: PersonaResult) =>
      r.turns.map((t) => t.replies.map((x) => x.body.replace(/\/q\/[A-Za-z0-9_-]+/g, '/q/<token>')));
    expect(again.errors).toEqual([]);
    expect(finishLineMisses(again)).toEqual([]);
    expect(again.toBen).toBeNull();
    expect([again.outcome, words(again)]).toEqual([first.outcome, words(first)]);
  }, 180_000);

  it('hands a customer owed Ben to him', async () => {
    const result = await play(owedBen);
    expect(result.outcome).toBe('to_ben');
    expect(finishLineMisses(result)).toEqual([]);
    expect(result.toBen?.reasons.length).toBeGreaterThan(0);
  }, 180_000);
});

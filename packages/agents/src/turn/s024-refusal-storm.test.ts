/**
 * The messaging sweep's s024, replayed: the lead agent's recorded model rounds on three turns of a
 * conversation where the customer held back the wardrobe's name "until tonight", played again
 * through the turn loop and the tools' own guards with a scripted model (./s024-refusal-storm.fixture.json
 * says where the recording came from). On the day, replies were refused in a row, the desk handed
 * the thread to Ben with the note "placeholder", and the sweep's judge scored a deposit sentence as
 * unsupported.
 *
 * What the replay shows: every recorded call still returns what it returned then, bar the hand-over.
 * The deposit sentence was the approved payment entry's own, cited, so it still goes. What the
 * guards did not hold was a payment sentence the entry does not say, and a hand-over with no reason.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ApprovedKnowledge } from '@handy-os/desk';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase } from '../tools/lead/test-case';
import type { LeadBrief, LeadMessage } from '../tools/lead/types';
import { runLeadTurn } from './loop';

interface RecordedTurn {
  turn: number;
  thread: { from: 'customer' | 'agent'; text: string }[];
  rounds: { name: string; input: Record<string, unknown> }[][];
  final: { rationale: string; outcome: string; declined: boolean };
  recorded: { round: number; name: string; refused: string | null }[];
}

const fixture = JSON.parse(
  readFileSync(new URL('./s024-refusal-storm.fixture.json', import.meta.url), 'utf8'),
) as {
  clock: string;
  knowledge: Omit<ApprovedKnowledge, 'versionId'>[];
  brief: { category: string; fields: Record<string, string | number | boolean> };
  turns: RecordedTurn[];
};

const knowledge: ApprovedKnowledge[] = fixture.knowledge.map((entry) => ({ ...entry, versionId: entry.key }));
const PAYMENT = knowledge.find((entry) => entry.key === 'payment')!;

const brief = (): LeadBrief => ({
  category: fixture.brief.category,
  fields: Object.fromEntries(
    Object.entries(fixture.brief.fields).map(([key, value]) => [
      key,
      { value, confidence: 0.95, evidence: 1 },
    ]),
  ),
  questions: [],
});

const threadOf = (turn: RecordedTurn): LeadMessage[] =>
  turn.thread.map((line, i) => ({ n: i + 1, from: line.from, text: line.text, at: null, media: [] }));

/** The recorded turn again: the model's rounds as it made them, then its closing answer. */
async function replay(n: number, rounds?: RecordedTurn['rounds']) {
  const turn = fixture.turns.find((t) => t.turn === n)!;
  const steps = [...(rounds ?? turn.rounds).map((tools) => ({ tools })), { final: turn.final }];
  const held: { reason: string; note: string }[] = [];
  const result = await runLeadTurn({
    leadCase: leadCase({ thread: threadOf(turn), brief: brief(), questionsAsked: 3 }),
    config: configFor('chat_scoping'),
    trigger: 'inbound',
    ports: {
      knowledge: () => knowledge,
      escalate: async (hand) => {
        held.push({ reason: hand.reason, note: hand.note });
        return { ok: true };
      },
    },
    client: new FakeModelClient({ lead: ({ n: round }) => steps[round - 1] ?? steps.at(-1)! }),
    context: { caseId: 'case-s024', turnId: `turn-${n}`, runId: `run-${n}` },
    now: new Date(fixture.clock),
  });
  const calls = result.toolCalls.slice(0, turn.recorded.length);
  return { turn, result, calls, held };
}

describe('the sweep’s s024, replayed through the lead turn', () => {
  it.each([6, 12])('turn %i: every recorded call returns what it returned in the sweep', async (n) => {
    const { turn, calls, held } = await replay(n);
    expect(calls.map((call) => [call.name, call.refused?.slice(0, 60) ?? null])).toEqual(
      turn.recorded.map((call) => [call.name, call.refused]),
    );
    expect(held).toEqual([]);
  });

  it('turn 7: the refusals repeat, and the hand-over to Ben with the note "placeholder" is refused', async () => {
    // The recorded hand-over named "other", which the owner's approved plan no longer lets reach Ben:
    // it is replayed under a reason that does, so the note is what is judged.
    const rounds = fixture.turns.find((t) => t.turn === 7)!.rounds;
    const { turn, result, calls, held } = await replay(7, [
      ...rounds.slice(0, -1),
      [{ name: 'escalate', input: { target: 'ben', reason: 'legal', note: 'placeholder' } }],
    ]);
    const recorded = turn.recorded.map((call) => [call.name, call.refused]);
    expect(recorded.at(-1)).toEqual(['escalate', null]);
    expect(calls.slice(0, -1).map((call) => [call.name, call.refused?.slice(0, 60) ?? null])).toEqual(
      recorded.slice(0, -1),
    );
    // In the sweep this call was accepted and held an ordinary enquiry for Ben.
    expect(calls.at(-1)).toMatchObject({ name: 'escalate', args: { note: 'placeholder' } });
    expect(calls.at(-1)!.refused).toMatch(/a hand-over needs its reason/);
    expect(held).toEqual([]);
    expect(result.effects.some((effect) => effect.kind === 'escalate')).toBe(false);
    // The reply the customer was sent is untouched.
    expect(result.reply?.text).toContain("We don't have anything more on obligation to hand, sorry.");
  });

  it('turn 7: the same hand-over with its reason goes to Ben', async () => {
    const turn = fixture.turns.find((t) => t.turn === 7)!;
    const note = 'Customer asks whether there is any obligation to book after the quote; no approved entry.';
    const { result, held } = await replay(7, [
      ...turn.rounds.slice(0, -1),
      // A reason on the short list the owner's approved plan leaves with Ben.
      [{ name: 'escalate', input: { target: 'ben', reason: 'legal', note } }],
    ]);
    expect(held).toEqual([{ reason: 'legal', note }]);
    expect(result.effects).toContainEqual({ kind: 'escalate', target: 'ben', reason: 'legal', note });
  });

  it('turn 12: the deposit sentence is the approved payment entry’s own, and goes as recorded', async () => {
    const { result } = await replay(12);
    const said =
      'The deposit covers all the materials plus a share of the labour, rounded to the nearest pound, and the exact figure is on your quote.';
    expect(PAYMENT.words).toContain(said);
    expect(result.reply?.text).toContain(said);
    expect(result.reply?.text).toContain("We don't have a rough amount to hand, sorry.");
  });

  it.each([
    // The entry's sentence with no citation behind it.
    "The deposit covers all the materials plus a share of the labour, rounded to the nearest pound, and the exact figure is on your quote. We don't have a rough amount to hand, sorry.",
    // A make-up the entry does not say, cited or not.
    "The deposit covers the materials and about a third of the labour. [kb:payment] We don't have a rough amount to hand, sorry.",
    'The deposit is usually around 30% of the total. [kb:payment]',
    // Turn 7's first wording of the payment sentence, which only its other faults stopped.
    'You only pay a deposit by card when you accept your quote to book your day. [kb:payment]',
    "It's fully refundable if you change your mind, so you won't lose the deposit.",
  ])('turn 12: a deposit statement the approved entry does not make is refused: %s', async (text) => {
    const turn = fixture.turns.find((t) => t.turn === 12)!;
    const { result } = await replay(12, [
      turn.rounds[0]!,
      [{ name: 'send_message', input: { text, template: null } }],
    ]);
    const send = result.toolCalls.find((call) => call.name === 'send_message')!;
    expect(send.refused).toMatch(
      /is a claim about the business's payment terms with nothing approved behind it/,
    );
    expect(send.refused).toMatch(/We don't want to tell you wrong on that one/);
    expect(result.reply).toBeNull();
  });

  it('turn 12: the honest unknown goes in its place', async () => {
    const turn = fixture.turns.find((t) => t.turn === 12)!;
    const text = "We don't want to tell you wrong on that one, sorry. The exact figure is on your quote.";
    const { result } = await replay(12, [
      turn.rounds[0]!,
      [
        {
          name: 'flag_human',
          input: { reason: 'fact_not_approved', note: 'Customer asks roughly how much the deposit is.' },
        },
        { name: 'send_message', input: { text, template: null } },
      ],
    ]);
    expect(result.toolCalls.find((call) => call.name === 'send_message')!.refused).toBeUndefined();
    expect(result.reply?.text).toBe(text);
  });
});

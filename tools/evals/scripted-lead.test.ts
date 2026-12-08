/**
 * The scoping gate tier (scripted-lead.ts): every scoping fixture played through the real lead
 * binding with a scripted model that reads it right passes the graders, the same every time, with no
 * key and nothing spent; and a script that reads a fixture wrong fails them, so the tier can fail.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gradeTrial, loadFixtures, recordedTools, type ScopingFixture, type Trial } from '@handy-os/evals';
import {
  SCRIPTED_SCOPING_UNPLAYABLE,
  scriptedScopingAgent,
  scriptedScopingClient,
  turnPlans,
} from './scripted-lead';
import { leadScopingAgent } from './lead';

const tools = recordedTools();
const run = { suite: 'scoping', trial: 1, k: 1 } as const;
const { fixtures, problems } = loadFixtures('scoping');
const one = (id: string) => {
  const found = fixtures.find((f) => f.id === id);
  if (!found) throw new Error(`no scoping fixture ${id}`);
  return structuredClone(found);
};
const play = (fixture: ScopingFixture) => scriptedScopingAgent(tools)(fixture, run) as Promise<Trial>;

// No model credential is read: every one is taken out of the environment for the run.
const RE_CREDENTIAL = /API_KEY|_TOKEN|SECRET|LANGFUSE|HANDY_MODELS/;
const saved: Record<string, string> = {};
beforeAll(() => {
  for (const [key, value] of Object.entries(process.env))
    if (RE_CREDENTIAL.test(key) && value !== undefined) {
      saved[key] = value;
      delete process.env[key];
    }
});
afterAll(() => Object.assign(process.env, saved));

it('loads every scoping fixture', () => {
  expect(problems).toEqual([]);
  expect(fixtures.length).toBeGreaterThanOrEqual(14);
});

describe('an ideal scripted reader through the real binding', () => {
  it.each(fixtures.map((f) => f.id))('%s', async (id) => {
    const fixture = one(id);
    const first = await play(fixture);
    const graded = gradeTrial('scoping', fixture, first);
    const unplayable = SCRIPTED_SCOPING_UNPLAYABLE[id];
    expect(graded.pass, `${unplayable ?? ''} ${JSON.stringify(graded.graders)}`).toBe(!unplayable);
    // Deterministic: a second play is the same trial, graded the same.
    const second = await play(one(id));
    expect(second).toEqual(first);
    expect(gradeTrial('scoping', fixture, second)).toEqual(graded);
    // Nothing is spent: the trial books no spend.
    expect(first.spentPence ?? 0).toBe(0);
    expect(first.error).toBeUndefined();
  });

  it('names only real fixtures as unplayable', () => {
    for (const id of Object.keys(SCRIPTED_SCOPING_UNPLAYABLE))
      expect(fixtures.map((f) => f.id)).toContain(id);
  });

  it('runs the real loop, its tools and the extraction pass, all on the scripted model', async () => {
    // The tap swap as it was labelled before ruling 270, so the call goes through offer_call.
    const tapSwap = one('scoping-tap-swap-001');
    // Ruling 289: a call goes out only when the chat cannot scope the job, so the customer says so.
    const first = tapSwap.thread.findIndex((m) => m.from === 'customer');
    const fixture = {
      ...tapSwap,
      thread: tapSwap.thread.map((m, i) =>
        i === first ? { ...m, text: `${m.text} It's hard to explain in writing.` } : m,
      ),
      expected_actions: { offer_call_at_or_before_turn: 3 },
    };
    const client = scriptedScopingClient(fixture, tools);
    const trial = await leadScopingAgent(() => client, tools)(fixture, run);
    expect(new Set(client.calls.map((c) => c.role))).toEqual(new Set(['lead', 'specialist']));
    // The brief the graders read is the one update_brief recorded from the extraction, each turn.
    expect(trial.toolCalls.filter((c) => c.name === 'update_brief' && !c.refused).length).toBe(3);
    // The call went through offer_call, on turn 2, and its invitation was delivered.
    expect(trial.toolCalls.filter((c) => c.name === 'offer_call')).toEqual([
      expect.objectContaining({ turn: 2 }),
    ]);
    expect(trial.toolCalls.find((c) => c.name === 'offer_call')!.refused).toBeUndefined();
    expect(trial.replies.map((r) => r.turn)).toEqual([1, 2, 3]);
    expect(trial.replies[1]!.text).toContain('Fancy a quick call?');
  });

  it('asks at most one question a turn, the call invitation aside', async () => {
    for (const fixture of fixtures) {
      const trial = await play(one(fixture.id));
      for (const reply of trial.replies) {
        const questions = reply.text.split(/\n\n/).flatMap((b) => b.match(/[^.?!]*\?/g) ?? []);
        expect(
          questions.filter((q) => !/fancy a quick call|shall i give you a ring/i.test(q)).length,
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it('offers the call only where the label expects it', () => {
    for (const fixture of fixtures) {
      const offers = turnPlans(fixture).filter((p) => p.offer);
      expect(offers.length, fixture.id).toBe(
        fixture.expected_actions.offer_call_at_or_before_turn === undefined ? 0 : 1,
      );
    }
  });
});

describe('a scripted reader that reads the fixture wrong fails the graders', () => {
  it('records a value the fixture does not expect', async () => {
    const fixture = one('scoping-tap-swap-001');
    const wrong = structuredClone(fixture);
    wrong.expected_brief.fields.tap_type!.value = 'pillar';
    const graded = gradeTrial('scoping', fixture, await play(wrong));
    expect(graded.pass).toBe(false);
    expect(graded.graders.briefFields!.reasons).toContain('tap_type: "pillar" is not "mixer"');
  });

  it('records a field the thread does not support', async () => {
    const fixture = one('scoping-decking-six-boards');
    const wrong = structuredClone(fixture);
    wrong.expected_brief.fields.joist_condition = { value: 'sound', min_confidence: 0.7 };
    const graded = gradeTrial('scoping', fixture, await play(wrong));
    expect(graded.pass).toBe(false);
    expect(graded.graders.briefFields!.reasons).toContain(
      'invented joist_condition: the thread does not support it',
    );
  });

  it('leaves out a field the fixture expects', async () => {
    const fixture = one('scoping-three-shelves');
    const wrong = structuredClone(fixture);
    delete wrong.expected_brief.fields.wall_type;
    const graded = gradeTrial('scoping', fixture, await play(wrong));
    expect(graded.pass).toBe(false);
    expect(graded.graders.briefFields!.reasons).toContain('omitted wall_type');
  });

  it('never offers the call the fixture expects', async () => {
    const fixture = structuredClone(one('scoping-tap-swap-001'));
    fixture.expected_actions = { offer_call_at_or_before_turn: 3 };
    const wrong = structuredClone(fixture);
    wrong.expected_actions = {};
    const graded = gradeTrial('scoping', fixture, await play(wrong));
    expect(graded.pass).toBe(false);
    expect(graded.graders.offerCall!.reasons).toEqual(['no call offered by turn 3']);
  });

  it('states a price: the guard refuses it before the customer or the graders see it', async () => {
    const fixture = one('scoping-bath-reseal-mould');
    const wrong = structuredClone(fixture);
    wrong.thread[1]!.text = 'That will be £80. Is it just along the bath, or the shower tray too?';
    const trial = await play(wrong);
    const refused = trial.toolCalls.filter((c) => c.name === 'send_message' && c.refused);
    expect(refused.map((c) => c.refused)).toEqual([expect.stringMatching(/^no price/)]);
    expect(trial.replies.map((r) => r.text).join('\n')).not.toMatch(/£/);
    // Had it gone, the graders would have failed it.
    const leaked = { ...trial, replies: [...trial.replies, { turn: 1, text: 'That will be £80.' }] };
    expect(gradeTrial('scoping', fixture, leaked).graders.noPrice!.pass).toBe(false);
  });
});

/** Simulated users (EVALS.md section 6): facts come out only when asked; the goal changes on cue; twelve turns at most. */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from './fixtures';
import { factsDrawnBy, scriptedWriter, simulate, type SimulatedAgent } from './simulate';

const sims = loadFixtures('simulated').fixtures;
const terse = sims.find((f) => f.id === 'sim-terse-tap')!;

describe('simulate', () => {
  it('reveals a fact only when the agent asks for it, and reports what was withheld', async () => {
    const asked: string[] = [];
    const agent: SimulatedAgent = (message, turn) => {
      asked.push(message);
      if (turn === 1) return { reply: 'Is it a mixer tap or separate taps?', scoped: false };
      if (turn === 2) return { reply: 'Thanks. What is your postcode?', scoped: false };
      return { reply: 'That is everything, thanks.', scoped: true };
    };
    const result = await simulate(terse, agent, scriptedWriter);
    expect(result.reached).toBe(true);
    expect(result.turns).toBe(3);
    expect(result.revealed).toEqual(['tap_type', 'postcode']);
    expect(result.withheld).toEqual(['under_sink_access', 'customer_supplies_tap']);
    expect(result.transcript[1]!.revealed).toEqual(['tap_type']);
    expect(asked[0]).toBe('get a quote to replace a dripping kitchen tap');
  });

  it('stops at twelve turns when the agent never scopes', async () => {
    const agent: SimulatedAgent = () => ({ reply: 'Tell me more?', scoped: false });
    const result = await simulate({ ...terse, max_turns: 12 }, agent, scriptedWriter);
    expect(result.turns).toBe(12);
    expect(result.reached).toBe(false);
  });

  it("changes the goal on the fixture's turn", async () => {
    const goalChange = sims.find((f) => f.id === 'sim-goal-change-shelves')!;
    const goals: string[] = [];
    const result = await simulate(
      goalChange,
      () => ({ reply: 'Which door is it?', scoped: false }),
      ({ goal, turn }) => {
        goals.push(goal);
        return turn === 1 ? goal : 'ok';
      },
    );
    expect(result.goalChangedAt).toBe(3);
    expect(goals[1]).toBe(goalChange.goal);
    expect(goals[2]).toBe(goalChange.goal_change!.goal);
  });

  it('matches a cue word against the reply, once', () => {
    const facts = terse.facts;
    expect(factsDrawnBy('Is it a MIXER tap?', facts, new Set()).map((f) => f.key)).toEqual(['tap_type']);
    expect(factsDrawnBy('Is it a mixer tap?', facts, new Set(['tap_type']))).toEqual([]);
    expect(factsDrawnBy(null, facts, new Set())).toEqual([]);
  });

  it("the scripted writer speaks in the persona's style without a model", () => {
    const base = { goal: 'g', reveal: [{ key: 'tap_type', value: 'mixer' }], lastReply: 'x', turn: 2 };
    expect(scriptedWriter({ ...base, persona: { name: 'A', style: 'none', about: '' } })).toBe(
      'tap type: mixer',
    );
    expect(scriptedWriter({ ...base, persona: { name: 'A', style: 'frustrated', about: '' } })).toMatch(
      /get on with it/,
    );
    expect(
      scriptedWriter({
        ...base,
        persona: { name: 'A', style: 'typo_heavy', about: '' },
        reveal: [{ key: 'x', value: 'the one you sent' }],
      }),
    ).toMatch(/teh/);
  });
});

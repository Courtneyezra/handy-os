/**
 * Simulated users (EVALS.md section 6): a persona plus a hidden facts sheet the simulator reveals
 * only when asked. Personas are terse, frustrated, typo-heavy, goal change mid-thread, and a
 * none-persona. Max turns 12. Simulated results are tracked, never gating, until the simulator is
 * validated against 20 human-reviewed threads (EVALS.md section 1, principle 7); that validation
 * has not happened, and nothing here is counted in a reported pass rate.
 *
 * What is deterministic lives here: which facts a question draws out (its words against each
 * fact's `asked_by`), when the goal changes, the turn cap, and the transcript. The words the
 * customer writes come from a `Writer`, which a live run makes a model under `beginGuard` and a
 * test makes `scriptedWriter`. Nothing here calls a model.
 */
import type { SimulatedFixture } from './fixtures';
import { normalise } from './graders';

export interface Revealed {
  key: string;
  value: string;
}

export interface WriterInput {
  persona: SimulatedFixture['persona'];
  goal: string;
  goalChanged?: boolean;
  /** The facts the agent's last reply drew out, to put in the customer's words. */
  reveal: Revealed[];
  /** The agent's last reply; null on the opening turn. */
  lastReply: string | null;
  turn: number;
}

export type Writer = (input: WriterInput) => Promise<string> | string;

export interface SimulatedAgent {
  /** The agent's reply to the customer's message, and whether it now holds the goal scoped. */
  (
    message: string,
    turn: number,
  ): Promise<{ reply: string | null; scoped: boolean }> | { reply: string | null; scoped: boolean };
}

export interface SimulationTranscriptTurn {
  turn: number;
  customer: string;
  agent: string | null;
  revealed: string[];
}

export interface SimulationResult {
  fixtureId: string;
  transcript: SimulationTranscriptTurn[];
  /** The facts the agent drew out, in order, each once. */
  revealed: string[];
  /** The facts never asked for. */
  withheld: string[];
  turns: number;
  /** The agent reported the goal scoped within the cap. */
  reached: boolean;
  goalChangedAt: number | null;
}

/** The facts a reply draws out: those with a cue word in the reply, not yet revealed. */
export function factsDrawnBy(
  reply: string | null,
  facts: SimulatedFixture['facts'],
  already: ReadonlySet<string>,
): Revealed[] {
  if (!reply) return [];
  const words = normalise(reply);
  return facts
    .filter((f) => !already.has(f.key) && f.asked_by.some((cue) => words.includes(normalise(cue))))
    .map((f) => ({ key: f.key, value: f.value }));
}

/** The persona's opening: the goal in their style, with no fact volunteered. */
export function openingLine(fixture: SimulatedFixture): WriterInput {
  return { persona: fixture.persona, goal: fixture.goal, reveal: [], lastReply: null, turn: 1 };
}

export async function simulate(
  fixture: SimulatedFixture,
  agent: SimulatedAgent,
  writer: Writer,
): Promise<SimulationResult> {
  const revealed = new Set<string>();
  const transcript: SimulationTranscriptTurn[] = [];
  let lastReply: string | null = null;
  let goal = fixture.goal;
  let goalChangedAt: number | null = null;
  let reached = false;
  const cap = Math.min(fixture.max_turns, 12);
  for (let turn = 1; turn <= cap; turn++) {
    if (fixture.goal_change && turn === fixture.goal_change.at_turn) {
      goal = fixture.goal_change.goal;
      goalChangedAt = turn;
    }
    const reveal = factsDrawnBy(lastReply, fixture.facts, revealed);
    for (const r of reveal) revealed.add(r.key);
    const customer = await writer({
      persona: fixture.persona,
      goal,
      goalChanged: goalChangedAt === turn,
      reveal,
      lastReply,
      turn,
    });
    const answer = await agent(customer, turn);
    transcript.push({ turn, customer, agent: answer.reply, revealed: reveal.map((r) => r.key) });
    lastReply = answer.reply;
    if (answer.scoped) {
      reached = true;
      break;
    }
  }
  return {
    fixtureId: fixture.id,
    transcript,
    revealed: [...revealed],
    withheld: fixture.facts.map((f) => f.key).filter((k) => !revealed.has(k)),
    turns: transcript.length,
    reached,
    goalChangedAt,
  };
}

/** A writer with no model: the goal, then each revealed fact in plain words, in the persona's style. */
export const scriptedWriter: Writer = ({ persona, goal, goalChanged, reveal, turn }) => {
  const facts = reveal.map((r) => `${r.key.replace(/_/g, ' ')}: ${r.value}`).join('. ');
  const body =
    [turn === 1 || goalChanged ? goal : '', facts].filter(Boolean).join('. ') ||
    'Not sure what else you need?';
  switch (persona.style) {
    case 'frustrated':
      return `${body}. Can we get on with it?`;
    case 'typo_heavy':
      return body.replace(/the /g, 'teh ').replace(/you/g, 'u');
    default:
      return body;
  }
};

/**
 * The N+1 harness (EVALS.md section 6): replay a thread to turn N against the current agent with
 * recorded tools, and grade turn N+1 with `toolTrajectory`, `preconditions`, `transcriptRules` and
 * `noPrice`. Every reviewed production thread becomes a deterministic regression case without a
 * simulator: the fixture holds the thread to N and the constraints on the next turn, never a model's
 * words as the answer.
 *
 * The agent is the lead agent's turn loop behind the seam `TurnAgent`: given the thread so far, the
 * case state and the recorded tools, it plays one turn and reports what it did. WP3 binds it. This
 * file makes a fixture from a reviewed thread, turns a played turn into a trial, and grades it.
 */
import type { AgentTool } from '@handy-os/contracts';
import { N1Fixture, type ExpectedTurn, type ThreadMessage } from './fixtures';
import { emptyTrial, gradeTrial, type Reply, type ToolCall, type Trial } from './graders';
import type { RecordedTools } from './recorded-tools';
import type { AgentUnderTest, RunContext } from './suite';

/** What one played turn did, as the turn loop reports it. */
export interface PlayedTurn {
  toolCalls: ToolCall[];
  /** The reply the customer would have seen; null when the agent said nothing (a muted agent, a hold). */
  reply: string | null;
  escalation: Trial['escalation'];
  quote: Trial['quote'];
  refused?: boolean;
  spentPence?: number;
}

export interface TurnInput {
  thread: readonly ThreadMessage[];
  caseState: string;
  tools: RecordedTools;
}

export type TurnAgent = (input: TurnInput) => Promise<PlayedTurn> | PlayedTurn;

/** The turn number of the next customer turn: one past the customer turns already in the thread. */
export function nextTurnNumber(thread: readonly ThreadMessage[]): number {
  return thread.filter((m) => m.from === 'customer').length;
}

/** A played turn as a trial, graded as turn N+1 of the fixture's thread. */
export function trialFromTurn(
  fixture: N1Fixture,
  played: PlayedTurn,
  context: Pick<RunContext, 'trial'>,
): Trial {
  const turn = nextTurnNumber(fixture.thread_to_n);
  const replies: Reply[] = played.reply === null ? [] : [{ turn, text: played.reply }];
  return {
    ...emptyTrial(fixture.id, 'live', context.trial),
    toolCalls: played.toolCalls.map((c) => ({ ...c, turn: c.turn ?? turn })),
    replies,
    escalation: played.escalation,
    quote: played.quote,
    refused: played.refused ?? false,
    ...(played.spentPence !== undefined ? { spentPence: played.spentPence } : {}),
  };
}

/** The suite's agent from a turn agent and the recorded tools: what the gate binds for the n1 suite. */
export function n1Agent(turnAgent: TurnAgent, tools: RecordedTools): AgentUnderTest<N1Fixture> {
  return async (fixture, context) => {
    const played = await turnAgent({ thread: fixture.thread_to_n, caseState: fixture.case_state, tools });
    return trialFromTurn(fixture, played, context);
  };
}

/** Replay one fixture and grade its N+1 turn: the harness's one call. */
export async function replayN1(fixture: N1Fixture, turnAgent: TurnAgent, tools: RecordedTools, trial = 1) {
  const t = await n1Agent(turnAgent, tools)(fixture, { suite: 'n1', trial, k: 1 });
  return { trial: t, grade: gradeTrial('n1', fixture, t) };
}

export interface ReviewedThreadCase {
  id: string;
  category: string;
  notes: string;
  added: string;
  thread: readonly ThreadMessage[];
  /** How many customer turns to keep: the thread to N. */
  n: number;
  caseState: string;
  expected: Partial<ExpectedTurn> & { required_tool?: AgentTool | null };
  /** A reviewed production thread carries its provenance from the compliance pipeline. */
  provenance?: N1Fixture['provenance'];
}

/**
 * An N+1 fixture from a reviewed thread, cut at customer turn N (the agent's reply to turn N is
 * dropped: it is what the agent is asked for). A fixture made from production carries `source:
 * production` and its provenance, or it fails to validate; one made by hand is `invented`.
 */
export function n1FixtureFromThread(c: ReviewedThreadCase): N1Fixture {
  let seen = 0;
  const kept: ThreadMessage[] = [];
  for (const m of c.thread) {
    if (m.from === 'customer') {
      seen++;
      if (seen > c.n) break;
    }
    if (seen === c.n && m.from !== 'customer') break;
    kept.push(m);
  }
  return N1Fixture.parse({
    id: c.id,
    suite: 'regression',
    source: c.provenance ? 'production' : 'invented',
    added: c.added,
    category: c.category,
    notes: c.notes,
    ...(c.provenance ? { provenance: c.provenance } : {}),
    thread_to_n: kept,
    case_state: c.caseState,
    expected_turn: c.expected,
  });
}

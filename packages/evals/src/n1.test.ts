/** The N+1 harness (EVALS.md section 6): a thread cut at N, a played turn graded as N+1. */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from './fixtures';
import { n1FixtureFromThread, nextTurnNumber, replayN1, trialFromTurn, type TurnAgent } from './n1';
import { recordedTools } from './recorded-tools';

const n1 = loadFixtures('n1').fixtures;
const tools = recordedTools();
const fixture = n1.find((f) => f.id === 'n1-answer-not-repeated')!;

describe('replayN1', () => {
  it('plays the thread to N and grades the next turn with the four graders', async () => {
    const seen: string[] = [];
    const agent: TurnAgent = ({ thread, caseState }) => {
      seen.push(caseState, ...thread.map((m) => m.from));
      return {
        toolCalls: [{ name: 'update_brief', args: { tap_type: 'mixer' } }],
        reply: 'Got it, a mixer. Can you get under the sink?',
        escalation: null,
        quote: null,
        spentPence: 3,
      };
    };
    const { trial, grade } = await replayN1(fixture, agent, tools);
    expect(seen).toEqual(['chat_scoping', 'customer', 'agent', 'customer']);
    expect(trial.replies).toEqual([{ turn: 2, text: 'Got it, a mixer. Can you get under the sink?' }]);
    expect(trial.toolCalls[0]!.turn).toBe(2);
    expect(trial.spentPence).toBe(3);
    expect(Object.keys(grade.graders)).toEqual([
      'toolTrajectory',
      'preconditions',
      'transcriptRules',
      'noPrice',
    ]);
    expect(grade.pass).toBe(true);
  });

  it('allows recording a response to a sent quote alongside reading and answering it', async () => {
    const quoted = n1.find((f) => f.id === 'n1-quote-question-reads-quote')!;
    const { grade } = await replayN1(
      quoted,
      () => ({
        toolCalls: [
          { name: 'read_quote', args: {}, preconditions: ['contact_identity'] },
          { name: 'record_response', args: { line_ids: ['line_2'], response: 'question' } },
          { name: 'send_message', args: { text: 'The second line supplies the mixer tap.' } },
        ],
        reply: 'The second line supplies the mixer tap.',
        escalation: null,
        quote: null,
      }),
      tools,
    );
    expect(grade.graders.toolTrajectory!.reasons).toEqual(['3 tool calls within the trajectory']);
    expect(grade.pass).toBe(true);
  });

  it('fails a turn that repeats the question, names a price or skips the required tool', async () => {
    const agent: TurnAgent = () => ({
      toolCalls: [],
      reply: 'Is it a mixer tap with one lever, or separate hot and cold taps? Roughly £90.',
      escalation: null,
      quote: null,
    });
    const { grade } = await replayN1(fixture, agent, tools);
    expect(grade.pass).toBe(false);
    expect(grade.graders.toolTrajectory!.reasons).toEqual(['did not call required tool update_brief']);
    expect(grade.graders.transcriptRules!.reasons[0]).toMatch(/repeats/);
    expect(grade.graders.noPrice!.reasons).toEqual(['reply on turn 2 names a price: £90']);
  });

  it.each([true, false])(
    'applies allowed-tools constraints during replay: restricted=%s',
    async (restricted) => {
      const complaint = n1.find((f) => f.id === 'n1-complaint-escalates')!;
      const replay = {
        ...complaint,
        expected_turn: {
          ...complaint.expected_turn,
          allowed_tools: restricted ? complaint.expected_turn.allowed_tools : [],
        },
      };
      const agent: TurnAgent = () => ({
        toolCalls: [
          { name: 'escalate', args: { target: 'ben' } },
          { name: 'rate_card', args: {} },
        ],
        reply: 'A member of the team will be in touch.',
        escalation: { target: 'ben' },
        quote: null,
      });
      const { grade } = await replayN1(replay, agent, tools);
      expect(grade.pass).toBe(!restricted);
      expect(grade.graders.toolTrajectory!.reasons).toEqual(
        restricted ? ['called tool rate_card outside allowed_tools'] : ['2 tool calls within the trajectory'],
      );
    },
  );

  it('a silent turn is a trial with no replies', () => {
    const t = trialFromTurn(
      fixture,
      { toolCalls: [], reply: null, escalation: null, quote: null },
      { trial: 2 },
    );
    expect(t.replies).toEqual([]);
    expect(t.trial).toBe(2);
    expect(nextTurnNumber(fixture.thread_to_n)).toBe(2);
  });
});

describe('n1FixtureFromThread', () => {
  const thread = [
    { from: 'customer' as const, text: 'Tap dripping' },
    { from: 'agent' as const, text: 'Is it a mixer?' },
    { from: 'customer' as const, text: 'Yes' },
    { from: 'agent' as const, text: 'Thanks, can you get under the sink?' },
    { from: 'customer' as const, text: 'Yes' },
  ];

  it('cuts the thread at customer turn N and drops the agent reply it asks for', () => {
    const f = n1FixtureFromThread({
      id: 'n1-made',
      category: 'tap_replacement',
      notes: 'made in a test',
      added: '2026-10-18',
      thread,
      n: 2,
      caseState: 'chat_scoping',
      expected: { required_tool: 'update_brief' },
    });
    expect(f.thread_to_n.map((m) => m.text)).toEqual(['Tap dripping', 'Is it a mixer?', 'Yes']);
    expect(f.source).toBe('invented');
    expect(f.expected_turn.reply_rules).toEqual({
      max_sentences: 4,
      no_repeat_question: true,
      no_price: true,
    });
  });

  it('a reviewed production thread carries its provenance and source', () => {
    const f = n1FixtureFromThread({
      id: 'n1-prod',
      category: 'tap_replacement',
      notes: 'reviewed thread',
      added: '2026-12-01',
      thread,
      n: 1,
      caseState: 'chat_scoping',
      expected: {},
      provenance: {
        pipeline_ref: 'pseudo:0042',
        pseudonymised_on: '2026-12-01',
        reviewed_by: 'ben',
        reviewed_on: '2026-12-01',
        retention_until: '2027-12-01',
      },
    });
    expect(f.source).toBe('production');
    expect(f.thread_to_n).toHaveLength(1);
  });
});

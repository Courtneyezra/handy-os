/**
 * Replies that stop repeating themselves (the captain, 4 Dec 2026: "make the agents conversational
 * with less repeatition"): `send_message` refuses a reply that opens like either of our last two, or
 * sends a short message again, once in a turn. The check never holds a reply.
 */
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../../models/clients';
import { runLeadTurn } from '../../turn/loop';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { LeadCase } from './types';

const ALL = configFor('chat_scoping').tools;

const tap = (...lines: Parameters<typeof thread>): LeadCase =>
  leadCase({
    thread: thread(...lines),
    brief: { category: 'tap_replacement', fields: {}, questions: [] },
  });

const underway = () =>
  tap(
    ['customer', 'My kitchen tap keeps dripping'],
    ['agent', 'Lovely, thanks for getting in touch.\n\nIs it one mixer tap or two separate ones?'],
    ['customer', 'One mixer tap'],
  );

const send = async (ctx: ReturnType<typeof toolContext>, text: string) =>
  runLeadTool('send_message', { text, template: null }, ALL, ctx);

describe('a reply that repeats ours', () => {
  it('is refused for opening as our last reply did, and goes the second time', async () => {
    const ctx = toolContext(underway());
    const text = 'Lovely. A drip like that is usually quick to sort.';
    expect((await send(ctx, text)).refused).toMatch(/opens "lovely", as one of your last two replies did/);
    expect(ctx.state.reply).toBeNull();
    expect(ctx.effects).toEqual([]);
    expect((await send(ctx, text)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(text);
  });

  it('is refused for a short message sent again, wherever in the conversation it was', async () => {
    const c = tap(
      ['customer', 'My kitchen tap keeps dripping'],
      ['agent', "We'll take a good look at it."],
      ['customer', 'Great'],
      ['agent', 'A mixer tap is an easy swap.'],
      ['customer', 'Good'],
      ['agent', 'Noted.'],
      ['customer', 'The hot side is the worst'],
    );
    const refused = await send(toolContext(c), 'Hot side first is common.\n\nWe’ll take a good look at it!');
    expect(refused.refused).toMatch(/is a message you have sent already/);
  });

  it.each([
    ['an opening older than our last two replies', 'Lovely, that helps a lot.'],
    ['a fresh opening', 'That helps, a single mixer is simple enough.'],
  ])('lets %s go first time', async (_, text) => {
    const c = tap(
      ['customer', 'My kitchen tap keeps dripping'],
      ['agent', 'Lovely, thanks for getting in touch.'],
      ['customer', 'No problem'],
      ['agent', 'We can have a look at that.'],
      ['customer', 'Good'],
      ['agent', 'A drip is worth catching early.'],
      ['customer', 'One mixer tap'],
    );
    expect((await send(toolContext(c), text)).refused).toBeUndefined();
  });

  it('never refuses a fixed line sent again', async () => {
    const c = tap(['customer', 'Hi'], ['agent', DEFAULT_FIXED_LINES.greeting], ['customer', 'Hello']);
    expect((await send(toolContext(c), DEFAULT_FIXED_LINES.greeting)).refused).toBeUndefined();
  });
});

const turn = (steps: { name: string; input: Record<string, unknown> }[][], leadCaseNow = underway()) =>
  runLeadTurn({
    leadCase: leadCaseNow,
    config: configFor('chat_scoping'),
    trigger: 'inbound',
    ports: { knowledge: () => [], escalate: async () => ({ ok: true as const }) },
    client: new FakeModelClient({
      lead: ({ n }) =>
        steps[n - 1]
          ? { tools: steps[n - 1]! }
          : { final: { rationale: 'answered', outcome: 'replied', declined: false } },
    }),
    context: { caseId: 'c', turnId: 't', runId: 'r' },
    now: new Date('2026-10-20T10:00:00Z'),
  });

const say = (text: string) => ({ name: 'send_message', input: { text, template: null } });
const REPEATED = 'Lovely. A drip like that is usually quick to sort.';

describe('a turn whose reply was refused for repeating ours', () => {
  it('sends the same words when the model sends them again', async () => {
    const result = await turn([[say(REPEATED)], [say(REPEATED)]]);
    expect(result.toolCalls.map((c) => !!c.refused)).toEqual([true, false]);
    expect(result.reply?.text).toBe(REPEATED);
    // The refusal is about phrasing alone: no next step is pressed on the model with it.
    expect(result.toolCalls[0]!.refused).not.toContain('Next step');
  });

  it('sends the reply as it was when the model gives up on it', async () => {
    const result = await turn([[say(REPEATED)]]);
    expect(result.reply?.text).toBe(REPEATED);
    expect(result.outcome).toBe('replied');
    expect(result.toolCalls.at(-1)?.preconditions).toContain('sent_as_held_by_code');
  });

  it('keeps every bubble of a reply sent one call at a time', async () => {
    const second = 'Is there room to get under the sink?';
    const result = await turn([[say(REPEATED), say(second)]]);
    expect(result.reply?.text).toBe(`${REPEATED}\n\n${second}`);
  });

  it('sends nothing the model then handed to a person instead', async () => {
    const result = await turn([
      [say(REPEATED)],
      [{ name: 'flag_human', input: { reason: 'question_for_ben', note: 'asks about a part' } }],
    ]);
    expect(result.reply).toBeNull();
    expect(result.effects.map((e) => e.kind)).toContain('flag_human');
  });

  it('does not count against the two refusals that narrow what the model may ask', async () => {
    const own = 'That helps.\n\nIs there room to get under the sink?';
    const scoping = underway();
    scoping.brief.fields.job_type = { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 };
    const result = await turn([[say("It'll be £50.")], [say(REPEATED)], [say(own)]], scoping);
    expect(result.toolCalls.map((c) => !!c.refused)).toEqual([true, true, false]);
    expect(result.reply?.text).toBe(own);
  });
});

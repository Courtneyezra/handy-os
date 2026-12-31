/**
 * Replies that stop repeating themselves (the captain, 4 Dec 2026: "make the agents conversational
 * with less repeatition"): `send_message` refuses a reply that opens like either of our last two, or
 * sends a short message again, once in a turn. The reply stays staged: the check never holds one.
 */
import { KNOWLEDGE_BASE_SEED } from '@handy-os/contracts';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../../models/clients';
import { runLeadTurn } from '../../turn/loop';
import { repeatedPhrasing, runLeadTool } from './index';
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
  it('is refused once for opening as our last reply did, and stays staged', async () => {
    const ctx = toolContext(underway());
    const text = 'Lovely. A drip like that is usually quick to sort.';
    expect((await send(ctx, text)).refused).toMatch(/opens "lovely", as one of your last two replies did/);
    expect(ctx.state.reply?.text).toBe(text);
    expect(ctx.effects).toEqual([{ kind: 'reply', text, template: null }]);
    // A further bubble of the same round joins it, and is not refused for the opening again.
    expect((await send(ctx, 'Is there room to get under the sink?')).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(`${text}\n\nIs there room to get under the sink?`);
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

  // The record keeps a sent reply's bubbles on single line breaks (a live run of scenario 204,
  // 6 Dec 2026: the quote link went again as a bubble of its own the turn after it went).
  it('is refused for a bubble sent again from a reply of several bubbles, as the record keeps it', () => {
    const link = 'https://conversations.example.invalid/q/o9psCEjLQIigTQzAdOlxAwxnzlM';
    const earlier = `Not yet. You're booked once you pay the deposit on your link, and you pick your day there too.\n${link}`;
    expect(
      repeatedPhrasing(
        [{ from: 'agent', text: earlier }],
        `We can't confirm that from here, and you're not booked in yet.\n\n${link}`,
        [],
      ),
    ).toBe(`"${link}" is a message you have sent already in this conversation`);
  });

  // Golden scenario 151: Ben's complaint line went with his "Thanks / Ben" sign-off, and a later
  // "Thanks." was refused as a message sent already.
  it('never counts the "Thanks" of Ben\'s sign-off as a message of ours', () => {
    const complaint = `${DEFAULT_FIXED_LINES.complaint}\n\nThanks\nBen`;
    for (const earlier of [complaint, complaint.replace('\n\n', '\n')])
      expect(repeatedPhrasing([{ from: 'agent', text: earlier }], 'Thanks.', [])).toBeNull();
  });

  // A live run of scenario 220, 6 Dec 2026: the reply after her quote opened "Yes" as the reply before
  // the one before the quote did, and the conversation check, which reads replies alone, failed it.
  it('reads our last two replies past the message that took her quote', () => {
    const quote = [
      'Hi Imogen 👋',
      'Your quote for the *kitchen mixer tap replacement* is ready.',
      "It's a *fixed price*, no visit needed, and you can book it now with an earliest start of Mon 30 Nov.",
      '👉 See your quote: https://conversations.example.invalid/q/z47M6CsuT9KFN9wrnlznHwEWQbDW',
      'Handy Services',
    ].join('\n\n');
    expect(
      repeatedPhrasing(
        thread(
          [
            'customer',
            "Hi, could I get a quote to fit a new kitchen tap please? I've already bought it. NG9 4LR",
          ],
          [
            'agent',
            "Yes, we can quote that, and using the tap you've already bought is fine. Is the space under the sink clear enough to get at?",
          ],
          ['customer', 'Yes same type, just a mixer'],
          [
            'agent',
            'Good, a like-for-like mixer swap with clear access makes it simple.\nCould you send a quick video of the tap and the pipes under the sink, with the cupboard cleared out?',
          ],
          ['agent', quote],
          [
            'customer',
            'What if I get you to do the one in the utility room as well, so two taps, how much would that be?',
          ],
        ),
        'Yes, we can do the utility room tap in the same visit.',
        [],
      ),
    ).toBe('this reply opens "yes", as one of your last two replies did');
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

describe('words said as written', () => {
  const guarantee = KNOWLEDGE_BASE_SEED.entries.find((entry) => entry.key === 'guarantee')!.words;
  const SENTENCE =
    "If anything we did isn't right, we come back and put it right at no charge within 12 months.";
  const sentAs = (words: string, text: string, fixed: string[] = [guarantee]) =>
    repeatedPhrasing([{ from: 'agent', text: words }], text, fixed);

  it.each([
    ['one sentence of an approved entry quoted again', SENTENCE],
    ['the line the lead is told to say where nothing is approved', "We don't have that detail to hand."],
    ['the line the lead is told to say on payment', "We don't want to tell you wrong on that one."],
  ])('never refuses %s', (_, line) => {
    expect(sentAs(line, line)).toBeNull();
  });

  it('is not made fixed by the bare yes an approved entry begins with', () => {
    expect(sentAs('Yes, a mixer is fine.', 'Yes, a basin tap too.')).toBe(
      'this reply opens "yes", as one of your last two replies did',
    );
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
  const FRESH = 'That helps. A drip like that is usually quick to sort.';
  const SECOND = 'Is there room to get under the sink?';

  it('sends the fresh reply of the next round in place of the refused one', async () => {
    const result = await turn([[say(REPEATED)], [say(FRESH)]]);
    expect(result.toolCalls.map((c) => !!c.refused)).toEqual([true, false]);
    expect(result.reply?.text).toBe(FRESH);
    expect(result.effects.filter((e) => e.kind === 'reply')).toEqual([
      { kind: 'reply', text: FRESH, template: null },
    ]);
    // Replaced, the refused words never went: only the fresh reply is logged.
    expect(result.decisions.filter((d) => d.tool === 'send_message').map((d) => d.arguments)).toEqual([
      { chars: FRESH.length },
    ]);
    // The refusal is about phrasing alone: no next step is pressed on the model with it.
    expect(result.toolCalls[0]!.refused).not.toContain('Next step');
  });

  it('joins the bubbles of a fresh reply sent one call at a time', async () => {
    const result = await turn([[say(REPEATED)], [say(FRESH), say(SECOND)]]);
    expect(result.reply?.text).toBe(`${FRESH}\n\n${SECOND}`);
  });

  it.each([
    ['sends the same words again', [[say(REPEATED)], [say(REPEATED)]]],
    ['gives up on it', [[say(REPEATED)]]],
    ['answers with a reply another rule refuses', [[say(REPEATED)], [say("It'll be £50."), say(SECOND)]]],
    [
      'hands the matter to a person as well',
      [
        [say(REPEATED)],
        [{ name: 'flag_human', input: { reason: 'question_for_ben', note: 'asks about a part' } }],
      ],
    ],
  ])('sends the refused reply as it was when the model %s', async (_, steps) => {
    const result = await turn(steps);
    expect(result.reply?.text).toBe(REPEATED);
    expect(result.outcome).toBe('replied');
    // The reply that went is in the decision log, once.
    expect(result.decisions.filter((d) => d.tool === 'send_message').map((d) => d.arguments)).toEqual([
      { chars: REPEATED.length },
    ]);
  });

  // HAO-681 fault 1: a price refused beside staged bubbles withdraws them, so the reply is written whole.
  it('withdraws the staged bubbles when a later bubble of the same round names a price we may not give', async () => {
    const result = await turn([[say(REPEATED), say(SECOND), say("It'll be £50.")]]);
    expect(result.reply?.text).toBeUndefined();
    expect(result.toolCalls.map((c) => !!c.refused)).toEqual([true, false, true]);
  });

  it('leaves the reply locked after the round in which it could be replaced', async () => {
    const look = { name: 'business_facts', input: { topic: 'hours' } };
    const result = await turn([[say(REPEATED)], [look], [say(FRESH)]]);
    expect(result.reply?.text).toBe(REPEATED);
  });

  it('does not count against the two refusals that narrow what the model may ask', async () => {
    const own = 'That helps.\n\nIs there room to get under the sink?';
    const scoping = underway();
    scoping.brief.fields.job_type = { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 };
    const result = await turn([[say("It'll be £50."), say(REPEATED)], [say(own)]], scoping);
    expect(result.toolCalls.map((c) => !!c.refused)).toEqual([true, true, false]);
    expect(result.reply?.text).toBe(own);
  });
});

// K5 of the desk rulebook (HAO-952 part 6): an approved answer goes once per chat, and so does the
// no-detail line. The first time always goes; the second is refused once and stays staged.
describe('what the chat has been told once', () => {
  const INSURANCE = {
    versionId: 'insurance-v1',
    key: 'insurance',
    topic: 'insurance' as const,
    question: 'Are you insured?',
    words: 'Yes, we are fully insured with public liability cover through AXA.',
  };
  const withKnowledge = (c: LeadCase) => toolContext(c, { ports: { knowledge: () => [INSURANCE] } });
  const told = tap(
    ['customer', 'My kitchen tap keeps dripping, are you insured?'],
    ['agent', `Fine to ask. ${INSURANCE.words}\n\nIs it one mixer tap or two separate ones?`],
    ['customer', 'One mixer tap'],
  );

  it('sends the approved answer the first time it is volunteered', async () => {
    const first = tap(['customer', 'My kitchen tap keeps dripping, are you insured?']);
    const sent = await send(withKnowledge(first), `Fine to ask. ${INSURANCE.words} [kb:insurance]`);
    expect(sent.refused).toBeUndefined();
  });

  it('refuses the same approved sentence in a later reply, once, and keeps it staged', async () => {
    const ctx = withKnowledge(told);
    const text = `Lovely, one mixer tap it is. ${INSURANCE.words} [kb:insurance]`;
    expect((await send(ctx, text)).refused).toMatch(/approved answer the customer has been given already/);
    expect(ctx.state.reply?.text).toContain('fully insured with public liability cover');
  });

  it('says the no-detail line once: the first goes, the second is refused', async () => {
    const asked = tap(['customer', 'Do your guys wear uniforms?']);
    expect((await send(toolContext(asked), "We don't have that detail to hand.")).refused).toBeUndefined();
    const later = tap(
      ['customer', 'Do your guys wear uniforms?'],
      ['agent', "We don't have that detail to hand."],
      ['customer', 'And do you have a van with your name on it?'],
    );
    expect((await send(toolContext(later), "We don't have that detail to hand.")).refused).toMatch(
      /has gone in this conversation already/,
    );
  });
});

import { coverageOf, jobFieldKey } from '@handy-os/domain';
/**
 * The lead agent's tools: each guard refuses in code with a reason the agent receives, and a
 * refused call has no effect (WORK-PACKAGES.md WP3; PRD.md section 7, rules 1, 2, 5, 6 and 7).
 */
import { describe, expect, it } from 'vitest';
import {
  cancellationWords,
  DEFAULT_CANCELLATION_POLICY,
  GATE_TAXONOMY,
  LEAD_TOOLS,
} from '@handy-os/contracts';
import { briefInputSchema, leadToolDefinitions, runLeadTool } from './index';
import { categoryFields } from './brief-schema';
import {
  areaSummaryWords,
  DEFAULT_SERVICE_AREAS,
  KNOWLEDGE_BASE_SEED,
  outOfAreaWords,
} from '@handy-os/contracts';
import { approvedFacts, citationsIn, FACT_TOPICS, knowledgeBlock, withoutCitations } from './business-facts';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { LeadCase, LeadPorts } from './types';
import {
  undiariedDate,
  asBubbles,
  caseQuestionBudget,
  figuresIn,
  knowledgeFor,
  evidenceAskSpent,
  mediaAsksIn,
  photoAskSpent,
  questionsIn,
  jobDetailAsks,
  questionAfterPostcode,
  unansweredQuestions,
  letGoQuestions,
  scopingStillNeeded,
  photoDue,
  POSTCODE_ASK,
  POSTCODE_ASK_INVITING,
  postcodeInviteDue,
  RE_MEDIA_ASK,
  RE_COVERAGE_ASK,
  mediaAnswersReopen,
  reopenUnaskable,
  wordsOnlyOf,
  unaskedLinkRefusal,
  hiddenQuoteRefusal,
} from './tools';
import { listedJobs } from '@handy-os/domain';
import { quoteLinkLines, renderCase } from '../../turn/prompt';
import { sameAsk } from './questions';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { parse } from 'yaml';

const evalSet = JSON.parse(
  readFileSync(new URL('../../../facts/business-facts.eval.json', import.meta.url), 'utf8'),
) as { cases: { question: string; topic: string }[] };

/** A customer who asked for a call on this turn: offered one even on the first reply. */
const callAsked = (over: Partial<Parameters<typeof leadCase>[0]> = {}) =>
  leadCase({
    thread: thread(['customer', 'My kitchen tap drips all the time. NG9 2AB. Can you give me a ring?']),
    ...over,
  });

const ALL = LEAD_TOOLS;

/** A conversation already under way: we have replied once, so a photo or video ask may come (ruling 265). */
const underway = (text = 'My kitchen tap drips all the time. NG9 2AB') =>
  leadCase({
    thread: thread(['customer', 'Hi'], ['agent', 'Hello 👋'], ['customer', text]),
  });

describe('the lead tools as the provider sees them', () => {
  it('renders every tool strict, closed and with every property required', () => {
    const defs = leadToolDefinitions(ALL);
    expect(defs.map((d) => d.name)).toEqual([...ALL]);
    for (const def of defs) {
      expect(def.strict).toBe(true);
      expect(def.input_schema.additionalProperties).toBe(false);
      expect(def.input_schema.required.sort()).toEqual(Object.keys(def.input_schema.properties).sort());
    }
    // There is no price tool (EVALS.md section 2).
    expect(defs.map((d) => d.name).some((n) => /price|discount/.test(n))).toBe(false);
  });

  it('mounts only the tools a state names', () => {
    expect(leadToolDefinitions(configFor('not_serviceable').tools).map((d) => d.name)).toEqual([
      'business_facts',
      'send_message',
      'flag_human',
      'escalate',
    ]);
  });
});

describe('the guards', () => {
  it('refuses a tool the state does not mount, an unknown tool and arguments that do not fit', async () => {
    const ctx = toolContext();
    expect((await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx)).refused).toMatch(
      /not available in the chat_scoping state/,
    );
    expect((await runLeadTool('set_price', {}, ALL, ctx)).refused).toMatch(
      /not one of the lead agent's tools/,
    );
    expect((await runLeadTool('send_message', { words: 'hi' }, ALL, ctx)).refused).toMatch(/do not fit/);
    expect(ctx.effects).toEqual([]);
  });

  it('records no call offer state without a matching invitation', async () => {
    const ctx = toolContext(callAsked());
    await runLeadTool('offer_call', { when: 'now' }, ALL, ctx);
    expect(ctx.leadCase.callOffered).toBe(false);
    expect(
      (await runLeadTool('send_message', { text: 'Thanks, noted.', template: null }, ALL, ctx)).refused,
    ).toMatch(/invitation/);
    expect(ctx.state.reply).toBeNull();
    expect(
      (await runLeadTool('send_message', { text: 'Fancy a quick call?', template: null }, ALL, ctx)).refused,
    ).toBeUndefined();
  });

  // The final golden run (24 Oct 2026, 107): "Fancy a quick call?" went out twice in one reply.
  it('says the call offer once in a reply', async () => {
    const ctx = toolContext(callAsked());
    await runLeadTool('offer_call', { when: 'now' }, ALL, ctx);
    const twice = 'Fancy a quick call?\n\nYes, I can bring a fan with me.\n\nFancy a quick call?';
    expect((await runLeadTool('send_message', { text: twice, template: null }, ALL, ctx)).refused).toMatch(
      /offered once/,
    );
  });

  it('refuses an empty template id without staging a reply', async () => {
    const ctx = toolContext();
    const result = await runLeadTool('send_message', { text: 'Just checking in.', template: '' }, ALL, ctx);
    expect(result.refused).toBeDefined();
    expect(ctx.state.reply).toBeNull();
    expect(ctx.effects).toEqual([]);
  });

  it('stages one reply per turn and nothing while a person holds the thread', async () => {
    const ctx = toolContext();
    const send = (text: string, template: string | null = null) =>
      runLeadTool('send_message', { text, template }, ALL, ctx);
    expect((await send('Thanks, is it a mixer tap?')).refused).toBeUndefined();
    expect((await send('', 'holding_line_v1')).refused).toMatch(/one reply per turn/);
    expect(ctx.state.reply?.text).toBe('Thanks, is it a mixer tap?');
    const held = toolContext(leadCase({ humanHoldsThread: true }));
    expect((await runLeadTool('send_message', { text: 'Hi', template: null }, ALL, held)).refused).toMatch(
      /a person holds this thread/,
    );
    expect(held.effects).toEqual([]);
  });

  it('sends only an approved utility template outside the window (non-negotiable 2)', async () => {
    const shut = () => toolContext(leadCase({ window: { open: false } }));
    expect(
      (await runLeadTool('send_message', { text: 'Any news?', template: null }, ALL, shut())).refused,
    ).toMatch(/window is shut/);
    expect(
      (await runLeadTool('send_message', { text: '', template: 'enquiry_followup_optin_v1' }, ALL, shut()))
        .refused,
    ).toMatch(/marketing consent/);
    expect(
      (await runLeadTool('send_message', { text: '', template: 'made_up' }, ALL, shut())).refused,
    ).toMatch(/not an approved template/);
    const ctx = shut();
    expect(
      (await runLeadTool('send_message', { text: '', template: 'desk_approver_chase_v1' }, ALL, shut()))
        .refused,
    ).toMatch(/not a customer template/);
    const sent = await runLeadTool('send_message', { text: '', template: 'holding_line_v1' }, ALL, ctx);
    expect(sent.refused).toBeUndefined();
    expect(ctx.effects[0]).toMatchObject({ kind: 'reply', template: 'holding_line_v1' });
  });

  it('sends a retrospective just-now greeting without a diary lookup', async () => {
    const text = 'Good to speak just now. What needs doing with the fence?';
    const ctx = toolContext();
    const sent = await runLeadTool('send_message', { text, template: null }, ALL, ctx);
    expect(sent.refused).toBeUndefined();
    expect(ctx.effects).toContainEqual(expect.objectContaining({ kind: 'reply', text }));
  });

  it.each([
    'Morning!',
    'Morning,',
    'Good morning.',
    'Good afternoon!',
    'Evening 🙂',
    'Morning Sam,',
    'Morning Sam.',
    'Good afternoon Sam.',
    'Evening Sam.',
    'Good morning Sam!',
    'Morning Mary-Jane,',
  ])('sends an opening greeting without a diary lookup: %s', async (greeting) => {
    const text = `${greeting} What needs doing with the fence?`;
    const ctx = toolContext();
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    expect(ctx.effects).toContainEqual(expect.objectContaining({ kind: 'reply', text }));
  });

  it.each([
    'We can come now.',
    'Good to speak just now. We can come tomorrow.',
    'Good to speak just now. We can come at 9am.',
    'Morning! We can come tomorrow.',
    'Good morning. We can come in the morning.',
    'Morning Sam, we can come tomorrow.',
    'Morning Sam. We can come tomorrow.',
    'Good afternoon Sam. We can come at 9am.',
    'Evening Sam. We can come in the morning.',
    'Morning Sam! We can come in the morning.',
    'Morning Sam, we can come at 9am.',
    'Morning works for us.',
    'Morning is available.',
    'We can come morning or afternoon.',
  ])('still refuses an unsupported visit time alongside a greeting: %s', async (text) => {
    const ctx = toolContext();
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toMatch(
      /diary did not give/,
    );
    expect(ctx.effects).toEqual([]);
  });

  it('refuses a price, a date the diary did not give, and a contact detail (non-negotiables 1 and 6)', async () => {
    for (const [text, why] of [
      ['That would be about £80 all in.', /no price/],
      ['Usually 120 quid for that.', /no price/],
      ['See you Tuesday at 9am.', /diary did not give/],
      ['Ring the handyman on 07700 900123.', /phone number or an email/],
      ['Email ben@handy.invalid with photos.', /phone number or an email/],
    ] as const) {
      const ctx = toolContext();
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused, text).toMatch(
        why,
      );
      expect(ctx.effects).toEqual([]);
    }
  });

  // The journey map's S5: a texting customer asked to email photos and was told we cannot give out
  // an email address. The case's own desk address is the one address a reply may carry.
  it("lets a reply carry the case's own desk email, and no other address", async () => {
    const desk = 'hello+k3f8q2rm@example.invalid';
    for (const [text, allowed] of [
      [`Please email the video to ${desk} and we'll take a look.`, true],
      [`Send it to ${desk.toUpperCase()} please.`, true],
      ['Please email the video to hello@example.invalid.', false],
      [`Email ${desk}.other.invalid with photos.`, false],
      [`Email x${desk} with photos.`, false],
      [`Email ${desk} or ben@handy.invalid with photos.`, false],
    ] as const) {
      const ctx = toolContext(leadCase({ channel: 'sms', deskEmail: desk }));
      const sent = await runLeadTool('send_message', { text, template: null }, ALL, ctx);
      if (allowed) expect(sent.refused, text).toBeUndefined();
      else
        expect(sent.refused, text).toMatch(
          /but the desk email, hello\+k3f8q2rm@example\.invalid, copied exactly/,
        );
    }
  });

  it.each([
    [[], 'no_days'],
    [[{ date: '2026-10-22', reason: null }], undefined],
  ])(
    'says when the picker on a sent quote has no day: %j (golden conversation 143)',
    async (days, picker) => {
      const quoted = leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } });
      const ctx = toolContext(quoted, {
        ports: {
          knowledge: () => [],
          readQuote: async () => ({
            ...(picker === 'no_days' ? { picker: 'no_days' as const } : {}),
            ref: 'q1',
            status: 'sent',
            lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 9500, status: 'unanswered' }],
            totalPence: 9500,
            depositPence: 2500,
            link: 'https://quotes.invalid/q1',
          }),
          proposeSlots: async () => days,
        },
      });
      const read = await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
      expect(read.refused).toBeUndefined();
      const result = read.result as { picker?: string; note?: string; link: string };
      expect(result.link).toBe('https://quotes.invalid/q1');
      expect(result.picker).toBe(picker);
      if (picker) expect(result.note).toMatch(/name no day, date or time frame/);
      // The read never offers the diary's days: on a sent quote they are picked on the link (ruling 12).
      expect(ctx.state.slots).toEqual([]);
      // Saying the picker has no day names none; a time frame is still refused.
      const say = (text: string) =>
        runLeadTool('send_message', { text, template: null }, configFor('quoted').tools, ctx);
      expect(
        (await say("We haven't got a day showing on the link for you just yet, sorry. Leave it with us."))
          .refused,
      ).toBeUndefined();
      expect((await say("We're usually with you within a few days.")).refused).toMatch(/names a day/);
    },
  );

  it.each([
    [true, /tap it and send the link; this needs nothing from Ben/],
    [false, /flag it for Ben to reissue/],
  ])(
    'says an expired quote refreshes on its own link, or is Ben’s once refreshed (golden 145): %s',
    async (canRefresh, note) => {
      const quoted = leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } });
      const ctx = toolContext(quoted, {
        ports: {
          knowledge: () => [],
          readQuote: async () => ({
            ref: 'q1',
            status: 'sent',
            lines: [{ id: 'l1', label: 'Clear gutters', pence: 12000, status: 'unanswered' }],
            totalPence: 12000,
            depositPence: 3000,
            link: 'https://quotes.invalid/q1',
            expired: { canRefresh },
            picker: 'no_days',
          }),
          proposeSlots: async () => [],
        },
      });
      const read = await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
      const result = read.result as { note?: string; link: string };
      expect(result.link).toBe('https://quotes.invalid/q1');
      expect(result.note).toMatch(note);
      expect((read.result as { picker?: string }).picker).toBeUndefined();
    },
  );

  it('says the date the price is held until when the customer wants time, and lets "a couple of days" through (HAO-681 fault 4)', async () => {
    const quoted = leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } });
    const ctx = toolContext(quoted, {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 9500, status: 'unanswered' }],
          totalPence: 9500,
          depositPence: 2500,
          link: 'https://quotes.invalid/q1',
          heldUntil: '2026-12-10T14:57:00.000Z',
        }),
        proposeSlots: async () => [],
      },
    });
    const tools = configFor('quoted').tools;
    const say = (text: string) => runLeadTool('send_message', { text, template: null }, tools, ctx);
    const read = await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    const held = (read.result as { heldUntilSentence?: string }).heldUntilSentence;
    expect(held).toBe('Your price is held until Thursday 10 December at 2:57PM.');
    expect((await say(`Of course, have a think. ${held}`)).refused).toBeUndefined();
    expect((await say('Of course, take a couple of days to think it over.')).refused).toBeUndefined();
    // A lead time is still a day we cannot name.
    expect((await say("We're usually with you within a couple of days.")).refused).toMatch(/names a day/);
  });

  it('lets a figure through only when read_quote read it on the turn, and never names a day on a sent quote', async () => {
    const quoted = leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } });
    const ctx = toolContext(quoted, {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 9500, status: 'unanswered' }],
          totalPence: 9500,
          depositPence: 2500,
          link: 'https://quotes.invalid/q1',
        }),
        proposeSlots: async () => [{ date: '2026-10-22', reason: 'nearby job' }],
      },
    });
    const tools = configFor('quoted').tools;
    expect((await runLeadTool('read_quote', { quote_ref: null }, tools, ctx)).refused).toBeUndefined();
    const read = await runLeadTool('propose_slots', { within: 'this_week' }, tools, ctx);
    expect(read.refused).toBeUndefined();
    // A day is said as people say it, never as the diary's ISO date.
    expect(JSON.stringify(read.result)).toContain('"say_as":"Thursday 22 October"');
    // The day on a sent quote is picked on its link (ruling 12; golden conversation 143), even one the diary has.
    const named = await runLeadTool(
      'send_message',
      { text: 'The tap line is £95, and Thursday is free.', template: null },
      tools,
      ctx,
    );
    expect(named.refused).toMatch(/picks their day on the quote link/);
    const reply = await runLeadTool(
      'send_message',
      {
        text: 'The tap line is £95, and you can pick your day on the link.',
        template: null,
      },
      tools,
      ctx,
    );
    expect(reply.refused).toBeUndefined();
  });

  it('names a day from the diary in a case still being scoped', async () => {
    const ctx = toolContext(leadCase(), {
      ports: { knowledge: () => [], proposeSlots: async () => [{ date: '2026-10-22', reason: null }] },
    });
    await runLeadTool('propose_slots', { within: 'this_week' }, ALL, ctx);
    const sent = await runLeadTool('send_message', { text: 'Thursday is free.', template: null }, ALL, ctx);
    expect(sent.refused).toBeUndefined();
  });

  it.each([
    'tomorrow at 9am',
    'Thursday at 9am',
    'Thursday between 9 and 5',
    'Thursday between nine and five',
    'between nine and five',
    'after nine',
    'before 9',
    'until five',
    'Thursday after nine',
    'Thursday before 9',
    'Thursday until five',
    'Thursday 9am',
    'Thursday nine to five',
    'Thursday 9–5',
    'Thursday for two hours',
    '23/10/2026',
    '2026-10-23',
    'Friday',
    'next Thursday',
    'Thursday morning',
    'Thursday and tomorrow',
    'Thu at 09:00',
  ])('refuses unsupported dates, times and durations after a diary read: %s', async (when) => {
    const ctx = toolContext(leadCase(), {
      ports: { knowledge: () => [], proposeSlots: async () => [{ date: '2026-10-22', reason: null }] },
    });
    await runLeadTool('propose_slots', { within: 'this_week' }, ALL, ctx);
    const sent = await runLeadTool(
      'send_message',
      { text: `We can come ${when}.`, template: null },
      ALL,
      ctx,
    );
    expect(sent.refused).toMatch(/diary did not give/);
    expect(ctx.state.reply).toBeNull();
  });

  it.each([
    'We can fit your two shelves on Thursday.',
    'We can fit your 2 shelves on Thursday.',
    'We can fit about two shelves on Thursday.',
    'We can fit around 2 shelves on Thursday.',
    'Thursday with eleven people',
    'We can fit the 3 metre shelf on Thursday.',
    'We can come to NG9 2AB on Thursday.',
  ])('allows quantities and postcodes beside an authorized day: %s', async (text) => {
    const ctx = toolContext();
    ctx.state.slots = [{ date: '2026-10-22', reason: null }];
    const call = await runLeadTool('send_message', { text, template: null }, ALL, ctx);
    expect(call.refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(text);
  });

  it.each([
    '9-5',
    '9–5',
    '9—5',
    '9 to 5',
    '9am',
    '9 a.m.',
    '9 p.m.',
    '9.30',
    '9 a.m.–5 p.m.',
    '9h',
    '9 o’clock',
    'from 9',
    '17:00',
    'nine till five',
    'nine until five',
    'nine-five',
  ])('refuses a standalone clock time or range with or without diary days: %s', async (when) => {
    for (const dates of [[], [{ date: '2026-10-22', reason: null }]]) {
      const ctx = toolContext();
      ctx.state.slots = dates;
      const result = await runLeadTool(
        'send_message',
        { text: `We can come ${when}.`, template: null },
        ALL,
        ctx,
      );
      expect(result.refused).toMatch(/diary did not give/);
      expect(ctx.state.reply).toBeNull();
    }
  });

  it.each(['Please send 2 photos.', 'The postcode is NG9 2AB.'])(
    'allows non-temporal numbers: %s',
    async (text) => {
      const ctx = toolContext(underway());
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
      expect(ctx.state.reply?.text).toBe(text);
    },
  );

  it('accepts an exact returned ISO date and refuses a second unmatched date', async () => {
    const make = () =>
      toolContext(leadCase(), {
        ports: { knowledge: () => [], proposeSlots: async () => [{ date: '2026-10-22', reason: null }] },
      });
    for (const [text, accepted] of [
      ['We can come Thursday, 2026-10-22.', true],
      ['We can come Thursday, 2026-10-22 or 2026-10-23.', false],
    ] as const) {
      const ctx = make();
      await runLeadTool('propose_slots', { within: 'this_week' }, ALL, ctx);
      const sent = await runLeadTool('send_message', { text, template: null }, ALL, ctx);
      expect(!sent.refused).toBe(accepted);
    }
  });

  it('keeps validated decimal prices separate from numeric dates', async () => {
    const ctx = toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }), {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [],
          totalPence: 13800,
          depositPence: 4140,
          link: null,
        }),
      },
    });
    await runLeadTool('read_quote', { quote_ref: null }, ALL, ctx);
    expect(
      (await runLeadTool('send_message', { text: ctx.state.quotePaymentSentence!, template: null }, ALL, ctx))
        .refused,
    ).toBeUndefined();
  });

  it('treats a quote link read this turn as an opaque credential', async () => {
    const link = 'https://quotes.invalid/q/2026-10-23-9am';
    const ctx = toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }), {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [],
          totalPence: 9500,
          depositPence: 2500,
          link,
        }),
      },
    });
    await runLeadTool('read_quote', { quote_ref: null }, ALL, ctx);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `Accept your quote here: ${link}`, template: null },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
  });

  // A live run of scenario 204, 6 Dec 2026: asked whether she was booked, the reply after the quote
  // sent "Here's the link: …" again as a third bubble.
  it('stages the quote link sent again unasked on a line of its own once a turn while one of our last two messages carried it', async () => {
    const link = 'https://quotes.invalid/q/2026-12-06-doors';
    const quoted = (customer: string) =>
      toolContext(
        leadCase({
          state: 'quoted',
          quote: { ref: 'q1', status: 'sent' },
          thread: thread(
            ['customer', 'Two internal doors to hang please, NG5 1AB'],
            ['agent', `Here is your quote for the two doors: ${link}`],
            ['agent', 'Pick a day on it and pay the deposit to book.'],
            ['customer', customer],
          ),
        }),
        {
          ports: {
            knowledge: () => [],
            readQuote: async () => ({
              ref: 'q1',
              status: 'sent',
              lines: [],
              totalPence: 20100,
              depositPence: 6030,
              link,
            }),
          },
        },
      );
    const send = async (ctx: ReturnType<typeof toolContext>, text: string) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused;
    const again = `Not yet, you book on your quote link by picking your day there.\n\nHere's the link: ${link}`;

    const unasked = quoted('Great, so am I booked in then?');
    await runLeadTool('read_quote', { quote_ref: null }, ALL, unasked);
    expect(await send(unasked, again)).toMatch(
      /their quote link is in one of your last two messages and they did not ask for it/,
    );
    // Staged all the same, so the check never holds a reply, but without that bubble: if the
    // rewrite is refused too, this is what goes.
    expect(unasked.state.reply?.text).toBe('Not yet, you book on your quote link by picking your day there.');
    // The loop's next round lets one send take its place.
    unasked.state.rephrase = 'open';
    const inWords = 'Not yet: pick a day on your quote link to book.';
    expect(await send(unasked, inWords)).toBeUndefined();
    expect(unasked.state.reply?.text).toBe(inWords);

    const asked = quoted("I can't find it, can you send the link again?");
    await runLeadTool('read_quote', { quote_ref: null }, ALL, asked);
    expect(await send(asked, `Here it is again: ${link}`)).toBeUndefined();
  });

  // Ruling 274: between the quote link and the booking the desk answers about the sent quote and
  // points to the link. Golden scenario 143, turn 2: asked for a day just after a reply that carried
  // it, the expected reply carries the link again inside its sentence.
  it('sends the quote link again inside a sentence that points to it', async () => {
    const link = 'https://quotes.invalid/q/2026-10-23-tap';
    const ctx = toolContext(
      leadCase({
        state: 'quoted',
        quote: { ref: 'q1', status: 'sent' },
        thread: thread(
          ['customer', 'When could you come and do it?'],
          ['agent', `You can pick your day on the quote link, it shows the dates that are free: ${link}`],
          ['customer', 'Can you do Saturday?'],
        ),
      }),
      {
        ports: {
          knowledge: () => [],
          readQuote: async () => ({
            ref: 'q1',
            status: 'sent',
            lines: [],
            totalPence: 26500,
            depositPence: 12850,
            link,
          }),
        },
      },
    );
    await runLeadTool('read_quote', { quote_ref: null }, ALL, ctx);
    const text = `The link shows every day we've got free, so have a look and book the one that suits: ${link}`;
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(text);
  });

  // A live run of scenario 204, 7 Dec 2026, turn 6: the reply sent the link again as its own bubble,
  // the rewrite was refused ("you're booked"), and the staged reply went with the link as a third
  // bubble.
  it('stages a reply refused for the quote link sent again without the link or the bubble it leaves empty', async () => {
    const link = 'https://quotes.invalid/q/2026-12-07-tap';
    const ctx = toolContext(
      leadCase({
        state: 'quoted',
        quote: { ref: 'q1', status: 'sent' },
        thread: thread(
          ['customer', 'Could you swap my dripping kitchen tap? NG9 1AB'],
          ['agent', `Hi Sam 👋\nYour quote is ready.\n👉 See your quote: ${link}\nHandy Services`],
          ['customer', 'Great, so am I booked in then?'],
          ['agent', 'Not quite yet: you pick your day and pay the deposit on your quote link.'],
          ['customer', "Lovely, that's me sorted then. See you Thursday?"],
        ),
      }),
      {
        ports: {
          knowledge: () => [],
          readQuote: async () => ({
            ref: 'q1',
            status: 'sent',
            lines: [],
            totalPence: 13500,
            depositPence: 3600,
            link,
          }),
        },
      },
    );
    await runLeadTool('read_quote', { quote_ref: null }, ALL, ctx);
    const sent = await runLeadTool(
      'send_message',
      {
        text: `We can't confirm that day just yet.\n\nYou pick your day on your quote link, where you'll see which days are free, and you're booked once you've paid the deposit there.\n\n${link}`,
        template: null,
      },
      ALL,
      ctx,
    );
    expect(sent.refused).toMatch(/it is staged without that line/);
    expect(ctx.state.reply?.text).toBe(
      "We can't confirm that day just yet.\n\nYou pick your day on your quote link, where you'll see which days are free, and you're booked once you've paid the deposit there.",
    );
    expect(ctx.effects.find((e) => e.kind === 'reply')).toMatchObject({ text: ctx.state.reply?.text });

    // A reply that is the link and its lead-in leaves nothing to stage.
    const bare = toolContext(ctx.leadCase, { ports: ctx.ports });
    await runLeadTool('read_quote', { quote_ref: null }, ALL, bare);
    const only = await runLeadTool(
      'send_message',
      { text: `Here it is again: ${link}`, template: null },
      ALL,
      bare,
    );
    expect(only.refused).toMatch(/leave that line out/);
    expect(bare.state.reply).toBeNull();
  });

  it('reads a quote back only to a proven contact, and only the case’s own (non-negotiable 5)', async () => {
    const tools = configFor('quoted').tools;
    const unproven = toolContext(
      leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' }, identity: { proven: false } }),
    );
    const call = await runLeadTool('read_quote', { quote_ref: null }, tools, unproven);
    expect(call.refused).toMatch(/identity is not proven/);
    expect(call.preconditions).toEqual([]);
    const other = toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }));
    expect((await runLeadTool('read_quote', { quote_ref: 'q2' }, tools, other)).refused).toMatch(/own quote/);
  });

  it.each([
    'now',
    'in May',
    'May twenty-third',
    'the twenty third of may',
    'next May',
    'nine am',
    'ten thirty',
    'quarter past nine',
    'every Thursday',
    'Thursdays',
    'tonight',
    '22 October 2027',
    '22/10/2027',
    '23 October',
    'October 23rd',
    '23.10',
    'next week',
    'Thursday morning',
    'Thursday at 9am',
    'Thursday for two hours',
  ])('refuses an unsupported temporal expression after a diary read: %s', async (when) => {
    const ctx = toolContext(leadCase(), {
      ports: { knowledge: () => [], proposeSlots: async () => [{ date: '2026-10-22', reason: null }] },
    });
    await runLeadTool('propose_slots', { within: 'this_week' }, ALL, ctx);
    expect(
      (await runLeadTool('send_message', { text: `We can come ${when}.`, template: null }, ALL, ctx)).refused,
    ).toMatch(/diary did not give/);
  });

  it.each([
    'Thursday',
    '2026-10-22',
    '22 October 2026',
    'October 22nd',
    '22/10/2026',
    '22.10.26',
    'day after tomorrow',
    'this week',
  ])('allows a supported day representation: %s', async (when) => {
    const ctx = toolContext(leadCase(), {
      ports: { knowledge: () => [], proposeSlots: async () => [{ date: '2026-10-22', reason: null }] },
    });
    await runLeadTool('propose_slots', { within: 'this_week' }, ALL, ctx);
    expect(
      (await runLeadTool('send_message', { text: `We can come ${when}.`, template: null }, ALL, ctx)).refused,
    ).toBeUndefined();
  });

  it('keeps a validated call invitation outside the scoping budget', async () => {
    const ctx = toolContext(callAsked({ questionsAsked: 5 }));
    const offered = await runLeadTool('offer_call', { when: 'now' }, ALL, ctx);
    const text = (offered.result as { wording: string }).wording;
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    const mixed = toolContext(callAsked({ questionsAsked: 5 }));
    await runLeadTool('offer_call', { when: 'now' }, ALL, mixed);
    expect(
      (await runLeadTool('send_message', { text: `${text} Is it a mixer tap?`, template: null }, ALL, mixed))
        .refused,
    ).toMatch(/question budget/);
  });

  it('does not treat modal may as a date', async () => {
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'We may need a photo of the tap.', template: null },
          ALL,
          toolContext(),
        )
      ).refused,
    ).toBeUndefined();
  });

  it('holds the question budget and never asks the same question twice', async () => {
    const spent = toolContext(leadCase({ questionsAsked: 5 }));
    expect(
      (await runLeadTool('send_message', { text: 'Is it a mixer tap?', template: null }, ALL, spent)).refused,
    ).toMatch(/question budget of 5 is spent/);
    const asked = toolContext(
      leadCase({
        brief: {
          category: 'tap_replacement',
          fields: { job_type: { value: 'replace tap', confidence: 0.9, evidence: 1 } },
          questions: [],
        },
        thread: thread(['customer', 'Tap drips'], ['agent', 'Is it a mixer tap?'], ['customer', 'Not sure']),
      }),
    );
    expect(
      (await runLeadTool('send_message', { text: 'Thanks. Is it a mixer tap?', template: null }, ALL, asked))
        .refused,
    ).toMatch(/was asked already/);
    expect(
      (await runLeadTool('send_message', { text: 'One? Two? Three?', template: null }, ALL, toolContext()))
        .refused,
    ).toMatch(/at most 2 questions/);
  });

  // The live sweep, 26 Oct 2026: two questions in one reply, a photo ask beside two more, and the
  // postcode asked beside a first photo ask.
  it('asks one question a reply and keeps media requests and the postcode on their own', async () => {
    const ask = async (text: string, c: LeadCase = underway()) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c))).refused;
    expect(
      await ask('Which edges need doing, just along the wall tiles?\n\nRoughly how long a run is it?'),
    ).toMatch(/"Roughly how long a run is it\?" is a second question: one question a reply/);
    expect(await ask('No problem. Is it just the one door, and is it an internal door?')).toBeUndefined();
    // A first reply asks the one question that matters most (a live run of scenario 219, 6 Dec 2026).
    const first = leadCase({
      thread: thread([
        'customer',
        "Hi, could I get a quote to fit a new kitchen tap please? I've already bought it. NG7 2QP",
      ]),
    });
    expect(
      await ask(
        'Happy to quote that.\n\nIs there clear access under the sink, and is there an isolation valve there to turn the water off?',
        first,
      ),
    ).toMatch(
      /"Is there an isolation valve there to turn the water off\?" is a second question: your first reply asks the one question that matters most/,
    );
    expect(await ask('Happy to quote that.\n\nIs there clear access under the sink?', first)).toBeUndefined();
    // The hidden price detail waits for the gate's own question (a live run of scenario 220 on main, 6 Dec
    // 2026: the valve asked first left access under the sink to be asked once the photo came).
    const tapBrief = (fields: Record<string, unknown> = {}): LeadCase['brief'] => ({
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'fit kitchen tap', confidence: 0.95, evidence: 1 },
        postcode: { value: 'NG9 4LR', confidence: 0.95, evidence: 1 },
        ...fields,
      },
      questions: [],
    });
    const valve =
      "Happy to quote that, and using the tap you've bought is fine. Is there a working isolation valve under the sink to turn the water off for the tap?";
    expect(await ask(valve, { ...first, brief: tapBrief() })).toMatch(
      /asks the hidden price detail, which comes once scoping needs nothing more: ask about under_sink_access \(Clear access under the sink\) first/,
    );
    const access = { under_sink_access: { value: true, confidence: 0.9, evidence: 1 } };
    expect(await ask(valve, { ...first, brief: tapBrief(access) })).toBeUndefined();
    // A question about the job's size is the gate's own, though its words fit a hidden detail's (scripted
    // scenario 155: "How many walls is it?" for wallpapering, against the wall detail's "walls").
    const papering = {
      ...underway('Do you do wallpapering?'),
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: 'hang wallpaper', confidence: 0.9, evidence: 3 } },
        questions: [],
      },
    };
    expect(await ask('Yes, we do wallpapering. Are the walls plasterboard or brick?', papering)).toMatch(
      /asks the hidden price detail/,
    );
    expect(await ask('Yes, we do wallpapering. How many walls is it?', papering)).toBeUndefined();
    // A word naming the job itself is not the detail (golden 183: "the valve itself" on a radiator valve
    // job asks where it leaks, not about an isolation valve).
    const radiator = leadCase({
      thread: thread([
        'customer',
        "Hiya, the radiator valve in the living room is dripping. It's the valve at the bottom of the radiator, not the boiler or anything gas",
      ]),
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: 'repair leaking radiator valve', confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });
    expect(
      await ask(
        'Hi, this is Handy 👋 We can sort that for you.\n\nIs it dripping from the valve itself, or where it joins the pipe?',
        radiator,
      ),
    ).toBeUndefined();
    expect(
      await ask(
        'Hi, this is Handy 👋 We can sort that for you.\n\nIs there an isolation valve on the pipe to turn the water off?',
        radiator,
      ),
    ).toMatch(/asks the hidden price detail/);
    // Once the desk has asked about the job, the detail is the next step's to order: an answer given in
    // words may not be on the brief yet (golden 209: "plenty of room under the sink", not yet recorded).
    const answered = leadCase({
      thread: thread(
        ['customer', "Hi, can you replace my kitchen tap? I've bought a new mixer tap already"],
        ['agent', 'Is the old one a mixer, or two separate taps?'],
        ['customer', "It's a mixer, and there's plenty of room under the sink"],
      ),
      brief: tapBrief(),
    });
    expect(
      await ask('Thanks. Is there a working isolation valve under the sink to turn the water off?', answered),
    ).toBeUndefined();
    expect(
      await ask(
        'If you can send a photo of the tap, that helps us price it.\n\nIs it a mixer, and is it leaking at the base?',
      ),
    ).toMatch(/a photo or video ask goes on its own/);
    expect(
      await ask('If you can send a photo of the tap, that helps us price it.\n\nIs it a mixer tap?'),
    ).toMatch(/a photo or video ask goes on its own/);
    expect(await ask('Could you send a photo of the tap?')).toBeUndefined();
    const scoped = underway('The kitchen tap drips, it is a mixer and I have the new one');
    expect(
      await ask(
        "Lovely. If you can send a photo of the tap, that helps us price it.\n\nWhat's the postcode for the job?",
        scoped,
      ),
    ).toMatch(/a photo or video ask goes on its own/);
    expect(await ask("Lovely, thanks.\n\nWhat's the postcode for the job?", scoped)).toBeUndefined();
  });

  // HAO-828: the customer's 9 Dec lead was refused for asking to "record a short video".
  it('reads a request to record, film or make a video as a media ask, and not a mention of one', () => {
    for (const ask of [
      'Could you record a short video of the tap?',
      'Please film a video of the leak for us.',
      'Can you do a quick video of the sink?',
      'A video walkthrough of the room would be useful.',
      'A video of the pipes would be really helpful.',
      'Getting a video of it running would be great.',
    ])
      expect(RE_MEDIA_ASK.test(ask), ask).toBe(true);
    for (const not of ['We have a video on our website.', 'Is it a mixer tap?', 'The tap is great.'])
      expect(RE_MEDIA_ASK.test(not), not).toBe(false);
  });

  // The postcode ask's invitation (prompt.ts, "Invitations") rides inside the ask's own sentence, so
  // it still counts as the one ask it was: no second question, and the postcode alone.
  it('takes the postcode ask with its invitation as the same single ask', async () => {
    const ask = async (text: string, c: LeadCase = underway()) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c))).refused;
    const video = 'If you can send a quick video of the tap, talking us through it, that helps us price it.';
    expect(jobDetailAsks(POSTCODE_ASK_INVITING)).toEqual([POSTCODE_ASK_INVITING]);
    expect(jobDetailAsks(video)).toEqual([]);
    expect(RE_MEDIA_ASK.test(video)).toBe(true);
    expect(await ask(`Lovely, thanks.\n\n${video}`)).toBeUndefined();
    const scoped = underway('The kitchen tap drips, it is a mixer and I have the new one');
    expect(await ask(`Lovely, thanks.\n\n${POSTCODE_ASK_INVITING}`, scoped)).toBeUndefined();
    expect(await ask(`${video}\n\n${POSTCODE_ASK_INVITING}`, scoped)).toMatch(
      /a photo or video ask goes on its own/,
    );
  });

  // The local messaging bench, 5 Nov 2026: "I've moved into a new house" was on the thread, and the
  // postcode ask still said "whether that's your own home or one you rent out or manage?".
  it('refuses the invitation in the postcode ask once the case says whose place it is', async () => {
    const said = {
      ...underway('The kitchen tap drips, it is a mixer and I have the new one'),
      whosePlaceSaid: true,
    };
    const ask = async (text: string) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(said))).refused;
    expect(await ask(`Lovely, thanks.\n\n${POSTCODE_ASK_INVITING}`)).toMatch(
      /the thread already says whose place it is/,
    );
    expect(await ask("Lovely.\n\nWhat's the postcode, if it's your own home or one you rent out?")).toMatch(
      /the thread already says whose place it is/,
    );
    expect(await ask(`Lovely, thanks.\n\n${POSTCODE_ASK}`)).toBeUndefined();
  });

  // Whose place it is comes from the case (the one rule, `whosePlaceSaid`), never a word list over
  // the thread: the extraction pass reads "I've moved into a new house" as their own home.
  it.each([
    ["I've moved into a new house and I've got 3x large windows I want them fitting on", true, false],
    ["I've moved into a new house and I've got 3x large windows I want them fitting on", false, true],
    ['Can you build my flat-pack wardrobe and let me know the price?', false, true],
  ])('with "%s" and whose place said %s, the invitation is due %s', (text, said, due) => {
    expect(postcodeInviteDue({ ...underway(text), whosePlaceSaid: said })).toBe(due);
  });

  it('never invites whose place it is twice', () => {
    const c = leadCase({
      thread: thread(
        ['customer', 'The kitchen tap drips all the time'],
        ['agent', `Lovely.\n\n${POSTCODE_ASK_INVITING}`],
        ['customer', 'NG5'],
      ),
    });
    expect(postcodeInviteDue(c)).toBe(false);
  });

  it('records only fields the thread said, never a price, never from the agent’s own words', async () => {
    const ctx = toolContext(
      leadCase({ thread: thread(['customer', 'Mixer tap, single lever'], ['agent', 'Thanks']) }),
    );
    const args = (key: string, value: string, n: number) => ({
      category: 'tap_replacement',
      fields: [{ key, value, confidence: 0.9, evidence_message: n }],
    });
    expect((await runLeadTool('update_brief', args('tap_type', 'mixer', 2), ALL, ctx)).refused).toMatch(
      /not something the customer/,
    );
    expect((await runLeadTool('update_brief', args('job_type', '£80', 1), ALL, ctx)).refused).toMatch(
      /never holds a price/,
    );
    expect(
      (await runLeadTool('update_brief', args('tap_type', 'mixer', 1), ALL, ctx)).refused,
    ).toBeUndefined();
    expect(
      (await runLeadTool('update_brief', args('under_sink_access', 'yes', 1), ALL, ctx)).refused,
    ).toBeUndefined();
    expect(ctx.leadCase.brief.fields).toMatchObject({
      tap_type: { value: 'mixer', confidence: 0.9, evidence: 1 },
      under_sink_access: { value: true },
    });
  });

  it.each(['job_type', 'postcode'] as const)(
    'refuses ready without the conversation prerequisite %s',
    async (missing) => {
      const fields = {
        job_type: { value: 'replace tap', confidence: 0.9, evidence: 1 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
        tap_type: { value: 'mixer', confidence: 0.9, evidence: 1 },
        under_sink_access: { value: true, confidence: 0.9, evidence: 1 },
      };
      const remaining = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== missing));
      const ctx = toolContext(
        leadCase({ brief: { category: 'tap_replacement', fields: remaining, questions: [] } }),
        { ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) } },
      );
      expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toMatch(
        missing === 'postcode' ? /location\/postcode/ : /job type/,
      );
      expect(ctx.effects).toEqual([]);
    },
  );

  it.each(['ready_first', 'reply_first'] as const)(
    'allows a validated invitation with readiness in %s order',
    async (order) => {
      const when = 'now' as const;
      const context = () =>
        toolContext(callAsked({ jobType: 'replace tap', location: 'NG9 2AB' }), {
          ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) },
        });
      const ctx = context();
      const offered = await runLeadTool('offer_call', { when }, ALL, ctx);
      expect(offered.refused).toBeUndefined();
      const text = (offered.result as { wording: string }).wording;
      const ready = () => runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx);
      const reply = () => runLeadTool('send_message', { text, template: null }, ALL, ctx);
      for (const action of order === 'ready_first' ? [ready, reply] : [reply, ready]) {
        expect((await action()).refused).toBeUndefined();
      }
      expect(ctx.effects).toContainEqual({ kind: 'transition', to: 'ready', autonomy: 'auto' });
      expect(ctx.state.reply?.text).toBe(text);

      const mixed = context();
      await runLeadTool('offer_call', { when }, ALL, mixed);
      if (order === 'ready_first') {
        expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, mixed)).refused).toBeUndefined();
        expect(
          (
            await runLeadTool(
              'send_message',
              { text: `${text} Is it a mixer tap?`, template: null },
              ALL,
              mixed,
            )
          ).refused,
        ).toMatch(/ready/);
      } else {
        expect(
          (
            await runLeadTool(
              'send_message',
              { text: `${text} Is it a mixer tap?`, template: null },
              ALL,
              mixed,
            )
          ).refused,
        ).toBeUndefined();
        expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, mixed)).refused).toMatch(
          /question is open/,
        );
      }
    },
  );

  it('moves a case to ready only when the gate passes, closes work we do not do, and refuses the rest', async () => {
    const tools = ALL;
    const noGate = toolContext();
    expect((await runLeadTool('transition', { to_stage: 'ready' }, tools, noGate)).refused).toMatch(
      /gate is not wired/,
    );
    const failing = toolContext(leadCase(), {
      ports: { knowledge: () => [], gate: () => ({ pass: false, missing: ['tap_type'] }) },
    });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, tools, failing)).refused).toMatch(
      /missing tap_type/,
    );
    const passing = toolContext(leadCase({ jobType: 'replace tap', location: 'NG9 2AB' }), {
      ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) },
    });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, tools, passing)).refused).toBeUndefined();
    expect(passing.effects).toEqual([{ kind: 'transition', to: 'ready', autonomy: 'auto' }]);
    const out = toolContext();
    expect(
      (await runLeadTool('transition', { to_stage: 'not_serviceable' }, tools, out)).refused,
    ).toBeUndefined();
    expect(out.effects).toEqual([{ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' }]);
    expect((await runLeadTool('transition', { to_stage: 'booked' }, tools, toolContext())).refused).toMatch(
      /by a person or a payment/,
    );
  });

  // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026): no call time is booked.
  it('offers no call out of hours, and no morning to ring', async () => {
    const ctx = toolContext(callAsked({ workingHours: false }));
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toMatch(/no time is booked/);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'Shall we give you a ring tomorrow morning?', template: null },
          ALL,
          ctx,
        )
      ).refused,
    ).toMatch(/diary did not give|call invitation needs offer_call/);
  });

  it('offers the call first, once the job is described, never on the first reply (rulings 250, 258, 266)', async () => {
    const described = leadCase({
      thread: thread(
        ['customer', 'My kitchen tap drips all the time. NG9 2AB'],
        ['agent', 'Is it a mixer tap?'],
        ['customer', "Yes, a mixer, it's hard to explain in writing"],
      ),
    });
    // Unasked, once the chat cannot scope the job (ruling 289): the call is offered.
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(described))).refused,
    ).toBeUndefined();
    // Never on the first reply to an enquiry, unless they asked.
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext())).refused).toMatch(
      /not on your first reply/,
    );
    // "a ring doorbell" is a job, not a call.
    const doorbell = leadCase({ thread: thread(['customer', 'I need a ring doorbell fitting']) });
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(doorbell))).refused).toMatch(
      /not on your first reply/,
    );
    // Asked in their own words, or read by the router as a call request: offered on the first reply too.
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(callAsked()))).refused,
    ).toBeUndefined();
    const routed = leadCase({ requests: [{ id: 'r1', intent: 'asking_for_call', words: 'can we talk' }] });
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(routed))).refused,
    ).toBeUndefined();
    // Not to someone who has already spoken to a person (ruling 259), unless they ask.
    expect(
      (
        await runLeadTool(
          'offer_call',
          { when: 'now' },
          ALL,
          toolContext({ ...described, spokeToPerson: true }),
        )
      ).refused,
    ).toMatch(/already spoken to you/);
    // Once a conversation: an offer standing or taken is not made again, even when they ask.
    expect(
      (
        await runLeadTool(
          'offer_call',
          { when: 'now' },
          ALL,
          toolContext({ ...described, callOffered: true }),
        )
      ).refused,
    ).toMatch(/already been offered/);
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(callAsked({ callOffered: true }))))
        .refused,
    ).toMatch(/already been offered/);
  });

  it('offers the call again to a customer who turned it down only when they ask (ruling 250)', async () => {
    const declined = {
      thread: thread(
        ['customer', 'My kitchen tap drips all the time. NG9 2AB'],
        ['agent', 'Fancy a quick call?'],
        ['customer', "No thanks, I'll send photos"],
      ),
      callOffered: true,
      callDeclined: true,
    };
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(leadCase(declined)))).refused,
    ).toMatch(/already been offered/);
    const askedAfter = leadCase({
      ...declined,
      thread: thread(
        ['customer', 'My kitchen tap drips all the time. NG9 2AB'],
        ['agent', 'Fancy a quick call?'],
        ['customer', "No thanks, I'll send photos"],
        ['agent', 'No worries.'],
        ['customer', 'Actually can you give me a ring?'],
      ),
    });
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(askedAfter))).refused,
    ).toBeUndefined();
  });

  it('asks for photos on several jobs only once the call is turned down or left, never ahead of it (rulings 250, 266, 270)', async () => {
    const photo = 'If you can send a photo of the tap, that would help us price it.';
    const described = {
      thread: thread(
        ['customer', 'My kitchen tap drips all the time and I need a picture hung. NG9 2AB'],
        ['agent', 'Is it a mixer tap?'],
        ['customer', "Yes, a mixer, it's hard to explain in writing"],
      ),
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: 'fix tap; hang picture', confidence: 0.95, evidence: 1 } },
        questions: [],
      },
      callFirst: true,
    };
    // The call still to come: no photo ask.
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: photo, template: null },
          ALL,
          toolContext(leadCase(described)),
        )
      ).refused,
    ).toMatch(/call first/);
    // Not in the same reply as the offer either.
    const offering = toolContext(leadCase(described));
    await runLeadTool('offer_call', { when: 'now' }, ALL, offering);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `${photo}\n\nFancy a quick call?`, template: null },
          ALL,
          offering,
        )
      ).refused,
    ).toMatch(/call offer goes on its own/);
    // Once offered (declined or unanswered), or with no call to offer, the photo ask goes.
    for (const over of [
      { callOffered: true },
      { prefersText: true },
      { spokeToPerson: true },
      { callFirst: false },
    ])
      expect(
        (
          await runLeadTool(
            'send_message',
            { text: photo, template: null },
            ALL,
            toolContext(leadCase({ ...described, ...over })),
          )
        ).refused,
      ).toBeUndefined();
    // A job the chat can scope gets no call (ruling 289): the photo ask goes once it is described.
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: photo, template: null },
          ALL,
          toolContext(
            leadCase({
              ...described,
              brief: { category: null, fields: {}, questions: [] },
              thread: thread(
                ['customer', 'My kitchen tap drips all the time. NG9 2AB'],
                ['agent', 'Is it a mixer tap?'],
                ['customer', 'Yes, a mixer'],
              ),
            }),
          ),
        )
      ).refused,
    ).toBeUndefined();
    // A thanks for a photo they sent is no ask.
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'Thanks for the photo, that helps.', template: null },
          ALL,
          toolContext(leadCase(described)),
        )
      ).refused,
    ).toBeUndefined();
  });

  it('lets a reply carry one wave, smile or laugh, and none in a serious message (ruling 264)', async () => {
    const send = async (text: string, ctx = toolContext()) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused;
    expect(await send('Hi 👋')).toBeUndefined();
    expect(await send('No worries 🙂')).toBeUndefined();
    expect(await send('Ha, fair enough 😂')).toBeUndefined();
    expect(await send('Lovely 👍')).toMatch(/not one of ours/);
    expect(await send('Hi 👋 Lovely 🙂')).toMatch(/one emoji at most/);
    const escalated = toolContext();
    escalated.effects.push({ kind: 'escalate', target: 'ben', reason: 'complaint', note: 'unhappy' });
    expect(await send("Sorry to hear that, I'll look into it 🙂", escalated)).toMatch(/serious message/);
  });

  // Ruling 271 (golden conversation 118), under the owner's approved plan: work we do not do is
  // declined by the desk, on a turn that turns the case away or notes the work for Ben.
  it('says the honest no to work we do not take on only on a turn that turns it away or notes it', async () => {
    const no = "A full re-roof isn't something we take on, sorry.";
    const send = async (text: string, ctx = toolContext()) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused;
    expect(await send(no)).toMatch(/is a claim about the business/);
    const turnedAway = () => {
      const ctx = toolContext();
      ctx.effects.push({ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' });
      return ctx;
    };
    const noted = () => {
      const ctx = toolContext();
      ctx.effects.push({ kind: 'flag_human', reason: 'question_for_ben', note: 'a full re-roof' });
      return ctx;
    };
    expect(await send(no, turnedAway())).toBeUndefined();
    expect(await send("We don't do roofs, but the tap we can sort.", noted())).toBeUndefined();
    // The no carries nothing else about the business with it.
    expect(await send(`${no} We're fully insured for smaller jobs.`, turnedAway())).toMatch(
      /is a claim about the business/,
    );
  });

  it('refuses an empty, one-character or wordless reply or bubble, and stages nothing', async () => {
    const send = async (text: string, ctx = toolContext()) => {
      const refused = (await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused;
      if (refused) expect(ctx.state.reply).toBeFalsy();
      return refused;
    };
    expect(await send('')).toMatch(/needs words/);
    expect(await send('  \n\n ')).toMatch(/needs words/);
    expect(await send('x')).toMatch(/"x" is not a message/);
    expect(await send('?')).toMatch(/not a message/);
    expect(await send('x.')).toMatch(/not a message/);
    expect(await send('Lovely, thanks for that.\n\n.')).toMatch(/"\." is not a message/);
    expect(await send('Hi')).toBeUndefined();
    expect(await send('👋\n\nWhat are the jobs you’ve got in mind?')).toBeUndefined();
  });

  it('moves a case to ready only with a postcode on the brief, asked last (ruling 264)', async () => {
    const scoped = (fields: Record<string, { value: string; confidence: number; evidence: number }>) =>
      toolContext(
        leadCase({
          thread: thread(['customer', 'Can you fit a shelf in Beeston?']),
          brief: { category: 'odd_jobs', fields, questions: [] },
        }),
        { ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) } },
      );
    const job = { value: 'fit shelf', confidence: 0.95, evidence: 1 };
    const town = { value: 'beeston', confidence: 0.95, evidence: 1 };
    expect(
      (await runLeadTool('transition', { to_stage: 'ready' }, ALL, scoped({ job_type: job, location: town })))
        .refused,
    ).toMatch(/no postcode on the brief: ask for the postcode now/);
    expect(
      (
        await runLeadTool(
          'transition',
          { to_stage: 'ready' },
          ALL,
          scoped({ job_type: job, postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 } }),
        )
      ).refused,
    ).toBeUndefined();
  });

  // Ruling 269: the desk speaks as "we", never "I" or "the handyman".
  it('refuses a reply in the first person singular or naming "the handyman"', async () => {
    for (const [text, said] of [
      ["Lovely, I'll get that priced up.", "I'll"],
      ['Could you send me a photo?', 'me'],
      ['Sorry, my mistake.', 'my'],
      ['The handyman will bring the parts.', 'The handyman'],
    ] as const)
      expect(
        (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(underway()))).refused,
        text,
      ).toContain(`"${said}"`);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: "Lovely, we'll get that priced up for you.", template: null },
          ALL,
          toolContext(),
        )
      ).refused,
    ).toBeUndefined();
  });

  it('writes bubbles of one or two sentences, the call offer last on its own, and refuses a reply too long for three', async () => {
    expect(
      asBubbles('No worries, I can do both. Have you got the doorbell already? Fancy a quick call?'),
    ).toBe('No worries, I can do both. Have you got the doorbell already?\n\nFancy a quick call?');
    expect(asBubbles('Fancy a quick call?\n\nIs that everything?')).toBe(
      'Fancy a quick call?\n\nIs that everything?',
    );
    expect(asBubbles('Lovely, thanks.\n\nWhat is the postcode?')).toBe(
      'Lovely, thanks.\n\nWhat is the postcode?',
    );
    // Three sentences in one paragraph are two bubbles: one or two sentences each (ruling 93).
    expect(asBubbles('No worries. Have you got the bracket? A photo of the wall would help.')).toBe(
      'No worries. Have you got the bracket?\n\nA photo of the wall would help.',
    );
    const ctx = toolContext(callAsked());
    await runLeadTool('offer_call', { when: 'now' }, ALL, ctx);
    expect(
      (
        await runLeadTool(
          'send_message',
          {
            text: 'No worries, we can do both. Have you got the doorbell already? Fancy a quick call?',
            template: null,
          },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(
      'No worries, we can do both. Have you got the doorbell already?\n\nFancy a quick call?',
    );
    const long = toolContext();
    const bubble =
      'Lovely, we can sort that for you and get it all priced up properly from what you have told us so far today.';
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: [bubble, bubble, bubble, bubble].join('\n\n'), template: null },
          ALL,
          long,
        )
      ).refused,
    ).toMatch(/keep it to 3 short bubbles/);
  });

  it('offers a call once, never to a text-only customer, and not out of hours', async () => {
    const ctx = toolContext(callAsked());
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toBeUndefined();
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toMatch(
      /already been offered in this conversation/,
    );
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(callAsked({ callOffered: true }))))
        .refused,
    ).toMatch(/already been offered in this conversation/);
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(callAsked({ prefersText: true }))))
        .refused,
    ).toMatch(/text only/);
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(callAsked({ workingHours: false }))))
        .refused,
    ).toMatch(/no time is booked/);
  });

  it('keeps every job the customer lists on this case: new_job opens a case only once the job is done', async () => {
    const note = 'Hang a picture on the wall';
    const scoping = toolContext();
    expect((await runLeadTool('flag_human', { reason: 'new_job', note }, ALL, scoping)).refused).toMatch(
      /stays on this case, one visit and one quote/,
    );
    const quoted = toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }));
    expect((await runLeadTool('flag_human', { reason: 'new_job', note }, ALL, quoted)).refused).toMatch(
      /changes its scope, which Ben reviews/,
    );
    expect([...scoping.effects, ...quoted.effects]).toEqual([]);
    const done = toolContext(leadCase({ state: 'post_job' }));
    expect((await runLeadTool('flag_human', { reason: 'new_job', note }, ALL, done)).result).toEqual({
      new_case: 'staged',
    });
    expect(done.effects).toEqual([{ kind: 'flag_human', reason: 'new_job', note }]);
  });

  it.each([
    ['other', 'Postcode not yet given; ask on next turn after video ask.'],
    ['question_for_ben', 'We will ask for a video of the valve next'],
    ['other', 'Ask for the postcode once the job is described'],
  ] as const)('refuses a %s flag that is our own next step (sweep s038): %s', async (reason, note) => {
    const ctx = toolContext();
    expect((await runLeadTool('flag_human', { reason, note }, ALL, ctx)).refused).toMatch(
      /flag only what Ben should know/,
    );
    expect(ctx.effects).toEqual([]);
  });

  it('keeps a flag that asks Ben to answer or decide', async () => {
    const ctx = toolContext();
    const note =
      'Customer asked for a gas boiler service; turned down as gas work. Please approve dropping it.';
    expect((await runLeadTool('flag_human', { reason: 'question_for_ben', note }, ALL, ctx)).result).toEqual({
      flagged: 'question_for_ben',
    });
    expect(ctx.effects).toEqual([{ kind: 'flag_human', reason: 'question_for_ben', note }]);
  });

  // The founder, 26 Nov 2026: a change to quoted work is asked about once and re-priced on her yes, and
  // nothing reaches Ben unless the re-price cannot be done (live runs of scenario 139, 6 Dec 2026, flagged
  // these two notes).
  it.each([
    [
      'other',
      'Customer asked to add a new back-door handle to their open quote for two internal doors. Awaiting their yes to update quote.',
    ],
    [
      'customer_request',
      'Customer asks to add fitting a new handle on the back door to their quoted job (hang two internal doors); awaiting their yes to update quote.',
    ],
  ] as const)(
    'keeps a change to her quote off Ben’s list once a turn as %s, then lets a flag about something else go',
    async (reason, change) => {
      const ctx = toolContext(
        leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent', link: 'open', change: 'confirm' } }),
      );
      expect((await runLeadTool('flag_human', { reason, note: change }, ALL, ctx)).refused).toMatch(
        /the change to their quote is ours, never Ben's: nothing is re-priced until they say yes/,
      );
      expect(ctx.effects).toEqual([]);
      const gas =
        'Customer also asked for a gas boiler service; turned down as gas work. Please approve dropping it.';
      expect(
        (await runLeadTool('flag_human', { reason: 'question_for_ben', note: gas }, ALL, ctx)).result,
      ).toEqual({
        flagged: 'question_for_ben',
      });
      expect(ctx.effects).toEqual([{ kind: 'flag_human', reason: 'question_for_ben', note: gas }]);
    },
  );

  it.each(['noop', 'n/a', 'None', '-', 'placeholder'])(
    'refuses a flag whose note is a placeholder: %s',
    async (note) => {
      const ctx = toolContext();
      expect((await runLeadTool('flag_human', { reason: 'other', note }, ALL, ctx)).refused).toMatch(
        /flag nothing/,
      );
      expect(ctx.effects).toEqual([]);
    },
  );

  it('never puts off to Ben whether we do everyday work (the bench, 22 Oct 2026)', async () => {
    const ctx = toolContext();
    const services = (await runLeadTool('business_facts', { topic: 'services' }, ALL, ctx)).result as {
      note: string;
    };
    expect(services.note).toMatch(/toilet seat/);
    expect(services.note).toMatch(/do not tell the customer Ben will confirm/);
    expect(services.note).toMatch(/not_serviceable/);
    const insurance = (await runLeadTool('business_facts', { topic: 'insurance' }, ALL, ctx)).result as {
      note: string;
    };
    expect(insurance.note).toMatch(/don't have that detail to hand/);
    expect(insurance.note).toMatch(/never promise to come back/);
    expect(insurance.note).not.toMatch(/Ben will/);
  });

  it('refuses a reply that tells the customer the desk’s own mechanics', async () => {
    for (const text of [
      "Thanks for that. I've opened the picture hanging as a separate job, and Ben will confirm whether we can do the toilet seat.",
      "I've set the picture up as its own case.",
      "I've opened it as a second job.",
      "I've filed a second case.",
      "I've flagged that for Ben.",
      "It's in the queue for Ben now.",
    ]) {
      const ctx = toolContext();
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused, text).toMatch(
        /desk's own mechanics/,
      );
      expect(ctx.state.reply).toBeNull();
    }
    const fine = toolContext();
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'For the second job, how big is the picture?', template: null },
          ALL,
          fine,
        )
      ).refused,
    ).toBeUndefined();
  });

  // The captain's bench, 23 Oct 2026: the agent sent its reply as two calls and the second, the only
  // question, was refused, so the customer who said "a few things" was asked nothing.
  it('joins a reply sent as separate calls into one reply of up to three bubbles, in order', async () => {
    const ctx = toolContext(underway('Can I get a quote for a few things? Do you do door fitting?'));
    const send = (text: string) => runLeadTool('send_message', { text, template: null }, ALL, ctx);
    const first = await send('Yes, we can get a quote together for you. Door fitting is something we do.');
    expect(first.result).toEqual({ staged: 'reply', bubbles: 1, questions: 0 });
    const second = await send('What are the few things you need doing?');
    expect(second.refused).toBeUndefined();
    expect(second.result).toEqual({ staged: 'reply', bubbles: 2, questions: 1 });
    expect(ctx.state.reply?.text).toBe(
      'Yes, we can get a quote together for you. Door fitting is something we do.\n\nWhat are the few things you need doing?',
    );
    // One reply effect, holding both bubbles: the desk sends them as one reply.
    expect(ctx.effects.filter((e) => e.kind === 'reply')).toEqual([
      { kind: 'reply', text: ctx.state.reply!.text, template: null },
    ]);
    // The whole reply again replaces it rather than doubling its first bubble.
    expect((await send(ctx.state.reply!.text)).refused).toBeUndefined();
    expect(ctx.state.reply?.text.split('\n\n')).toHaveLength(2);
    expect(
      (await send("If you can send a quick video of the room, that's best for pricing it.")).refused,
    ).toMatch(/a photo or video ask goes on its own/);
    expect(ctx.state.reply?.text.split('\n\n')).toHaveLength(2);
    expect((await send('Thanks for explaining.')).refused).toBeUndefined();
    const fourth = await send('Is the wall above the windows plasterboard or brick?');
    expect(fourth.refused).toMatch(/at most 3 bubbles and yours already has 3: stop calling tools/);
    expect(ctx.state.reply?.text.split('\n\n')).toHaveLength(3);
    const mediaOnly = toolContext(underway());
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'Could you send a photo of the tap?', template: null },
          ALL,
          mediaOnly,
        )
      ).refused,
    ).toBeUndefined();
    expect(
      (await runLeadTool('send_message', { text: 'Is it a mixer tap?', template: null }, ALL, mediaOnly))
        .refused,
    ).toMatch(/a photo or video ask goes on its own/);
    expect(mediaOnly.state.reply?.text).toBe('Could you send a photo of the tap?');
    // A joined bubble meets every guard the whole reply does.
    const asking = toolContext();
    await runLeadTool('send_message', { text: 'Is it a mixer tap?', template: null }, ALL, asking);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'Is it dripping? Is it loud?', template: null },
          ALL,
          asking,
        )
      ).refused,
    ).toMatch(/at most 2 questions/);
    expect(asking.state.reply?.text).toBe('Is it a mixer tap?');
  });

  it('never asks whether that is everything, and several jobs go to ready without it (the captain, 23 Oct 2026)', async () => {
    const brief = {
      category: 'odd_jobs',
      fields: {
        job_type: { value: 'replace toilet seat; hang picture', confidence: 0.9, evidence: 1 },
        customer_supplies_materials: { value: true, confidence: 0.9, evidence: 3 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 },
      },
      questions: [],
    };
    const ports = { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) };
    const unasked = toolContext(
      leadCase({
        brief,
        thread: thread(
          ['customer', 'A toilet seat that needs changing and a picture to put up'],
          ['agent', "What's the postcode, and have you got the new seat?"],
          ['customer', 'NG9 2AB, yes I have the seat'],
        ),
        settledQuestions: ['q2.1', 'q2.1b'],
      }),
      { ports },
    );
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, unasked)).refused).toBeUndefined();
    for (const text of [
      'Is that everything you need doing?',
      'Just checking, is there anything else on the list besides the seat and the picture?',
      "Lovely. Is that everything, and what's the postcode?",
    ]) {
      const ctx = toolContext(leadCase({ brief, thread: unasked.leadCase.thread }), { ports });
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toMatch(
        /never ask whether that is everything/,
      );
      expect(ctx.state.reply).toBeNull();
    }
    // Asked on an older thread, it waits on nothing: the case still moves on.
    const asked = toolContext(
      leadCase({
        brief,
        thread: thread(
          ['customer', 'A toilet seat that needs changing and a picture to put up'],
          ['agent', 'Happy to do both on one visit. Is that everything?'],
          ['customer', 'NG9 2AB, and I have the seat'],
        ),
      }),
      { ports },
    );
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, asked)).refused).toBeUndefined();
    // One job needs no check.
    const one = toolContext(
      leadCase({
        brief: {
          ...brief,
          fields: { ...brief.fields, job_type: { ...brief.fields.job_type, value: 'hang picture' } },
        },
      }),
      { ports },
    );
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, one)).refused).toBeUndefined();
  });

  // The captain's bench, 23 Oct 2026: odd_jobs gated on job_type and supply alone, so three doors,
  // two curtain poles and a room to paint went to the postcode with nothing asked about them.
  it('scopes each job on a list from its own kind of work before the postcode is asked', async () => {
    const jobs = 'fit door; fit curtain pole; paint room';
    expect(
      listedJobs(GATE_TAXONOMY, 'odd_jobs', `${jobs}; fix sticking door; mount tv; fit ring doorbell`).map(
        (j) => j.category?.id ?? null,
      ),
    ).toEqual(['door_fitting', 'curtain_poles', 'painting', 'door_repair', 'tv_mounting', null]);
    const c = leadCase({
      thread: thread(
        ['customer', 'I have 3 doors to fit, 2x curtain poles to fit and a room to paint. Im in ng7'],
        ['agent', 'Do you have the doors, curtain poles and paint already?'],
        ['customer', 'yes I have the stuff'],
      ),
      brief: {
        category: 'odd_jobs',
        fields: {
          job_type: { value: jobs, confidence: 0.95, evidence: 1 },
          customer_supplies_materials: { value: true, confidence: 0.95, evidence: 3 },
        },
        questions: [],
      },
      settledQuestions: ['q2.1'],
      questionsAsked: 1,
    });
    expect(caseQuestionBudget(c, configFor('chat_scoping'))).toBe(8);
    const ask = async (text: string) =>
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c))).refused;
    expect(await ask("Lovely, that makes it simpler. What's the full postcode?")).toMatch(
      /the postcode is asked last, once every job is scoped, and the brief still needs door_type__.*existing_frames__.*paint_surfaces__.*room_size__/,
    );
    expect(await ask('Lovely. Are the doors internal ones, going into the existing frames?')).toBeUndefined();
    // The list's brief takes each kind of work's fields, and only the values the taxonomy lists.
    const ctx = toolContext(c);
    const fact = (key: string, value: string | boolean) => ({
      key,
      job: key === 'door_type' || key === 'existing_frames' ? 1 : key === 'wall_type' ? 2 : 3,
      value,
      confidence: 0.9,
      evidence_message: 3,
    });
    const recorded = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [
          fact('door_type', 'internal, pine'),
          fact('existing_frames', true),
          fact('wall_type', 'wallpaper'),
          fact('paint_surfaces', 'walls and ceiling'),
          fact('room_size', 'about 4m by 3m'),
        ],
      },
      ALL,
      ctx,
    );
    expect(recorded.result).toMatchObject({
      dropped: [jobFieldKey('wall_type', 'fit curtain pole')],
      recorded: [
        jobFieldKey('door_type', 'fit door'),
        jobFieldKey('existing_frames', 'fit door'),
        jobFieldKey('paint_surfaces', 'paint room'),
        jobFieldKey('room_size', 'paint room'),
      ],
    });
    // The wall above a window is assumed solid, never needed (taxonomy version 8), so every job is scoped.
    expect(scopingStillNeeded(c)).toEqual([]);
    expect(renderCase(c, 'inbound', configFor('chat_scoping'))).toMatch(
      /- Job 2: fit curtain pole \(curtain_poles\): nothing more of its own[\s\S]*Scoping still needs: nothing the gate asks for/,
    );
    c.brief.fields[jobFieldKey('wall_type', 'fit curtain pole')] = {
      value: 'brick',
      confidence: 0.9,
      evidence: 3,
    };
    // Every job scoped, the one video ask still comes first (rulings 265, 270, 282); with a photo
    // from them on the thread, the postcode is next.
    expect(await ask("Lovely, that's everything on the jobs. What's the full postcode?")).toMatch(
      /ask for the video first/,
    );
    c.thread[2]!.media = [
      { id: 'the-stuff', kind: 'image', description: 'Three doors and two curtain poles' },
    ];
    expect(await ask("Lovely, that's everything on the jobs. What's the full postcode?")).toBeUndefined();
    expect(renderCase(c, 'inbound', configFor('chat_scoping'))).toMatch(/Scoping still needs: nothing/);
  });

  it('reports a hand-over as made only once it is made', async () => {
    const calls: string[] = [];
    const ctx = toolContext(leadCase({ quote: { ref: 'q1', status: 'sent' } }), {
      ports: {
        knowledge: () => [],
        escalate: async (input) => {
          calls.push(input.target);
          return { ok: false, reason: 'dispatch failed' };
        },
      },
    });
    const input = { target: 'ben', reason: 'complaint', note: 'Unhappy with the work.' };
    expect((await runLeadTool('escalate', input, ALL, ctx)).refused).toBe('dispatch failed');
    expect(ctx.effects).toEqual([]);
    ctx.ports.escalate = async (input) => {
      calls.push(input.target);
      return { ok: true };
    };
    expect((await runLeadTool('escalate', input, ALL, ctx)).refused).toBeUndefined();
    expect(calls).toEqual(['ben', 'ben']);
    expect(ctx.effects).toEqual([{ kind: 'escalate', ...input }]);
  });

  // The owner's approved list of what reaches Ben; every other matter is the desk's.
  it.each(['complaint', 'legal', 'refund', 'abuse', 'minor', 'identity'])('hands Ben %s', async (reason) => {
    const ctx = toolContext(leadCase(), {
      ports: { knowledge: () => [], escalate: async () => ({ ok: true }) },
    });
    const input = { target: 'ben', reason, note: 'The customer raised it in their last message.' };
    expect((await runLeadTool('escalate', input, ALL, ctx)).refused).toBeUndefined();
    expect(ctx.effects).toEqual([{ kind: 'escalate', ...input }]);
  });

  it.each([
    ['ben', 'pricing'],
    ['ben', 'safety'],
    ['ben', 'other'],
    ['ben', 'quote_clarification'],
    ['handyman', 'quote_clarification'],
  ])('refuses a hand-over to %s for %s', async (target, reason) => {
    const dispatched: string[] = [];
    const ctx = toolContext(leadCase({ quote: { ref: 'q1', status: 'sent' } }), {
      ports: {
        knowledge: () => [],
        escalate: async (hand) => {
          dispatched.push(hand.reason);
          return { ok: true };
        },
      },
    });
    const input = { target, reason, note: 'The customer raised it in their last message.' };
    expect((await runLeadTool('escalate', input, ALL, ctx)).refused).toMatch(/do not fit escalate/);
    expect(dispatched).toEqual([]);
    expect(ctx.effects).toEqual([]);
  });
});

const INSURANCE = {
  versionId: 'insurance-v1',
  key: 'insurance',
  topic: 'insurance' as const,
  question: 'Are you insured?',
  words: 'Yes, we are fully insured with public liability cover through AXA.',
};

describe('the knowledge base as the lead reads it', () => {
  it('answers a business_facts topic only from the approved entries it is handed', async () => {
    expect(approvedFacts([INSURANCE], 'insurance')).toEqual([{ key: 'insurance', answer: INSURANCE.words }]);
    expect(approvedFacts([INSURANCE], 'hours')).toEqual([]);
    const ctx = toolContext(leadCase(), { ports: { knowledge: () => [INSURANCE] } });
    expect((await runLeadTool('business_facts', { topic: 'insurance' }, ALL, ctx)).result).toEqual({
      topic: 'insurance',
      answers: [{ key: 'insurance', answer: INSURANCE.words }],
    });
  });

  it('puts every entry it is handed, into one stable block', () => {
    const block = knowledgeBlock([INSURANCE]);
    expect(block).toContain(`[kb:insurance] Are you insured? ${INSURANCE.words}`);
    expect(block).not.toContain('[kb:services_scope]');
    expect(knowledgeBlock([INSURANCE])).toBe(block);
    // A draft is never handed in, so its words never reach the block.
    expect(knowledgeBlock([])).not.toContain('AXA');
  });

  it('reads citations out of a reply and leaves the customer the words alone', () => {
    const text =
      'Yes, fully insured. [kb:insurance] Is the tap dripping?\n\nWe supply the parts [kb:materials]';
    expect(citationsIn(text)).toEqual(['insurance', 'materials']);
    expect(withoutCitations(text)).toBe('Yes, fully insured. Is the tap dripping?\n\nWe supply the parts');
  });

  it('has a seeded entry for every topic its eval set asks about', () => {
    for (const c of evalSet.cases) {
      expect(FACT_TOPICS).toContain(c.topic);
      expect(
        KNOWLEDGE_BASE_SEED.entries.some((e) => e.topic === c.topic),
        c.question,
      ).toBe(true);
    }
  });
});

// The founder's quote review of 28 Nov 2026: asked how we price, the desk sent a sentence of its own
// ("we price each job from the details you give us") instead of the knowledge base's answer.
describe('a reply about how we price', () => {
  const PRICING = {
    versionId: 'pricing-v1',
    key: 'how_pricing_works',
    topic: 'pricing' as const,
    question: 'How do you price jobs?',
    words: 'We price by the job: a fixed price up front, worked out from the job.',
  };
  const OWN = 'We price each job from the details you give us.';
  const asked = (entries: (typeof PRICING)[]) =>
    toolContext(leadCase({ thread: thread(['customer', 'Do you charge by the hour?']) }), {
      ports: { knowledge: () => entries },
    });
  const send = (c: ReturnType<typeof asked>, text: string) =>
    runLeadTool('send_message', { text, template: null }, ALL, c);

  it('answers from the approved pricing entry', async () => {
    const c = asked([PRICING]);
    expect((await runLeadTool('business_facts', { topic: 'pricing' }, ALL, c)).result).toEqual({
      topic: 'pricing',
      answers: [{ key: PRICING.key, answer: PRICING.words }],
    });
    expect((await send(c, `${PRICING.words} [kb:${PRICING.key}]`)).refused).toBeUndefined();
    expect(c.state.reply?.text).toBe(PRICING.words);
  });

  it.each([
    OWN,
    `${PRICING.words} [kb:${PRICING.key}] ${OWN}`,
    `${PRICING.words} [kb:${PRICING.key}] We charge for the whole job and never by the hour.`,
  ])('refuses a sentence of the model’s own, entry or not: %s', async (text) => {
    const c = asked([PRICING]);
    expect((await send(c, text)).refused).toMatch(/how we price.*\[kb:how_pricing_works\]/);
    expect(c.state.reply).toBeNull();
  });

  it('says honestly that we do not have it, and nothing more, with no approved entry', async () => {
    const c = asked([]);
    const facts = (await runLeadTool('business_facts', { topic: 'pricing' }, ALL, c)).result as {
      note: string;
    };
    expect(facts.note).toMatch(/We don't have that detail to hand\..*fact_not_approved/);
    expect(
      (await send(c, `We don't have that detail to hand, but we price each job as it comes.`)).refused,
    ).toMatch(/how we price/);
    expect((await send(c, "We don't have that detail to hand.")).refused).toBeUndefined();
  });
});

// The founder's quote review of 28 Nov 2026: the desk asked a customer a board's profile and
// thickness and what was under the floor, which they would not know.
describe('a question only a trade can judge', () => {
  it.each([
    'Are the boards tongue and groove or square edge?',
    'What thickness are the boards?',
    'What is under the boards: joists or a solid concrete base?',
  ])('is never sent to the customer: %s', async (question) => {
    const c = toolContext(leadCase({ thread: thread(['customer', 'Can you refit my floorboards?']) }));
    const run = await runLeadTool('send_message', { text: question, template: null }, ALL, c);
    expect(run.refused).toMatch(/cannot be expected to judge/);
    expect(c.state.reply).toBeNull();
  });
});

describe('a business claim in a reply', () => {
  const ctx = () => toolContext(leadCase(), { ports: { knowledge: () => [INSURANCE] } });

  it('passes when it cites an approved entry, and the citation is taken out before staging', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: `${INSURANCE.words} [kb:insurance]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toBeUndefined();
    expect(c.state.reply?.text).toBe(INSURANCE.words);
    expect(c.state.cited).toEqual(['insurance']);
  });

  it.each([
    'We are fully insured. [kb:materials]',
    'We supply materials. [kb:materials] We are fully insured.',
    'We supply materials. [kb:materials]\n\nWe are fully insured.',
  ])('refuses uncovered claims despite an approved citation: %s', async (text) => {
    const c = toolContext(leadCase(), {
      ports: {
        knowledge: () => [
          {
            ...INSURANCE,
            key: 'materials',
            words: 'We supply materials.',
          },
        ],
      },
    });
    const run = await runLeadTool('send_message', { text, template: null }, ALL, c);
    expect(run.refused).toMatch(/claim about the business/);
    expect(c.state.reply).toBeNull();
  });

  it('checks claims in appended bubbles without reusing an earlier citation as cover', async () => {
    const c = ctx();
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `${INSURANCE.words} [kb:insurance]`, template: null },
          ALL,
          c,
        )
      ).refused,
    ).toBeUndefined();
    const run = await runLeadTool('send_message', { text: 'We supply materials.', template: null }, ALL, c);
    expect(run.refused).toMatch(/claim about the business/);
    expect(c.state.reply?.text).toBe(INSURANCE.words);
  });

  it.each(['£15,', '£2,500,', '£2M,', '£2.5 million,'])(
    'accepts punctuation in verbatim approved wording: %s',
    async (amount) => {
      const words = `The fee is ${amount} payable when moving the booking.`;
      const c = toolContext(leadCase(), { ports: { knowledge: () => [{ ...INSURANCE, words }] } });
      const run = await runLeadTool(
        'send_message',
        { text: `${words} [kb:insurance]`, template: null },
        ALL,
        c,
      );
      expect(run.refused).toBeUndefined();
      expect(c.state.reply?.text).toBe(words);
    },
  );

  it('refuses a paraphrase even with the correct citation', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: 'We are fully insured. [kb:insurance]', template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(/claim about the business/);
    expect(c.state.reply).toBeNull();
  });

  it('accepts two verbatim approved answers in appended bubbles', async () => {
    const materials = { ...INSURANCE, key: 'materials', words: 'We supply materials.' };
    const c = toolContext(leadCase(), { ports: { knowledge: () => [INSURANCE, materials] } });
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `${INSURANCE.words} [kb:insurance]`, template: null },
          ALL,
          c,
        )
      ).refused,
    ).toBeUndefined();
    const run = await runLeadTool(
      'send_message',
      { text: `${materials.words} [kb:materials]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toBeUndefined();
    expect(c.state.reply?.text).toBe(`${INSURANCE.words}\n\n${materials.words}`);
  });

  it.each([
    'We are fully insured, is it a mixer tap?',
    'Is it a mixer tap, and we are fully insured?',
    'We are fully insured; should we supply the tap?',
    'We are fully insured — is it a mixer tap?',
  ])('refuses the declaration in a mixed question: %s', async (text) => {
    const c = toolContext(leadCase());
    const run = await runLeadTool('send_message', { text, template: null }, ALL, c);
    expect(run.refused).toMatch(/claim about the business/);
    expect(c.state.reply).toBeNull();
  });

  it.each(['Should we supply the tap?', 'Is it a mixer tap, or should we supply one?'])(
    'allows a genuine supply question: %s',
    async (text) => {
      const c = toolContext(leadCase());
      const run = await runLeadTool('send_message', { text, template: null }, ALL, c);
      expect(run.refused).toBeUndefined();
    },
  );

  it.each([
    'We supply parts. They are on your quote. You can use your own.',
    'We supply parts.\n\nThey are on your quote. You can use your own.',
  ])('preserves approved wording across bubble layout: %s', async (text) => {
    const words = 'We supply parts. They are on your quote. You can use your own.';
    const c = toolContext(leadCase(), { ports: { knowledge: () => [{ ...INSURANCE, words }] } });
    const run = await runLeadTool('send_message', { text: `${text} [kb:insurance]`, template: null }, ALL, c);
    expect(run.refused).toBeUndefined();
    expect(c.state.reply?.text.replace(/\s+/g, ' ')).toBe(words);
  });

  it('keeps coverage of approved wording when another bubble is appended', async () => {
    const words = 'We supply parts. They are on your quote. You can use your own.';
    const c = toolContext(leadCase(), { ports: { knowledge: () => [{ ...INSURANCE, words }] } });
    expect(
      (await runLeadTool('send_message', { text: `${words} [kb:insurance]`, template: null }, ALL, c))
        .refused,
    ).toBeUndefined();
    const run = await runLeadTool('send_message', { text: 'Is it a mixer tap?', template: null }, ALL, c);
    expect(run.refused).toBeUndefined();
  });

  it('accepts the signed answers in scenario 162 through the send guard', async () => {
    const scenario = z
      .object({
        setup: z.object({
          knowledge_base: z.object({
            approve: z.array(z.string()),
            insurance_policy: z.object({ insurer: z.string(), limits: z.array(z.string()) }),
          }),
        }),
        turns: z.array(z.object({ expect: z.object({ sample: z.array(z.string()) }) })),
      })
      .parse(
        parse(
          readFileSync(
            new URL(
              '../../../../../tools/conversations/scenarios/162-knowledge-base-answers.yaml',
              import.meta.url,
            ),
            'utf8',
          ),
        ),
      );
    const policy = scenario.setup.knowledge_base.insurance_policy;
    const entries = KNOWLEDGE_BASE_SEED.entries
      .filter((entry) => scenario.setup.knowledge_base.approve.includes(entry.key))
      .map((entry) => ({
        ...entry,
        versionId: entry.key,
        words: entry.words
          .replace('{insurance_cover}', `${policy.limits.join(' and ')}, underwritten by ${policy.insurer}`)
          .replace('{area_summary}', areaSummaryWords(DEFAULT_SERVICE_AREAS)),
      }));
    for (const [turn, key] of [
      [0, 'insurance'],
      [1, null],
      [2, 'area_covered'],
      [3, null],
    ] as const) {
      const c = toolContext(leadCase(), { ports: { knowledge: () => entries } });
      const text = scenario.turns[turn]!.expect.sample.join('\n\n');
      const run = await runLeadTool(
        'send_message',
        { text: key === null ? text : `${text} [kb:${key}]`, template: null },
        ALL,
        c,
      );
      expect(run.refused).toBeUndefined();
      expect(c.state.reply?.text.replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
    }
  });

  it('is refused with no citation, and nothing is staged', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: "Yes, we're fully insured.", template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(/claim about the business with no approved knowledge-base entry/);
    expect(c.state.reply).toBeNull();
  });

  it.each(['retired', 'reapproved', 'changed words', 'changed question'])(
    'refuses a citation whose approval became %s during the model call',
    async (change) => {
      let live = [INSURANCE];
      let reads = 0;
      const c = toolContext(leadCase(), {
        ports: {
          knowledge: () => {
            reads++;
            return live;
          },
        },
      });
      await knowledgeFor(c);
      live =
        change === 'retired'
          ? []
          : [
              {
                ...INSURANCE,
                ...(change === 'reapproved' ? { versionId: 'insurance-v2' } : {}),
                ...(change === 'changed words' ? { words: 'We have different cover.' } : {}),
                ...(change === 'changed question' ? { question: 'Are your tools insured?' } : {}),
              },
            ];
      const run = await runLeadTool(
        'send_message',
        { text: `${INSURANCE.words} [kb:insurance]`, template: null },
        ALL,
        c,
      );
      expect(run.refused).toMatch(/no longer the approved knowledge-base version/);
      expect(c.state.reply).toBeNull();
      expect(c.effects.some((e) => e.kind === 'reply')).toBe(false);
      expect(reads).toBe(2);
    },
  );

  it('accepts an unchanged live approval with one re-read', async () => {
    let reads = 0;
    const c = toolContext(leadCase(), {
      ports: {
        knowledge: () => {
          reads++;
          return [{ ...INSURANCE }];
        },
      },
    });
    await knowledgeFor(c);
    const run = await runLeadTool(
      'send_message',
      { text: `${INSURANCE.words} [kb:insurance]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toBeUndefined();
    expect(c.state.reply?.text).toBe(INSURANCE.words);
    expect(reads).toBe(2);
  });

  it('clears earlier cited bubbles when their approval is retired before another send', async () => {
    let live = [INSURANCE];
    const c = toolContext(leadCase(), { ports: { knowledge: () => live } });
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `${INSURANCE.words} [kb:insurance]`, template: null },
          ALL,
          c,
        )
      ).refused,
    ).toBeUndefined();
    live = [];
    const run = await runLeadTool('send_message', { text: 'Is the tap dripping?', template: null }, ALL, c);
    expect(run.refused).toMatch(/no longer the approved knowledge-base version/);
    expect(c.state.reply).toBeNull();
    expect(c.state.cited).toEqual([]);
    expect(c.effects.some((e) => e.kind === 'reply')).toBe(false);
  });

  it('is refused when it cites an entry that is not approved (a draft is never handed in)', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: 'We work Saturdays. [kb:working_hours]', template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(/\[kb:working_hours\] is not an approved knowledge-base entry/);
  });

  it('refuses a scope citation without an approved store entry', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: `We don't do gas work. [kb:services_scope]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(/not an approved knowledge-base entry/);
    expect(c.state.reply).toBeNull();
  });

  it('lets a figure or a time the cited entry says stand, and no other', async () => {
    const reschedule = {
      versionId: 'reschedule-v1',
      key: 'reschedule',
      topic: 'booking' as const,
      question: 'Can I change my booking date?',
      words: 'It is free up to 24 hours before your booked day; inside 24 hours there is a £15 fee.',
    };
    const c = toolContext(leadCase(), {
      ports: {
        knowledge: () => [{ ...INSURANCE, words: 'We have £2 million public liability cover.' }, reschedule],
      },
    });
    const insured = await runLeadTool(
      'send_message',
      { text: 'We have £2 million public liability cover. [kb:insurance]', template: null },
      ALL,
      c,
    );
    expect(insured.refused).toBeUndefined();
    const moved = await runLeadTool(
      'send_message',
      { text: `${reschedule.words} [kb:reschedule]`, template: null },
      ALL,
      toolContext(leadCase(), { ports: { knowledge: () => [reschedule] } }),
    );
    expect(moved.refused).toBeUndefined();
    const other = await runLeadTool(
      'send_message',
      { text: 'We have cover, and the job is £90. [kb:insurance]', template: null },
      ALL,
      toolContext(leadCase(), { ports: { knowledge: () => [INSURANCE] } }),
    );
    expect(other.refused).toMatch(/no price/);
  });

  it.each(['£2M', '£2m', '£250k', '£2 million', '£2.5 million'])(
    'accepts the complete approved amount %s',
    async (amount) => {
      const words = `We have ${amount} public liability cover.`;
      const c = toolContext(leadCase(), {
        ports: { knowledge: () => [{ ...INSURANCE, words }] },
      });
      const run = await runLeadTool(
        'send_message',
        { text: `${words} [kb:insurance]`, template: null },
        ALL,
        c,
      );
      expect(run.refused).toBeUndefined();
      expect(c.state.reply?.text).toBe(words);
    },
  );

  it.each([
    ['£2M', '£20M'],
    ['£2M', '£250'],
    ['£2m', '£20m'],
    ['£250k', '£250'],
    ['£2', '£2M'],
    ['£2', '£2 million'],
    ['£2.5 million', '£2.5'],
    ['£2.5 million', '£2.5 millionth'],
  ])('refuses %s changed to %s', async (approved, amount) => {
    const c = toolContext(leadCase(), {
      ports: { knowledge: () => [{ ...INSURANCE, words: `We have ${approved} public liability cover.` }] },
    });
    const run = await runLeadTool(
      'send_message',
      { text: `We have ${amount} public liability cover. [kb:insurance]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(/no price/);
    expect(c.state.reply).toBeNull();
  });

  it.each([
    ['£2 million', '£250', /no price/],
    ['£15', '£150', /no price/],
    ['£15', '£15.50', /no price/],
    ['24 hours', '124 hours', /date or time/],
  ])('does not exempt %s inside %s', async (approved, sent, reason) => {
    const c = toolContext(leadCase(), {
      ports: {
        knowledge: () => [{ ...INSURANCE, words: approved }],
      },
    });
    const run = await runLeadTool(
      'send_message',
      { text: `It is ${sent}. [kb:insurance]`, template: null },
      ALL,
      c,
    );
    expect(run.refused).toMatch(reason);
    expect(c.state.reply).toBeNull();
  });

  it.each([
    'gas work',
    'asbestos',
    'electrical installation',
    'regulated work',
    'structural work',
    'work outside the home',
  ])('allows declining %s without a citation', async (work) => {
    const c = toolContext(leadCase());
    const text = `We don't do ${work}.`;
    const run = await runLeadTool('send_message', { text, template: null }, ALL, c);
    expect(run.refused).toBeUndefined();
    expect(c.state.reply?.text).toBe(text);
    expect(c.state.cited).toEqual([]);
  });

  it.each([
    "We don't do gas work. We are fully insured.",
    "We don't do plumbing.",
    "We don't do gas work and we are fully insured.",
  ])('still requires approval for unrelated claims: %s', async (text) => {
    const run = await runLeadTool('send_message', { text, template: null }, ALL, toolContext(leadCase()));
    expect(run.refused).toMatch(/claim about the business/);
  });

  it('lets a sentence about what the customer’s own quote covers stand once read_quote read it', async () => {
    const c = ctx();
    c.state.quotePence = [12000];
    expect(
      (await runLeadTool('send_message', { text: 'The quote covers both jobs.', template: null }, ALL, c))
        .refused,
    ).toBeUndefined();
    // Without the quote read on the turn, the same words are a claim needing an entry.
    expect(
      (await runLeadTool('send_message', { text: 'The quote covers both jobs.', template: null }, ALL, ctx()))
        .refused,
    ).toMatch(/claim about the business/);
  });

  it('leaves a reply with no business claim alone', async () => {
    const c = ctx();
    const run = await runLeadTool(
      'send_message',
      { text: 'Is the tap dripping from the spout?', template: null },
      ALL,
      c,
    );
    expect(run.refused).toBeUndefined();
  });
});

describe('reading words', () => {
  it('reads figures in pence, questions by sentence, and the same question asked twice', () => {
    expect(figuresIn('£95 and a £25.50 deposit, or 120 quid')).toEqual([9500, 2550, 12000]);
    expect(questionsIn('Thanks. Is it a mixer? Can you send a photo?')).toHaveLength(2);
    expect(sameAsk('Is it a mixer tap?', 'Thanks, is it a mixer tap with one lever?', 'replace tap')).toBe(
      true,
    );
    expect(sameAsk('Is it a mixer tap?', 'Can you get under the sink?', 'replace tap')).toBe(false);
  });
});

it('keeps extra detail in text notes and retains note safety checks', async () => {
  const ctx = toolContext(leadCase({ thread: thread(['customer', 'Put up two shelves in the study']) }));
  const update = (notes: string) =>
    runLeadTool('update_brief', { category: 'shelving', fields: {}, notes }, ALL, ctx);
  expect((await update('£80')).refused).toMatch(/never holds a price/);
  expect((await update('study')).refused).toBeUndefined();
  expect(ctx.leadCase.brief.notes).toEqual({ detail: { value: 'study', confidence: 0, evidence: 1 } });
  expect((await update('customer supplies the brackets')).refused).toBeUndefined();
  expect(ctx.leadCase.brief.notes?.detail?.value).toBe('study\ncustomer supplies the brackets');
  expect(ctx.leadCase.brief.fields).not.toHaveProperty('room');
});

// Captain's choice on HAO-1413 (staff promises): they are saved only when the AI takes the chat back, and
// nothing else on a quoted case may change that turn.
it('records a promise staff made on the return turn and nothing else', async () => {
  const ctx = toolContext(
    leadCase({
      staffPromiseOnly: true,
      staffReturn: true,
      thread: thread(['customer', 'Is the quote final?'], ['ben', 'I will bring the washers with me']),
    }),
  );
  const note = (fact: string) => ({
    category: null,
    fields: {},
    notes: '',
    typed_notes: [{ fact, value: 'Ben brings the washers', confidence: 1, evidence_message: 2 }],
  });
  expect((await runLeadTool('update_brief', note('postcode'), ALL, ctx)).refused).toMatch(/only a promise/);
  expect(
    (await runLeadTool('update_brief', { ...note('staff_promise'), notes: 'extra' }, ALL, ctx)).refused,
  ).toMatch(/only a promise/);
  expect(
    (await runLeadTool('update_brief', { ...note('staff_promise'), category: 'tap_replacement' }, ALL, ctx))
      .refused,
  ).toMatch(/only a promise/);
  const asked = note('staff_promise');
  asked.typed_notes[0]!.evidence_message = 1;
  expect((await runLeadTool('update_brief', asked, ALL, ctx)).refused).toMatch(
    /staff_promise is recorded only/,
  );
  expect((await runLeadTool('update_brief', note('staff_promise'), ALL, ctx)).refused).toBeUndefined();
  expect(ctx.leadCase.brief.notes?.staff_promise?.evidence).toBe(2);
});

// The same rule where the state already mounts the ordinary brief writer: outside the chat's return the
// reserved fact is refused, even citing staff's own message.
it('refuses the staff promise fact outside the chat’s return, in a state with the ordinary brief tool', async () => {
  const ctx = toolContext(
    leadCase({
      thread: thread(['customer', 'Is the quote final?'], ['ben', 'I will bring the washers with me']),
    }),
  );
  const promise = {
    category: null,
    fields: {},
    notes: '',
    typed_notes: [
      { fact: 'staff_promise', value: 'Ben brings the washers', confidence: 1, evidence_message: 2 },
    ],
  };
  expect((await runLeadTool('update_brief', promise, ALL, ctx)).refused).toMatch(
    /staff_promise is recorded only/,
  );
  ctx.leadCase.staffReturn = true;
  expect((await runLeadTool('update_brief', promise, ALL, ctx)).refused).toBeUndefined();
});

it('builds closed category schemas with taxonomy enum values and rejects extra keys and wrong values', () => {
  for (const category of GATE_TAXONOMY.categories) {
    const schema = briefInputSchema(category.id);
    expect(Object.keys(schema.shape.fields.shape).sort()).toEqual(
      ['postcode', ...categoryFields(category.id).map((f) => f.key)].sort(),
    );
    expect(
      schema.safeParse({
        category: category.id,
        fields: { invented: { value: 'x', confidence: 1, evidence_message: 1 } },
      }).success,
    ).toBe(false);
    // A list's own hidden details belong to its jobs of no kind, keyed per job, never to the list.
    for (const field of categoryFields(category.id)) {
      if (!field.values) continue;
      const data = (value: string) => ({
        category: category.id,
        fields: { [field.key]: { value, confidence: 1, evidence_message: 1 } },
      });
      for (const value of field.values) expect(schema.safeParse(data(value)).success).toBe(true);
      expect(schema.safeParse(data('unsupported value')).success).toBe(false);
    }
    const provider = leadToolDefinitions(['update_brief'], category.id)[0]!;
    const fields = z.fromJSONSchema(provider.input_schema.properties.fields as never);
    const fact = { key: 'postcode', value: 'NG9 2AB', confidence: 0.9, evidence_message: 1 };
    expect(fields.safeParse([fact]).success).toBe(true);
    expect(fields.safeParse([{ key: 'postcode', value: 'NG9 2AB', confidence: 0.9 }]).success).toBe(false);
    expect(fields.safeParse([{ ...fact, extra: true }]).success).toBe(false);
  }
  expect(Object.keys(briefInputSchema(null).shape.fields.shape)).toEqual(['postcode']);
  expect(
    briefInputSchema('door_repair').safeParse({
      category: 'door_repair',
      fields: {},
      notes: { room: 'study' },
    }).success,
  ).toBe(false);
});

it.each(['array', 'object'] as const)(
  'requires a full postcode through the %s brief input, leaving towns in location notes',
  async (representation) => {
    const ctx = toolContext(leadCase({ thread: thread(['customer', 'Two fence panels in Bramcote']) }));
    const input = (value: string) => {
      const fact = { value, confidence: 0.9, evidence_message: 1 };
      return {
        category: 'fence_repair',
        fields: representation === 'array' ? [{ key: 'postcode', ...fact }] : { postcode: fact },
      };
    };
    const before = structuredClone(ctx.leadCase.brief);
    expect((await runLeadTool('update_brief', input('Bramcote'), ALL, ctx)).refused).toMatch(
      /full UK postcode/,
    );
    expect(ctx.leadCase.brief).toEqual(before);
    expect(ctx.effects).toEqual([]);
    const location = await runLeadTool(
      'update_brief',
      {
        category: 'fence_repair',
        fields: [],
        typed_notes: [{ fact: 'location', value: 'Bramcote', confidence: 0.95, evidence_message: 1 }],
      },
      ALL,
      ctx,
    );
    expect(location.refused).toBeUndefined();
    expect(ctx.leadCase.brief.notes?.location?.value).toBe('Bramcote');
    ctx.leadCase.thread.push(...thread(['customer', 'NG9 2AB']).map((m) => ({ ...m, n: 2 })));
    const valid = input('NG9 2AB');
    if (Array.isArray(valid.fields)) valid.fields[0]!.evidence_message = 2;
    else valid.fields.postcode!.evidence_message = 2;
    expect((await runLeadTool('update_brief', valid, ALL, ctx)).refused).toBeUndefined();
    expect(ctx.leadCase.brief.fields.postcode?.value).toBe('NG9 2AB');
  },
);

it('drops and counts unsupported keys and enum values while recording valid facts', async () => {
  const ctx = toolContext();
  const fact = (value: string) => ({ value, confidence: 0.9, evidence_message: 1 });
  const result = await runLeadTool(
    'update_brief',
    {
      category: 'door_repair',
      fields: {
        postcode: fact('NG9 2AB'),
        fault: fact('hinge snapped'),
        invented: fact('x'),
        job_type: fact('repair door'),
      },
    },
    ALL,
    ctx,
  );
  expect(result.refused).toBeUndefined();
  expect(result.result).toMatchObject({ dropped: ['fault', 'invented'], dropped_count: 2 });
  expect(Object.keys(ctx.leadCase.brief.fields)).toEqual(['postcode', 'job_type']);
});

it('keeps facts in the correct store when the category is corrected in either direction', async () => {
  const ctx = toolContext(
    leadCase({
      brief: {
        category: 'shelving',
        fields: { shelf_count: { value: '2', confidence: 0.9, evidence: 1 } },
        questions: [],
      },
      thread: thread(['customer', 'Two shelves and a cupboard door with a broken hinge']),
    }),
  );
  expect(
    (
      await runLeadTool(
        'update_brief',
        {
          category: 'door_repair',
          fields: [{ key: 'fault', value: 'hinge', confidence: 0.9, evidence_message: 1 }],
          notes: '',
        },
        ALL,
        ctx,
      )
    ).refused,
  ).toBeUndefined();
  expect(ctx.leadCase.brief.fields).toEqual({ fault: { value: 'hinge', confidence: 0.9, evidence: 1 } });
  expect(ctx.leadCase.brief.notes).toEqual({ shelf_count: { value: '2', confidence: 0.9, evidence: 1 } });
  expect(
    (await runLeadTool('update_brief', { category: 'shelving', fields: [], notes: '' }, ALL, ctx)).refused,
  ).toBeUndefined();
  expect(ctx.leadCase.brief.fields).toEqual({ shelf_count: { value: '2', confidence: 0.9, evidence: 1 } });
  expect(ctx.leadCase.brief.notes).toEqual({ fault: { value: 'hinge', confidence: 0.9, evidence: 1 } });
});

it('validates structured address and timeframe values before recording', async () => {
  const address = { line1: '24 Fiction Lane', line2: 'Flat 2', town: 'Nottingham', postcode: 'NG1 1AA' };
  const timeframe = { urgency: 'by_date', byDate: '2026-10-30', label: 'Before the end of October' };
  const fact = (value: unknown) => ({ value, confidence: 0.9, evidence_message: 1 });
  for (const [key, good, invalid] of [
    [
      'service_address',
      address,
      [
        '24 Fiction Lane, Nottingham NG1 1AA',
        { ...address, line1: '' },
        { ...address, town: '' },
        { ...address, postcode: '' },
        { ...address, line2: '' },
      ],
    ],
    [
      'customer_timeframe',
      timeframe,
      [
        'next couple of weeks',
        { ...timeframe, urgency: 'tomorrow' },
        { ...timeframe, byDate: null },
        { ...timeframe, byDate: '2026-02-30' },
        { ...timeframe, label: '' },
      ],
    ],
  ] as const) {
    for (const value of invalid) {
      const ctx = toolContext();
      const input = { category: 'tap_replacement', fields: {}, [key]: fact(value) };
      expect(briefInputSchema('tap_replacement').safeParse(input).success).toBe(false);
      expect((await runLeadTool('update_brief', input, ALL, ctx)).refused).toBeDefined();
      expect(ctx.effects).toEqual([]);
    }
    const ctx = toolContext();
    const input = { category: 'tap_replacement', fields: {}, [key]: fact(good) };
    expect(briefInputSchema('tap_replacement').safeParse(input).success).toBe(true);
    expect((await runLeadTool('update_brief', input, ALL, ctx)).refused).toBeUndefined();
    expect(JSON.parse(String(ctx.leadCase.brief.notes?.[key]?.value))).toEqual(good);
  }
});

it.each([false, true])(
  'revalidates retained values on category changes, with replacement=%s',
  async (replace) => {
    const ctx = toolContext(
      leadCase({
        brief: {
          category: 'plaster_repair',
          fields: {
            wall_type: { value: 'solid wall', confidence: 0.9, evidence: 1 },
            hole_size: { value: '10 cm', confidence: 0.9, evidence: 1 },
            postcode: { value: 'NG9 2AB', confidence: 0.9, evidence: 1 },
          },
          questions: [],
        },
      }),
    );
    const result = await runLeadTool(
      'update_brief',
      {
        category: 'curtain_poles',
        fields: replace
          ? {
              wall_type: { value: 'brick', confidence: 0.9, evidence_message: 1 },
            }
          : {},
      },
      ALL,
      ctx,
    );
    expect(result.refused).toBeUndefined();
    expect(result.result).toMatchObject({ dropped: ['wall_type', 'hole_size'], dropped_count: 2 });
    expect(ctx.leadCase.brief.fields.postcode?.value).toBe('NG9 2AB');
    expect(ctx.leadCase.brief.fields).not.toHaveProperty('hole_size');
    if (replace) {
      expect(ctx.leadCase.brief.fields.wall_type?.value).toBe('brick');
      expect(ctx.leadCase.brief.notes).not.toHaveProperty('wall_type');
    } else {
      expect(ctx.leadCase.brief.fields).not.toHaveProperty('wall_type');
      expect(ctx.leadCase.brief.notes?.wall_type?.value).toBe('solid wall');
    }
  },
);

it('normalizes the strict provider representation of an omitted address line', async () => {
  const ctx = toolContext();
  const input = {
    category: 'tap_replacement',
    fields: {},
    service_address: {
      value: { line1: '24 Fiction Lane', line2: null, town: 'Nottingham', postcode: 'NG1 1AA' },
      confidence: 0.9,
      evidence_message: 1,
    },
  };
  expect(briefInputSchema('tap_replacement').safeParse(input).success).toBe(true);
  expect((await runLeadTool('update_brief', input, ALL, ctx)).refused).toBeUndefined();
  expect(JSON.parse(String(ctx.leadCase.brief.notes?.service_address?.value))).toEqual({
    line1: '24 Fiction Lane',
    town: 'Nottingham',
    postcode: 'NG1 1AA',
  });
});

it('never authorizes a draft summary’s figures or link', async () => {
  const ctx = toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }), {
    ports: {
      knowledge: () => [],
      readQuote: async () => ({
        ref: 'q1',
        status: 'draft',
        lines: [{ id: 'l1', label: 'Repair', pence: 9900, status: 'unanswered' }],
        totalPence: 9900,
        depositPence: 2500,
        link: 'https://quotes.invalid/q1',
      }),
    },
  });
  expect((await runLeadTool('read_quote', { quote_ref: null }, ALL, ctx)).refused).toMatch(/draft/);
  expect(ctx.state.quotePence).toEqual([]);
  expect(ctx.state.quoteLink).toBeNull();
  expect(
    (await runLeadTool('send_message', { text: 'The total is £99.', template: null }, ALL, ctx)).refused,
  ).toBeDefined();
});

it('emits typed taxonomy scalars and notes and preserves them through update_brief', async () => {
  for (const [category, key, value] of [
    ['shelving', 'shelf_count', 3],
    ['fence_repair', 'panel_count', 2],
    ['fence_repair', 'panel_height_ft', 6],
    ['shelving', 'customer_supplies_shelves', true],
  ] as const) {
    const definition = leadToolDefinitions(['update_brief'], category)[0]!;
    const schema = z.fromJSONSchema(definition.input_schema as never);
    const input = {
      category,
      notes: '',
      service_address: null,
      customer_timeframe: null,
      settled_questions: [],
      customer_name: '',
      customer_name_message: 0,
      fields: [{ key, value, confidence: 0.95, evidence_message: 1 }],
      typed_notes: [
        { fact: 'urgent', value: false, confidence: 0.95, evidence_message: 1 },
        { fact: 'extra_count', value: 2, confidence: 0.95, evidence_message: 1 },
      ],
    };
    expect(schema.parse(input)).toEqual(input);
    // Nothing to note and nothing settled are empty values, not nulls: each nullable is a union.
    expect(schema.safeParse({ ...input, notes: null }).success).toBe(false);
    expect(schema.safeParse({ ...input, settled_questions: null }).success).toBe(false);
    const objectInput = { category, fields: { [key]: { value, confidence: 0.95, evidence_message: 1 } } };
    expect(briefInputSchema(category).safeParse(objectInput).success).toBe(true);
    expect(
      briefInputSchema(category).safeParse({
        ...objectInput,
        fields: { [key]: { ...objectInput.fields[key], value: String(value) } },
      }).success,
    ).toBe(false);
    for (const fields of [input.fields, objectInput.fields]) {
      const ctx = toolContext();
      expect((await runLeadTool('update_brief', { ...input, fields }, ALL, ctx)).refused).toBeUndefined();
      expect(ctx.leadCase.brief.fields[key]?.value).toBe(value);
      expect(ctx.leadCase.brief.notes?.urgent?.value).toBe(false);
      expect(ctx.leadCase.brief.notes?.extra_count?.value).toBe(2);
    }
  }
});

it.each([false, true])('acknowledges a new form without a call offer, text only: %s', async (prefersText) => {
  const form = leadCase({
    channel: 'form',
    window: { open: false },
    prefersText,
    thread: thread(['customer', 'Please hang one picture; text only']),
  });
  const ctx = toolContext(form);
  expect(
    await runLeadTool('send_message', { text: '', template: 'web_enquiry_ack_context' }, ALL, ctx),
  ).toMatchObject({ result: { staged: 'template', template: 'web_enquiry_ack_context' } });
  expect(ctx.effects.map((effect) => effect.kind)).toEqual(['reply']);
  for (const changed of [
    { channel: 'whatsapp' as const },
    { thread: thread(['customer', 'My tap drips'], ['agent', 'Can you send a photo?']) },
  ]) {
    const other = toolContext(leadCase({ ...form, ...changed }));
    expect(
      (await runLeadTool('send_message', { text: '', template: 'web_enquiry_ack_context' }, ALL, other))
        .refused,
    ).toBeTruthy();
    expect(other.effects).toEqual([]);
  }
});

it('applies the normal first-reply call rule to form enquiries', async () => {
  const ctx = toolContext(leadCase({ channel: 'form', window: { open: false } }));
  expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toMatch(/first reply/);
  expect(ctx.effects).toEqual([]);
});

it('counts both asks in a compound question at the postcode limit', async () => {
  const ctx = toolContext(
    leadCase({
      location: 'NG9 2AB',
      brief: {
        category: 'door_repair',
        fields: {
          job_type: { value: 'plane one internal door', confidence: 1, evidence: 1 },
          door_type: { value: 'internal wooden door', confidence: 1, evidence: null },
          fault: { value: 'sticking', confidence: 1, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 1, evidence: 1 },
        },
        questions: [],
      },
    }),
  );
  const sent = await runLeadTool(
    'send_message',
    {
      text: 'Is it a fire door, and is the frame sound?',
      template: null,
    },
    ALL,
    ctx,
  );
  expect(sent.refused).toMatch(/one more question at most/);
  expect(ctx.state.reply).toBeNull();
});

// Scoreboard 3's s006 (28 Oct 2026): once scoping was done and the postcode in, the customer asked how
// the quote comes; the answer was counted as two questions by ruling 268, refused, and the turn held
// with no reply. Only a question for detail of the job counts.
describe('the questions ruling 268 counts after the postcode', () => {
  const asked = 'Will I get a quote link or will someone ring me to talk it through?';
  const done = (customer = asked) =>
    leadCase({
      location: 'NG9 2AB',
      thread: thread(
        ['customer', 'One internal door sticking on the carpet, NG9 2AB'],
        ['agent', "Lovely, that's everything we need."],
        ['customer', customer],
      ),
      brief: {
        category: 'door_repair',
        fields: {
          job_type: { value: 'plane one internal door', confidence: 1, evidence: 1 },
          door_type: { value: 'internal wooden door', confidence: 1, evidence: 1 },
          fault: { value: 'sticking', confidence: 1, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 1, evidence: 1 },
        },
        questions: [],
      },
    });
  const ports = { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) };
  const send = async (c: LeadCase, text: string) =>
    (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c, { ports }))).refused;

  it('counts questions while excluding statements and closing lines', () => {
    expect(
      jobDetailAsks("What happens next is we price it up, and when it's ready you'll get the link on here."),
    ).toEqual([]);
    expect(jobDetailAsks('It comes as a link on here. Does that sound ok, and is that alright?')).toEqual([]);
    expect(jobDetailAsks('Any questions, just ask?')).toEqual([]);
    expect(jobDetailAsks("Do you get a link, and do you ring us first? It's a link on here.")).toEqual([
      'Do you get a link?',
      'Do you ring us first?',
    ]);
    expect(jobDetailAsks('Is it a fire door, and is the frame sound?')).toEqual([
      'Is it a fire door?',
      'Is the frame sound?',
    ]);
  });

  it('counts a video request worded as a question nowhere a job question counts (ruling 282)', async () => {
    const video = 'Could you send a quick video of the wall?';
    expect(jobDetailAsks(video)).toEqual([]);
    expect(jobDetailAsks('How wide is the door, and could you send a quick video of it?')).toEqual([
      'How wide is the door?',
    ]);
    const spent = done();
    spent.questionsAsked = 5;
    expect(await send(spent, video)).toBeUndefined();
    const c = done();
    c.thread.push(...thread(['agent', video], ['customer', 'Maybe']).map((m) => ({ ...m, n: m.n + 3 })));
    expect(questionAfterPostcode(c)).toBeNull();
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c)).toEqual([]);
    // Their reply to it answers no question about the job, so nothing is recorded as not known on it.
    const recorded = await runLeadTool(
      'update_brief',
      {
        category: 'door_repair',
        fields: [{ key: 'door_type', value: 'not known', confidence: 0.9, evidence_message: 5 }],
        notes: '',
        settled_questions: [],
      },
      ALL,
      toolContext(c, { ports }),
    );
    expect(recorded.refused).toMatch(/requires your reading/);
  });

  it('lets an answer to their question go, and still refuses two questions about the job', async () => {
    const c = done();
    expect(
      await send(c, "What happens next is we price it up, and when it's ready we'll send it over on here."),
    ).toBeUndefined();
    expect(
      await send(c, 'It comes as a link on here. Does that sound ok, and is that alright?'),
    ).toBeUndefined();
    expect(await send(c, 'Is it a fire door, and is the frame sound?')).toMatch(
      /one more question at most before the quote \(ruling 268\)/,
    );
  });

  it.each([
    'Does that sound ok?',
    'Any questions, just ask?',
    "What happens next is we price it up, and when it's ready we'll send it over.",
    'It comes as a link on here.',
  ])('historical answers and closings leave the extra question available: %s', async (reply) => {
    const c = done();
    c.thread.push(...thread(['agent', reply], ['customer', 'Thanks']).map((m) => ({ ...m, n: m.n + 3 })));
    expect(questionAfterPostcode(c)).toBeNull();
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c)).toEqual([]);
    expect(await send(c, 'Is it a fire door?')).toBeUndefined();
    c.thread.push(
      ...thread(['agent', 'Is it a fire door?'], ['customer', 'Not sure']).map((m) => ({ ...m, n: m.n + 5 })),
    );
    expect(questionAfterPostcode(c)).toEqual({ message: 6, answered: true });
    expect(letGoQuestions(c)).toHaveLength(1);
  });

  it.each([
    ['Does that sound ok, and is it a fire door?', 'Is it a fire door?'],
    ['Does that sound ok, and shall we use the side gate?', 'Shall we use the side gate?'],
    ['Does that sound ok, and might the team use the side gate?', 'Might the team use the side gate?'],
    ['Does that sound ok, and can we get access from the side?', 'Can we get access from the side?'],
    [
      'Does that sound ok and can the team get access from the side?',
      'Can the team get access from the side?',
    ],
    ['Does that sound ok, and could someone open the side gate?', 'Could someone open the side gate?'],
  ])('counts the job-detail part in replies and history: %s', async (text, ask) => {
    const c = done();
    expect(jobDetailAsks(text)).toEqual([ask]);
    c.thread.push(...thread(['agent', text], ['customer', 'Not sure']).map((m) => ({ ...m, n: m.n + 3 })));
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: true });
    expect(letGoQuestions(c).map((q) => q.text)).toEqual([ask]);
    expect(await send(c, text)).toBeDefined();
    const ctx = toolContext(done(), { ports });
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeDefined();
  });

  it.each(['Is the door internal, or is it external?'])(
    'counts one job ask through reply guards and history: %s',
    async (text) => {
      expect(jobDetailAsks(text)).toHaveLength(1);
      const c = done();
      expect(await send(c, text)).toBeUndefined();
      c.thread.push(...thread(['agent', text]).map((m) => ({ ...m, n: m.n + 3 })));
      expect(unansweredQuestions(c)).toHaveLength(1);
      expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: false });
      c.thread.push(...thread(['customer', 'Not sure']).map((m) => ({ ...m, n: m.n + 4 })));
      expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: true });
      expect(letGoQuestions(c)).toHaveLength(1);
      expect(await send(c, text)).toBeDefined();
      const ctx = toolContext(done(), { ports });
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
      expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeDefined();
    },
  );

  it.each([
    "When it's priced, we'll send the link on here.",
    'Is it a fire door',
    'Does that sound ok, and shall we use the side gate',
  ])('accepts a non-question before and after readiness: %s', async (text) => {
    for (const readyFirst of [false, true]) {
      const ctx = toolContext(done(), { ports });
      if (readyFirst)
        expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
      expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
      if (!readyFirst)
        expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
      expect(ctx.effects.map((effect) => effect.kind).sort()).toEqual(['reply', 'transition']);
    }
    const c = done();
    c.thread.push(...thread(['agent', text], ['customer', 'Thanks']).map((m) => ({ ...m, n: m.n + 3 })));
    expect(questionAfterPostcode(c)).toBeNull();
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c)).toEqual([]);
    expect(await send(c, 'So is it a fire door?')).toBeUndefined();
  });

  it.each([
    'What happens next is we price it up. Is it a fire door?',
    'Does that sound ok? Is it a fire door?',
    'Does that sound ok? Is that alright? Is it a fire door?',
  ])('counts only the job ask through all send guards: %s', async (text) => {
    expect(jobDetailAsks(text)).toEqual(['Is it a fire door?']);
    expect(await send(done(), text)).toBeUndefined();
  });

  it('counts a clarification even when its words overlap the customer question', async () => {
    const c = done('Do I need a fire door?');
    const text = 'Is it a fire door?';
    expect(jobDetailAsks(text)).toEqual([text]);
    const ctx = toolContext(c, { ports });
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeDefined();
    c.thread.push(...thread(['agent', text], ['customer', 'Not sure']).map((m) => ({ ...m, n: m.n + 3 })));
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: true });
    expect(letGoQuestions(c).map((q) => q.text)).toEqual([text]);
    expect(await send(c, text)).toBeDefined();
  });

  it('moves the case to ready and sends the answer, as the refusal invites', async () => {
    const ctx = toolContext(done(), { ports });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
    expect(
      (
        await runLeadTool(
          'send_message',
          {
            text: "We'll price it up and send it over on here. Does that sound ok?",
            template: null,
          },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
    expect(ctx.effects.map((e) => e.kind)).toEqual(['transition', 'reply']);
    const after = toolContext(done(), { ports });
    await runLeadTool('transition', { to_stage: 'ready' }, ALL, after);
    expect(
      (await runLeadTool('send_message', { text: 'Is it a fire door?', template: null }, ALL, after)).refused,
    ).toMatch(/moved to ready this turn/);
  });
});

it.each(['empty', 'disabled'] as const)(
  'continues honestly without an extra call path when business facts are %s',
  async (mode) => {
    const ctx = toolContext(
      leadCase({ thread: thread(['customer', 'Please hang a picture. Do you work weekends?']) }),
      {
        ports: {
          knowledge: () => [],
          autonomy: async (action) => (action === 'business_facts' && mode === 'disabled' ? 'never' : 'auto'),
        },
      },
    );
    const facts = await runLeadTool('business_facts', { topic: 'hours' }, ALL, ctx);
    const guidance = mode === 'empty' ? (facts.result as { note: string }).note : facts.refused!;
    expect(guidance).toContain("don't have that detail to hand");
    expect(guidance).toContain('never promise to come back');
    expect(guidance).not.toContain('offer a quick call');
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toMatch(/first reply/);
    const text = "We don't have that detail to hand.";
    expect((await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused).toBeUndefined();
    expect(ctx.state.reply).toEqual({ text, template: null });
    expect(ctx.effects.map((effect) => effect.kind)).toEqual(['reply']);
  },
);

describe('policy durations are not diary offers', () => {
  it.each([
    ['deposit_refund', 'cancellation_terms', cancellationWords(DEFAULT_CANCELLATION_POLICY)],
    [
      'reschedule',
      'reschedule_terms',
      "free up to 24 hours before your booked day; inside 24 hours there's a £15 reschedule fee",
    ],
  ])('accepts the filled %s entry without diary slots', (key, token, value) => {
    const entry = KNOWLEDGE_BASE_SEED.entries.find((entry) => entry.key === key)!;
    const words = entry.words.replace(`{${token}}`, value);
    expect(undiariedDate(words, toolContext())).toBeNull();
    expect(undiariedDate(`${words} We can come tomorrow at 9am.`, toolContext())).not.toBeNull();
  });

  it.each(['at 5% above the first price', 'at five percent above the first price', 'at 5 per cent above'])(
    'reads a percentage as no time: "reissued %s" (golden 145)',
    (words) => {
      expect(
        undiariedDate(`If a quote you've opened runs out, it's reissued ${words}.`, toolContext()),
      ).toBeNull();
      expect(undiariedDate(`It's reissued ${words}, and we can come at 5.`, toolContext())).not.toBeNull();
    },
  );
});

describe('the one photo ask', () => {
  const ask = 'If you can send a quick photo of the posts either side of the gap, that helps me price it.';
  const withPhoto = (messages: ReturnType<typeof thread>, n: number) =>
    messages.map((m) =>
      m.n === n ? { ...m, media: [{ id: 'm1', kind: 'image' as const, description: null }] } : m,
    );

  it('is spent once the customer writes after it without sending a photo or video', () => {
    expect(photoAskSpent(thread(['customer', 'A fence panel blew down'], ['agent', ask]))).toBe(false);
    expect(
      photoAskSpent(
        thread(['customer', 'A fence panel blew down'], ['agent', ask], ['customer', 'Sorry, I cannot']),
      ),
    ).toBe(true);
    // No ask was made, so nothing is spent.
    expect(
      photoAskSpent(
        thread(['customer', 'A fence panel'], ['agent', 'How many panels?'], ['customer', 'One']),
      ),
    ).toBe(false);
  });

  it('is not spent when a photo comes after the ask, even in a later message', () => {
    const asked = thread(
      ['customer', 'A fence panel blew down'],
      ['agent', ask],
      ['customer', 'Will do'],
      ['customer', 'Here you go'],
    );
    expect(photoAskSpent(withPhoto(asked, 4))).toBe(false);
    // A photo from before the ask does not answer it.
    const before = thread(
      ['customer', 'A fence panel blew down'],
      ['agent', ask],
      ['customer', 'No chance, sorry'],
    );
    expect(photoAskSpent(withPhoto(before, 1))).toBe(true);
  });

  it.each([
    "I can't take photos tonight, just give me a price",
    'I cannot send photos tomorrow',
    "I won't send photos later",
    "I'm not able to take photos tonight",
    'No, I will not send a video tomorrow',
    'No photos tonight',
    "I don't think I'll send a photo, just quote it",
    'no photos sorry',
    "I'll send a photo tomorrow but not tonight",
    "I can't tonight but I'll send a video tomorrow",
    "No problem I'll send a photo tomorrow",
    "I’m unable to confirm I'll send a photo",
    "I never said I'll send a video",
    'I don’t think I’ll send a photo',
    "I won't confirm, will do if possible",
    "I cannot confirm I'll send one",
    "I'm not going to send photos tomorrow",
    'Not gonna send a video later',
    'I will not send a photo tonight',
    'Maybe tomorrow',
    "I'll get a price later",
    "I'll take some measurements later",
    "I'll send one measurement tomorrow",
    "I'll send it by courier",
    "I'll send them the dimensions",
    'Will do the measurements later',
    "I'll grab some tools later",
  ])('allows description scoping after %s', (reply) => {
    const messages = thread(['customer', 'A fence panel'], ['agent', ask], ['customer', reply]);
    expect(photoAskSpent(messages)).toBe(true);
    expect(
      evidenceAskSpent({ thread: messages, brief: { category: 'fence_repair', fields: {}, questions: [] } }),
    ).toBe(true);
  });

  it.each([
    "I'll send one tonight",
    "I'll grab a photo later",
    'I will send a photo tomorrow',
    'Going to take a video later',
    'Will do later',
    'will do',
    "I'll send one",
    "I'll send it",
    "I'll send them",
    "I'll send them tomorrow",
    "I'll send a snap later",
    "I'll send an image later",
    "I'll send a pic later",
    'I’ll share some pictures tonight',
  ])('waits for an affirmative media promise: %s', (reply) => {
    const messages = thread(['customer', 'A fence panel'], ['agent', ask], ['customer', reply]);
    expect(photoAskSpent(messages)).toBe(false);
    expect(
      evidenceAskSpent({ thread: messages, brief: { category: 'fence_repair', fields: {}, questions: [] } }),
    ).toBe(false);
  });

  // Answer 19: a promise of photos gets one acknowledgement, then we wait until they write again.
  it('waits on a promise that photos are coming, until they write again without one', () => {
    const promised = thread(
      ['customer', 'A fence panel blew down'],
      ['agent', ask],
      ['customer', "I'll send one tonight"],
    );
    expect(photoAskSpent(promised)).toBe(false);
    expect(
      photoAskSpent(thread(['customer', 'A fence panel'], ['agent', ask], ['customer', 'Will do later'])),
    ).toBe(false);
    expect(
      photoAskSpent(
        thread(
          ['customer', 'A fence panel'],
          ['agent', ask],
          ['customer', "I'll send one tonight"],
          ['customer', 'Any idea on price?'],
        ),
      ),
    ).toBe(true);
  });

  // G1 of the post-call read (29 Oct 2026): the automatic request after Ben's call lands as his
  // turn, and is the one ask; the lead asked again and waited on a photo that was never coming.
  it("counts the post-call request in Ben's name as the one ask", () => {
    const followup =
      'Hi Nick, good to speak just now about the fence panels. Whenever you get a chance, send over the photos we talked about and we will get your price to you. Just reply to this message.';
    const messages = thread(
      ['call', '[Customer]: Two fence panels are down, posts are fine.\n[Ben]: Yes, we can do that.'],
      ['ben', followup],
      ['customer', 'No photos sorry, the panels are just flat'],
    );
    expect(mediaAsksIn(messages)).toBe(1);
    expect(photoAskSpent(messages)).toBe(true);
    // A note from Ben that asks for nothing is not an ask.
    expect(mediaAsksIn(thread(['ben', 'Good to speak just now, Nick.']))).toBe(0);
  });

  // Golden conversation 166's first live run (26 Oct 2026): the posts were asked about in words,
  // reminded, never answered; then, with the postcode in, a first photo ask held up the quote.
  it('treats a reminded question left unanswered as spent once the postcode is in, and refuses a late first photo ask', async () => {
    const posts = 'Are the posts either side of the gap still solid, or are any loose or rotten?';
    const words = thread(
      ['customer', 'One 5ft fence panel blew down, I have a new one'],
      ['agent', `No worries. ${posts}`],
      ['customer', 'its just a standard install, there is a side gate'],
      ['agent', `Just checking, ${posts.charAt(0).toLowerCase()}${posts.slice(1)}`],
      ['customer', 'NG5 1AB'],
    );
    const fields = {
      job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 },
      panel_count: { value: 1, confidence: 0.95, evidence: 1 },
      panel_height_ft: { value: 5, confidence: 0.95, evidence: 1 },
      side_access: { value: true, confidence: 0.95, evidence: 3 },
      customer_supplies_panels: { value: true, confidence: 0.95, evidence: 1 },
    };
    const brief = (withPostcode: boolean): LeadCase['brief'] => ({
      category: 'fence_repair',
      fields: withPostcode
        ? { ...fields, postcode: { value: 'NG5 1AB', confidence: 0.95, evidence: 5 } }
        : fields,
      questions: [],
    });
    expect(evidenceAskSpent({ thread: words, brief: brief(true) })).toBe(true);
    // Without the postcode, scoping carries on as it was.
    expect(evidenceAskSpent({ thread: words, brief: brief(false) })).toBe(false);
    expect(scopingStillNeeded(leadCase({ thread: words, brief: brief(true) }))).toEqual([]);
    const ctx = toolContext(leadCase({ callOffered: true, thread: words, brief: brief(true) }));
    const late =
      'Thanks. If you can send a quick photo of the gap showing the posts, that will help me price it.';
    expect((await runLeadTool('send_message', { text: late, template: null }, ALL, ctx)).refused).toMatch(
      /would hold up the quote/,
    );
  });

  // Golden conversation 166's third live run (26 Oct 2026): after the postcode the posts were asked
  // about in words, although the quote already took them from the description.
  it('refuses a question about a detail quoted from the description', async () => {
    const ctx = toolContext(
      leadCase({
        thread: thread(
          ['customer', 'One 5ft fence panel blew down, I have a new one'],
          ['agent', 'If you can send a photo of the posts either side of the gap, that helps us price it.'],
          ['customer', 'no id just like a price if possible?'],
          ['agent', "What's the postcode for the job?"],
          ['customer', 'NG5 1AB'],
        ),
        brief: {
          category: 'fence_repair',
          fields: {
            job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 },
            panel_count: { value: 1, confidence: 0.95, evidence: 1 },
            panel_height_ft: { value: 5, confidence: 0.95, evidence: 1 },
            side_access: { value: true, confidence: 0.95, evidence: 3 },
            customer_supplies_panels: { value: true, confidence: 0.95, evidence: 1 },
            postcode: { value: 'NG5 1AB', confidence: 0.95, evidence: 5 },
          },
          questions: [],
        },
      }),
    );
    const send = (text: string) => runLeadTool('send_message', { text, template: null }, ALL, ctx);
    expect(
      (
        await send(
          "Cheers, that's the postcode sorted.\n\nLast thing: are the posts either side of the gap sound and upright?",
        )
      ).refused,
    ).toMatch(/post_condition .* never ask about it again/);
    expect((await send('Cheers. Is there anywhere to park outside?')).refused).toBeUndefined();
  });

  it('allows one reminder on its own once scoping is done', async () => {
    const fence = (
      lines: [LeadCase['thread'][number]['from'], string][],
      fields: LeadCase['brief']['fields'],
    ) =>
      toolContext(
        leadCase({
          callOffered: true,
          thread: thread(...lines),
          brief: { category: 'fence_repair', fields, questions: [] },
        }),
      );
    const scoped = {
      job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 },
      panel_count: { value: 1, confidence: 0.95, evidence: 1 },
      panel_height_ft: { value: 5, confidence: 0.95, evidence: 1 },
      side_access: { value: true, confidence: 0.95, evidence: 3 },
      customer_supplies_panels: { value: true, confidence: 0.95, evidence: 1 },
    };
    const said: [LeadCase['thread'][number]['from'], string][] = [
      ['customer', 'One 5ft fence panel blew down, I have a new one'],
      ['agent', ask],
      ['customer', 'Its a standard install, there is a side gate'],
    ];
    const reminder = "If you get a chance to send that photo of the posts, it'll help confirm the price.";
    const send = (ctx: ReturnType<typeof toolContext>) =>
      runLeadTool('send_message', { text: reminder, template: null }, ALL, ctx);
    expect((await send(fence(said, scoped))).refused).toBeUndefined();
    // Something else is still to be scoped: that comes first.
    const unscoped: LeadCase['brief']['fields'] = { ...scoped };
    delete unscoped.side_access;
    expect((await send(fence(said, unscoped))).refused).toMatch(/at most once, on its own/);
    // A second reminder is never sent.
    expect(
      (await send(fence([...said, ['agent', reminder], ['customer', 'NG5 1AB']], scoped))).refused,
    ).toMatch(/never ask for it again/);
  });
});

// The open answers a listed field takes are one list in contracts (the taxonomy) and one in domain
// (the reopen rule), which import nothing of each other: they must agree.
it('the gate taxonomy and the reopen rule name the same open answers', async () => {
  const { GATE_OPEN_VALUES } = await import('@handy-os/contracts');
  const { OPEN_FIELD_VALUES } = await import('@handy-os/domain');
  expect([...OPEN_FIELD_VALUES]).toEqual([...GATE_OPEN_VALUES]);
});

// The sweep rerun (26 Oct 2026): "missing wall_type" alone left the agent recording the same guess.
it('names a field recorded too unsure to price on, and what to record when the customer cannot say', async () => {
  const c = leadCase({
    brief: {
      category: 'shelving',
      fields: {
        job_type: { value: 'put up shelves', confidence: 0.95, evidence: 1 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
        wall_type: { value: 'plasterboard', confidence: 0.75, evidence: 1 },
      },
      questions: [],
    },
  });
  const ctx = toolContext(c, {
    ports: { knowledge: () => [], gate: () => ({ pass: false, missing: ['wall_type'] }) },
  });
  const run = await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx);
  expect(run.refused).toMatch(/wall_type \(recorded "plasterboard" at 0\.75, too unsure to price on/);
  expect(run.refused).toMatch(/record not_known/);
});

// Scoreboard 2 (27 Oct 2026), failure type 3: a spent question budget, or a detail the customer
// cannot give, is not_known for the handyman to check on arrival and the case goes to ready; never Ben's.
describe('a spent question budget', () => {
  const shelves = (over: Partial<LeadCase> = {}) =>
    leadCase({
      brief: {
        category: 'shelving',
        fields: {
          job_type: { value: 'put up floating shelves', confidence: 0.95, evidence: 1 },
          postcode: { value: 'NG8 3BE', confidence: 0.95, evidence: 1 },
        },
        questions: [],
      },
      prefersText: true,
      ...over,
    });
  const notKnown = (key: string) => ({
    category: 'shelving',
    fields: [{ key, value: 'not known', confidence: 0.9, evidence_message: 1 }],
    notes: '',
    settled_questions: [],
  });

  it('says to record not_known and move to ready, never to ask Ben', async () => {
    const run = await runLeadTool(
      'send_message',
      { text: 'Is the wall plasterboard or brick?', template: null },
      ALL,
      toolContext(shelves({ questionsAsked: 5 })),
    );
    expect(run.refused).toMatch(/question budget of 5 is spent/);
    expect(run.refused).toMatch(/"not known"/);
    expect(run.refused).toMatch(/transition/);
    expect(run.refused).not.toMatch(/flag_human/);
  });

  it('takes not_known once the budget is spent, and not before the detail was asked', async () => {
    const early = toolContext(shelves());
    expect((await runLeadTool('update_brief', notKnown('wall_type'), ALL, early)).refused).toMatch(
      /requires your reading/,
    );
    const spent = toolContext(shelves({ questionsAsked: 5 }));
    expect((await runLeadTool('update_brief', notKnown('wall_type'), ALL, spent)).refused).toBeUndefined();
    expect(spent.effects.some((e) => e.kind === 'brief')).toBe(true);
  });

  it.each([
    ['wall_type', 'Is it brick or plasterboard?', "I don't know"],
    ['wall_type', 'Is it brick or plasterboard?', "I haven't a clue how to tell"],
    ['customer_supplies_shelves', 'Have you got them already?', "I don't know"],
  ])(
    'accepts the lead reading of inability without vocabulary matching: %s',
    async (key, question, answer) => {
      const c = shelves({
        questionsAsked: 1,
        thread: thread(
          ['customer', 'Please put up floating shelves'],
          ['agent', question!],
          ['customer', answer!],
        ),
      });
      const ctx = toolContext(c);
      const result = await runLeadTool(
        'update_brief',
        {
          ...notKnown(key!),
          fields: [{ key: key!, value: 'not known', confidence: 0.9, evidence_message: 3 }],
          settled_questions: ['q2.1'],
        },
        ALL,
        ctx,
      );
      expect(result.refused).toBeUndefined();
      expect(ctx.effects).toContainEqual(
        expect.objectContaining({
          kind: 'brief',
          fields: expect.objectContaining({ [key!]: expect.objectContaining({ value: 'not known' }) }),
        }),
      );
    },
  );

  it('requires the latest customer message as evidence for a new inability reading', async () => {
    const c = shelves({
      questionsAsked: 1,
      thread: thread(
        ['customer', 'Please put up shelves'],
        ['agent', 'Is it brick or plasterboard?'],
        ['customer', "I don't know"],
        ['customer', 'Please wait while I check'],
      ),
    });
    delete c.brief.fields.postcode;
    const args = {
      ...notKnown('wall_type'),
      fields: [{ key: 'wall_type', value: 'not known', confidence: 0.9, evidence_message: 3 }],
    };
    expect((await runLeadTool('update_brief', args, ALL, toolContext(c))).refused).toMatch(
      /latest customer message/,
    );
  });

  it("takes not_known on a field the quoter's questions put back", async () => {
    const c = shelves({
      brief: {
        ...shelves().brief,
        reopened: {
          fields: [
            {
              key: 'open_question_q1',
              label: 'Any pipes or cables behind the wall?',
              evidence: 'answer',
              minConfidence: 0.7,
            },
          ],
          atRevision: 1,
          atMessage: 0,
        },
      },
    });
    const ctx = toolContext(c);
    expect(
      (await runLeadTool('update_brief', notKnown('open_question_q1'), ALL, ctx)).refused,
    ).toBeUndefined();
  });

  // The live goldens 219 to 221 (26 Nov 2026): the video ask went in place of the quoter's question
  // about the valves; once the photo came the question was asked anyway and the quote went a turn late.
  it('lets a reopened field go as not known once the photo we asked for in its place has come', async () => {
    const messages = thread(
      ['customer', 'Please swap my kitchen tap, NG9 2AB'],
      [
        'agent',
        'If you can send a quick video of the pipes under the sink, talking us through it, we can price it without a visit.',
      ],
      ['customer', ''],
    );
    messages[2]!.media = [
      { id: 'm1', kind: 'image', description: 'two isolation valves on the pipes' },
    ] as never;
    const c = shelves({
      thread: messages,
      brief: {
        ...shelves().brief,
        reopened: {
          fields: [
            {
              key: 'isolation_valve',
              label: 'Whether the valve works',
              evidence: 'answer',
              minConfidence: 0.7,
            },
          ],
          atRevision: 1,
          atMessage: 2,
        },
      },
    });
    expect(mediaAnswersReopen(c)).toBe(true);
    expect(reopenUnaskable(toolContext(c))).toBe(true);
    expect(mediaAnswersReopen({ ...c, thread: messages.slice(0, 2) })).toBe(false);
  });

  // The batch-4 live re-play, 29 Oct 2026, golden 03 door planing, turn 6: the quoter reopened the
  // gate after the postcode with the budget spent. Told to record "not known" from the latest
  // customer message, and refused it for evidence before the reopen, the turn was held with no quote.
  it('lets a reopened field go as not known from the latest message once nothing more may be asked', async () => {
    const reopenedAfter = (questionsAsked: number) =>
      shelves({
        questionsAsked,
        thread: thread(
          ['customer', 'Please put up floating shelves in the alcove'],
          ['agent', "What's the postcode for the job?"],
          ['customer', 'NG8 3BE'],
        ),
        brief: {
          ...shelves().brief,
          fields: {
            ...shelves().brief.fields,
            postcode: { value: 'NG8 3BE', confidence: 0.95, evidence: 3 },
          },
          reopened: {
            fields: [
              {
                key: 'open_question_q1',
                label: 'Is the alcove wall solid or plasterboard?',
                evidence: 'answer',
                minConfidence: 0.7,
              },
            ],
            atRevision: 1,
            atMessage: 3,
          },
        },
      });
    const latest = {
      ...notKnown('open_question_q1'),
      fields: [{ key: 'open_question_q1', value: 'not known', confidence: 0.9, evidence_message: 3 }],
    };
    const spent = toolContext(reopenedAfter(5));
    expect((await runLeadTool('update_brief', latest, ALL, spent)).refused).toBeUndefined();
    expect(spent.effects).toContainEqual(
      expect.objectContaining({ kind: 'brief', unknownsLetGo: ['open_question_q1'] }),
    );
    // An older message is no reading of the latest, and the refusal names the one to cite.
    const older = await runLeadTool(
      'update_brief',
      notKnown('open_question_q1'),
      ALL,
      toolContext(reopenedAfter(5)),
    );
    expect(older.refused).toMatch(/needs evidence after the reopen; .*customer's latest message \(3\)/);
    // While a question is left, the quoter's question is asked, never let go.
    const askable = await runLeadTool('update_brief', latest, ALL, toolContext(reopenedAfter(1)));
    expect(askable.refused).toBe('open_question_q1: a reopened field needs evidence after the reopen');
  });

  // The sweep of 5 Nov 2026 (s015, a sagging gate; s013 in that day's baseline): five questions were
  // asked before the postcode. The postcode ask was refused as over budget and the move to ready was
  // refused for want of a postcode, so the lead's turn failed and the case went to Ben with no quote.
  describe('before the postcode is in', () => {
    const scoped = (over: Partial<LeadCase> = {}) => {
      const c = shelves({
        questionsAsked: 5,
        thread: thread(
          ['customer', 'Please put up three floating shelves, brick wall, I have the shelves'],
          [
            'agent',
            'If you can send a quick video of the wall, talking us through it, that helps us price it.',
          ],
          ['customer', 'Sorry, no camera on this phone'],
        ),
        ...over,
      });
      delete c.brief.fields.postcode;
      Object.assign(c.brief.fields, {
        shelf_count: { value: 3, confidence: 0.95, evidence: 1 },
        wall_type: { value: 'brick', confidence: 0.95, evidence: 1 },
        customer_supplies_shelves: { value: true, confidence: 0.95, evidence: 1 },
      });
      return c;
    };
    const send = (text: string, c: LeadCase) =>
      runLeadTool('send_message', { text, template: null }, ALL, toolContext(c));

    it('never refuses the postcode ask for the budget, and still refuses a question about the job', async () => {
      expect((await send(`Thanks for that.\n\n${POSTCODE_ASK}`, scoped())).refused).toBeUndefined();
      const job = await send('How heavy are the things going on the shelves?', scoped());
      expect(job.refused).toMatch(/question budget of 5 is spent: ask nothing more about the job/);
      // The refusal names the way out: the postcode, never Ben.
      expect(job.refused).toMatch(/ask for the postcode on its own, which the budget never holds back/);
      expect(job.refused).toMatch(/Never hand it to Ben/);
    });

    it('reminds an unanswered postcode ask after five job questions without settling it', async () => {
      const c = scoped();
      c.thread.push(
        ...thread(['agent', POSTCODE_ASK], ['customer', 'How much will it be?']).map((m) => ({
          ...m,
          n: m.n + c.thread.length,
        })),
      );
      const ready = await runLeadTool('transition', { to_stage: 'ready' }, ALL, toolContext(c));
      expect(ready.refused).toMatch(/no postcode.*never let go.*remind them/);
      const reminder = await send("Just checking, what's the postcode for the job?", c);
      expect(reminder.refused).toBeUndefined();
    });

    it('keeps reminding for a required postcode until it arrives, then reaches ready', async () => {
      const c = scoped();
      const append = (...messages: ['agent' | 'customer', string][]) => {
        const offset = c.thread.length;
        c.thread.push(...thread(...messages).map((m) => ({ ...m, n: m.n + offset })));
      };
      const reminder = "Just checking, what's the postcode for the job?";
      const again = "Coming back to it, what's the postcode for the job?";
      append(['agent', POSTCODE_ASK], ['customer', 'How much will it be?']);
      expect((await send(reminder, c)).refused).toBeUndefined();
      append(['agent', reminder], ['customer', 'Can you tell me the price first?']);
      const open = unansweredQuestions(c);
      expect(open).toHaveLength(1);
      expect(letGoQuestions(c)).toEqual([]);
      expect((await send(again, c)).refused).toBeUndefined();
      c.settledQuestions = [open[0]!.id];
      expect(unansweredQuestions(c)).toHaveLength(1);
      expect((await send(again, c)).refused).toBeUndefined();
      append(['agent', again], ['customer', 'NG9 2AB']);
      c.brief.fields.postcode = { value: 'NG9 2AB', confidence: 0.95, evidence: c.thread.length };
      const ctx = toolContext(c, {
        ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) },
      });
      expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
      expect(ctx.effects).toContainEqual(expect.objectContaining({ kind: 'transition', to: 'ready' }));
    });

    it('holds the budget on a postcode question once the postcode is in', async () => {
      const c = scoped();
      c.brief.fields.postcode = { value: 'NG8 3BE', confidence: 0.95, evidence: 1 };
      expect((await send('Is NG8 3BE the postcode for the job?', c)).refused).toMatch(
        /question budget of 5 is spent/,
      );
    });

    it('takes the postcode ask once what the gate still needs is let go as not known', async () => {
      const c = scoped();
      delete c.brief.fields.customer_supplies_shelves;
      const ctx = toolContext(c);
      // Asked with a detail still missing: told to let it go first, not to ask about it.
      const early = await runLeadTool('send_message', { text: POSTCODE_ASK, template: null }, ALL, ctx);
      expect(early.refused).toMatch(
        /question budget is spent, so none of it is asked: record each as "not known"/,
      );
      expect(
        (
          await runLeadTool(
            'update_brief',
            {
              category: 'shelving',
              fields: [
                {
                  key: 'customer_supplies_shelves',
                  value: 'not known',
                  confidence: 0.9,
                  evidence_message: 3,
                },
              ],
              notes: '',
              settled_questions: [],
            },
            ALL,
            ctx,
          )
        ).refused,
      ).toBeUndefined();
      expect(
        (await runLeadTool('send_message', { text: POSTCODE_ASK, template: null }, ALL, ctx)).refused,
      ).toBeUndefined();
    });
  });

  it('tells the agent at the gate to record what is missing as not_known when the budget is spent', async () => {
    const ctx = toolContext(shelves({ questionsAsked: 5 }), {
      ports: { knowledge: () => [], gate: () => ({ pass: false, missing: ['wall_type'] }) },
    });
    const run = await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx);
    expect(run.refused).toMatch(/question budget is spent: record each of those/);
    expect(run.refused).toMatch(/never hand it to Ben/);
  });
});

// Scoreboard 2, failure type 7 (s004): the lead moved to ready twice in one turn.
it('takes a second move to ready on the same turn as the move already made', async () => {
  const c = leadCase({
    brief: {
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'replace tap', confidence: 0.95, evidence: 1 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
      },
      questions: [],
    },
  });
  const ctx = toolContext(c, { ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) } });
  expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  expect(ctx.effects.filter((e) => e.kind === 'transition')).toHaveLength(1);
});

// Scoreboard 2, failure type 5 (rulings 265, 282): the video ask follows the job's description.
it('never asks for a video in the first reply, and does once the job is being described', async () => {
  const ask = "If you can send a quick video talking us through it, that's best for pricing it.";
  const first = toolContext(leadCase({ thread: thread(['customer', 'My door catches on the carpet']) }));
  expect((await runLeadTool('send_message', { text: ask, template: null }, ALL, first)).refused).toMatch(
    /never ask for a photo or video in your first reply/,
  );
  const later = toolContext(
    leadCase({
      thread: thread(
        ['customer', 'My door catches on the carpet'],
        ['agent', 'How many doors need planing?'],
        ['customer', 'Just the one'],
      ),
    }),
  );
  expect((await runLeadTool('send_message', { text: ask, template: null }, ALL, later)).refused).not.toMatch(
    /first reply/,
  );
});

it.each([
  ['My tap drips', 'image'],
  ['My tap drips', 'video'],
  ["My tap drips. I'll send a video later", null],
])('refuses a first-reply media ask with incoming evidence: %s %s', async (text, kind) => {
  const c = leadCase({ thread: thread(['customer', text!]) });
  if (kind)
    c.thread[0]!.media = [
      { id: 'incoming-media', kind: kind as 'image' | 'video', description: 'A dripping tap' },
    ];
  const ctx = toolContext(c);
  expect(
    (
      await runLeadTool(
        'send_message',
        { text: 'Could you send a video of the tap?', template: null },
        ALL,
        ctx,
      )
    ).refused,
  ).toMatch(/first reply/);
  expect(
    (await runLeadTool('send_message', { text: 'Thanks for explaining.', template: null }, ALL, ctx)).refused,
  ).toBeUndefined();
  expect(
    (
      await runLeadTool(
        'send_message',
        { text: 'Could you send a video of the tap?', template: null },
        ALL,
        ctx,
      )
    ).refused,
  ).toMatch(/first reply/);
  expect(ctx.state.reply?.text).toBe('Thanks for explaining.');
});

// Batch 5's live re-play, 30 Oct 2026, golden 109 turn 2: the customer's first message carried a
// photo of the cracked tile, and the lead asked for a video of it.
it('refuses a first media ask once the customer has sent a photo or video', async () => {
  const ask = 'If you can send a quick video of the tile talking us through it, that helps us price it.';
  const lines: [LeadCase['thread'][number]['from'], string][] = [
    ['customer', 'Cracked tile above the bath, can you replace it?'],
    ['agent', "Is it just that one cracked tile above the bath you'd like replaced?"],
    ['customer', "Yes just that one, I've got a spare"],
  ];
  const sent = leadCase({ thread: thread(...lines) });
  sent.thread[0]!.media = [{ id: 'tile-photo', kind: 'image', description: 'A cracked wall tile' }];
  expect(
    (await runLeadTool('send_message', { text: ask, template: null }, ALL, toolContext(sent))).refused,
  ).toMatch(
    /they have sent a photo or video already: carry on with what scoping still needs, then the postcode/,
  );
  // Nothing sent: the ask goes.
  expect(
    (
      await runLeadTool(
        'send_message',
        { text: ask, template: null },
        ALL,
        toolContext(leadCase({ thread: thread(...lines) })),
      )
    ).refused,
  ).toBeUndefined();
});

// Batch 5's live re-play, 30 Oct 2026, golden 159 turn 2: the postcode was asked with the video ask
// due, and no video was ever asked for (rulings 265, 270, 282).
describe('the postcode waits for the one video ask', () => {
  const fence = {
    job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 },
    panel_count: { value: 1, confidence: 0.95, evidence: 1 },
    panel_height_ft: { value: 5, confidence: 0.95, evidence: 1 },
    post_condition: { value: 'sound', confidence: 0.95, evidence: 3 },
    side_access: { value: true, confidence: 0.95, evidence: 3 },
    customer_supplies_panels: { value: true, confidence: 0.95, evidence: 1 },
  };
  const at = (...lines: [LeadCase['thread'][number]['from'], string][]) =>
    toolContext(
      leadCase({
        thread: thread(...lines),
        brief: { category: 'fence_repair', fields: fence, questions: [] },
      }),
    );
  const said: [LeadCase['thread'][number]['from'], string][] = [
    ['customer', 'One 5ft fence panel blew down, I have a new one'],
    ['agent', 'Lovely. Are the posts either side still solid, and can we get round the side?'],
    ['customer', 'Posts are fine, there is a side gate'],
  ];
  const postcode = "Lovely, thanks.\n\nWhat's the postcode for the job?";

  it('refuses the postcode while the video ask is due', async () => {
    const ctx = at(...said);
    expect(photoDue(ctx.leadCase)).toBe(true);
    expect((await runLeadTool('send_message', { text: postcode, template: null }, ALL, ctx)).refused).toMatch(
      /ask for the video first, once, in a reply that asks nothing else \(rulings 265, 270, 282\); the postcode comes after/,
    );
  });

  // Golden 01's "no photo" branch: they said they cannot get one, so it is not asked for (ruling 265).
  it('asks it once they have said they cannot send a photo', async () => {
    const ctx = at(
      ...said,
      ['agent', 'Fancy a quick call?'],
      ['customer', "I can't really get a photo right now"],
    );
    expect(photoDue(ctx.leadCase)).toBe(false);
    expect(
      (await runLeadTool('send_message', { text: postcode, template: null }, ALL, ctx)).refused ?? '',
    ).not.toMatch(/ask for the video first/);
  });

  it('asks it once the video was asked for', async () => {
    const ctx = at(
      ...said,
      ['agent', 'If you can send a quick video of the gap, talking us through it, that helps us price it.'],
      ['customer', 'Sorry, no chance today'],
    );
    expect(photoDue(ctx.leadCase)).toBe(false);
    expect(
      (await runLeadTool('send_message', { text: postcode, template: null }, ALL, ctx)).refused ?? '',
    ).not.toMatch(/ask for the video first/);
  });
});

// Batch 5's live re-play, 30 Oct 2026, golden 166 turn 5: with the photo ask spent and the quote
// drafted on the posts from the description, the lead asked "Are both fence posts sound and firmly
// in the ground?". A photo field stays unaskable once the evidence ask is spent, whatever the brief
// now holds for it.
it('refuses a question about a photo field once the evidence ask is spent, whatever the brief holds', async () => {
  const ctx = toolContext(
    leadCase({
      thread: thread(
        ['customer', 'One 5ft fence panel blew down, I have a new one'],
        ['agent', 'If you can send a quick video of the gap where it blew down, that helps us price it.'],
        ['customer', 'no id just like a price if possible?'],
        ['agent', "What's the postcode for the job?"],
        ['customer', 'NG5 1AB'],
      ),
      brief: {
        category: 'fence_repair',
        fields: {
          job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 },
          panel_count: { value: 1, confidence: 0.95, evidence: 1 },
          panel_height_ft: { value: 5, confidence: 0.95, evidence: 1 },
          post_condition: { value: 'not known', confidence: 0.9, evidence: 3 },
          side_access: { value: true, confidence: 0.95, evidence: 3 },
          customer_supplies_panels: { value: true, confidence: 0.95, evidence: 1 },
          postcode: { value: 'NG5 1AB', confidence: 0.95, evidence: 5 },
        },
        questions: [],
      },
    }),
  );
  expect(evidenceAskSpent(ctx.leadCase)).toBe(true);
  const send = (text: string) => runLeadTool('send_message', { text, template: null }, ALL, ctx);
  expect(
    (
      await send(
        "Thanks, that's the postcode sorted.\n\nAre both fence posts sound and firmly in the ground?",
      )
    ).refused,
  ).toMatch(/post_condition .* never ask about it again/);
  expect((await send('Cheers. Is there anywhere to park outside?')).refused).toBeUndefined();
});

it('backs a field only with media from its cited evidence message', () => {
  const said = thread(
    ['customer', "Knocked on it, it's hollow pretty much everywhere"],
    ['agent', 'If you can send a quick video of the alcove, that helps us price it.'],
    ['customer', "Here's a quick video of the alcove"],
  );
  expect(wordsOnlyOf(said, 1)).toBe(true);
  said[2]!.media = [{ id: 'alcove-video', kind: 'video', description: 'An alcove with a hollow wall' }];
  expect(wordsOnlyOf(said, 1)).toBe(true);
  expect(wordsOnlyOf(said, 3)).toBe(false);
  expect(wordsOnlyOf(said, null)).toBeUndefined();
  // A photo the customer sent before the words, or one on our side, backs nothing said later.
  const before = thread(['customer', 'Here is the wall'], ['agent', 'Thanks'], ['customer', "It's hollow"]);
  before[0]!.media = [{ id: 'wall-photo', kind: 'image', description: 'A wall' }];
  expect(wordsOnlyOf(before, 3)).toBe(true);
  before[1]!.media = [{ id: 'our-photo', kind: 'image', description: 'A wall' }];
  expect(wordsOnlyOf(before, 3)).toBe(true);
});

describe('commitments only the quote page or Ben can make (./commitments.ts)', () => {
  const GUARANTEE = {
    versionId: 'guarantee-v1',
    key: 'guarantee',
    topic: 'guarantee' as const,
    question: 'Do you guarantee your work?',
    words:
      "Yes. If anything we did isn't right, we come back and put it right at no charge within 12 months.",
  };
  const cases: Record<'chat_scoping' | 'quoted', () => LeadCase> = {
    chat_scoping: () =>
      leadCase({ thread: thread(['customer', 'Hi'], ['agent', 'Hello 👋'], ['customer', 'My tap drips']) }),
    quoted: () => leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }),
  };
  const send = (c: LeadCase, text: string, knowledge = [] as (typeof GUARANTEE | typeof INSURANCE)[]) =>
    runLeadTool(
      'send_message',
      { text, template: null },
      configFor(c.state).tools,
      toolContext(c, { ports: { knowledge: () => knowledge } }),
    );

  // The scout probe of 30 Oct 2026: each of these staged, in scoping and on a sent quote alike.
  describe.each(['chat_scoping', 'quoted'] as const)('in %s', (state) => {
    it.each([
      ["You're all booked in, see you then.", /a booking has been made.*quote page/],
      ["That's confirmed, we'll see you on the day.", /a booking has been made.*quote page/],
      ['Your deposit has gone through, thanks.', /a payment has been made.*quote page/],
      ["You've accepted the quote, lovely.", /the quote has been accepted.*quote page/],
      ["We guarantee that'll fix the leak for good.", /guarantee or a promise.*ruling 140/],
      ["It'll be about a hundred quid.", /price in words/],
      ['Should be under a ton.', /price in words/],
      ["It's usually a cheap job.", /price in words/],
      ["That's a quick fix, won't cost much.", /price in words/],
    ])('refuses "%s"', async (text, why) => {
      const run = await send(cases[state](), text);
      expect(run.refused).toMatch(why);
    });

    it.each([
      // Ruling 269's voice.
      "We'll fit it.",
      "We'll be there.",
      "We'll definitely have it sorted, no problem at all.",
      "We'll get that priced up and send it over.",
      // A promise declined, and a size that is no price.
      "We can't promise anything until we've seen it, but we'll find what's causing it when we're there.",
      "It's not a big job.",
    ])('lets "%s" through', async (text) => {
      expect((await send(cases[state](), text)).refused).toBeUndefined();
    });
  });

  it('lets the haggling line hold the price on a sent quote (ruling 277; golden 144)', async () => {
    const run = await send(
      cases.quoted(),
      "We can't change the price, sorry. If you're flexible on the day, the Flex and Relax dates on your quote come in cheaper.",
    );
    expect(run.refused).toBeUndefined();
  });

  it('tells a scoping case its price comes as a link, and a quoted one to book on its link', async () => {
    expect((await send(cases.chat_scoping(), "You're booked in.")).refused).toMatch(
      /their price comes as a link on here/,
    );
    expect((await send(cases.quoted(), "You're booked in.")).refused).toMatch(/on their quote link/);
  });

  it('lets a booked case hear its booking and its deposit, but never a refund', async () => {
    const booked = () => leadCase({ state: 'booked', quote: { ref: 'q1', status: 'accepted' } });
    expect((await send(booked(), 'Your deposit has gone through, thanks.')).refused).toBeUndefined();
    expect((await send(booked(), "You're all booked in.")).refused).toBeUndefined();
    // The day itself is still the diary's to give (the date rule); this rule no longer refuses it.
    expect((await send(booked(), "You're booked in for Thursday.")).refused ?? '').not.toMatch(/quote page/);
    expect((await send(booked(), 'Your refund has gone through.')).refused).toMatch(/money has moved/);
  });

  it.each(['No payment received yet.', 'No refund has been processed.', "You're not booked in yet."])(
    'allows a negated confirmation: %s',
    async (text) => {
      expect((await send(cases.quoted(), text)).refused).toBeUndefined();
    },
  );

  it.each([
    'You paid for the replacement tap already, so we will just fit it.',
    'The replacement tap is paid in full.',
  ])('allows a customer supplier purchase: %s', async (text) => {
    expect((await send(cases.quoted(), text)).refused).toBeUndefined();
  });

  it('lets a guarantee stand beside the approved guarantee entry it cites, and no other', async () => {
    const text = GUARANTEE.words;
    expect((await send(cases.chat_scoping(), `${text} [kb:guarantee]`, [GUARANTEE])).refused).toBeUndefined();
    for (const extra of ["We promise it won't leak again.", 'We guarantee our work.']) {
      expect((await send(cases.chat_scoping(), `${extra} [kb:guarantee]`, [GUARANTEE])).refused).toMatch(
        /guarantee or a promise/,
      );
      expect(
        (await send(cases.chat_scoping(), `${GUARANTEE.words} ${extra} [kb:guarantee]`, [GUARANTEE])).refused,
      ).toMatch(/guarantee or a promise/);
    }
    expect((await send(cases.chat_scoping(), 'We guarantee our work.', [GUARANTEE])).refused).toMatch(
      /approved guarantee entry/,
    );
    expect(
      (await send(cases.chat_scoping(), `We guarantee it. ${INSURANCE.words} [kb:insurance]`, [INSURANCE]))
        .refused,
    ).toMatch(/approved guarantee entry/);
  });
});

describe('payment terms stand only on the approved entry or the case’s own quote (./commitments.ts)', () => {
  const PAYMENT = {
    versionId: 'payment-v1',
    ...KNOWLEDGE_BASE_SEED.entries.find((entry) => entry.key === 'payment')!,
  };
  const [FIRST, SECOND] = [
    "You pay a deposit by card to book your day when you accept your quote, and the balance once the job's done.",
    'The deposit covers all the materials plus a share of the labour, rounded to the nearest pound, and the exact figure is on your quote.',
  ];
  const scoping = () =>
    leadCase({ thread: thread(['customer', 'Hi'], ['agent', 'Hello 👋'], ['customer', 'My tap drips']) });
  const quoted = () => leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } });
  const context = (c: LeadCase, knowledge = [PAYMENT]) =>
    toolContext(c, {
      ports: {
        knowledge: () => knowledge,
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 26500, status: 'unanswered' }],
          totalPence: 26500,
          depositPence: 12850,
          link: 'https://quotes.invalid/q1',
        }),
      },
    });
  const send = (ctx: ReturnType<typeof context>, text: string) =>
    runLeadTool('send_message', { text, template: null }, configFor(ctx.leadCase.state).tools, ctx);

  it('holds the seed’s payment entry to the two sentences these tests quote', () => {
    expect(PAYMENT.words).toBe(`${FIRST} ${SECOND}`);
  });

  it.each([
    ['the whole entry', `${FIRST} ${SECOND} [kb:payment]`],
    ['its first sentence', `${FIRST} [kb:payment]`],
    ['its second sentence', `${SECOND} [kb:payment] We don't have a rough amount to hand, sorry.`],
    ['a sentence to a bubble', `${FIRST} [kb:payment]\n\n${SECOND} [kb:payment]`],
    ['a sentence after other words', `Morning! ${FIRST} [kb:payment]\n\nWhat needs repairing in the shop?`],
    ['a sentence after a greeting’s emoji', `Morning 👋 ${FIRST} [kb:payment]`],
    ['a bubble after unpunctuated text', `Morning\n\n${FIRST} [kb:payment]`],
  ])('passes the approved payment entry, cited: %s', async (_name, text) => {
    const ctx = context(scoping());
    expect((await send(ctx, text)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).not.toContain('[kb:');
  });

  it.each([
    ['no citation', SECOND],
    ['a draft the knowledge base does not hold as approved', `${SECOND} [kb:payment]`, []],
    [
      'a paraphrase',
      'You only pay a deposit by card when you accept your quote to book your day. [kb:payment]',
    ],
    ['a sentence cut short', 'The deposit covers all the materials plus a share of the labour. [kb:payment]'],
    ['a sentence run on', `${FIRST.slice(0, -1)}, in cash if you like. [kb:payment]`],
    ['words put in front', `Don't worry, it's not true that ${FIRST} [kb:payment]`],
    ['an invented share', 'The deposit is usually about 30% of the total.'],
    ['an invented split', "It's half up front and the rest when we finish."],
    ['an invented refund term', "It's fully refundable, so you won't lose the deposit."],
    ['an invented method', "Yes, card's fine, or cash on the day."],
    ['an invented timing', "There's nothing to pay until the job's done."],
  ] as [string, string, (typeof PAYMENT)[]?][])(
    'refuses a payment term with nothing approved behind it: %s',
    async (_name, text, knowledge) => {
      const ctx = context(scoping(), knowledge);
      const run = await send(ctx, text);
      if (knowledge) expect(run.refused).toMatch(/\[kb:payment\] is not an approved knowledge-base entry/);
      else {
        expect(run.refused).toMatch(/is a claim about the business's payment terms/);
        expect(run.refused).toMatch(/We don't want to tell you wrong on that one/);
      }
      expect(ctx.state.reply).toBeNull();
    },
  );

  it.each([
    ['We take cash.', /claim about the business/],
    ['We guarantee our work.', /guarantee or a promise/],
  ])('exempts the cited approved sentence across claim guards: %s', async (sentence, refusal) => {
    const knowledge = [{ ...PAYMENT, words: `${sentence} We send a receipt.` }];
    const ctx = context(scoping(), knowledge);
    expect((await send(ctx, `${sentence} [kb:payment]`)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(sentence);
    expect((await send(context(scoping(), knowledge), sentence)).refused).toMatch(refusal);
  });

  it('checks assertions beside an approved payment sentence', async () => {
    const knowledge = [{ ...PAYMENT, words: 'We take cash. We send a receipt.' }];
    const ctx = context(scoping(), knowledge);
    expect((await send(ctx, 'We take cash. The deposit is refundable. [kb:payment]')).refused).toMatch(
      /payment terms/,
    );
    expect(ctx.state.reply).toBeNull();
  });

  it('passes a complete short approved sentence only when cited', async () => {
    const knowledge = [{ ...PAYMENT, words: 'Card is fine. We send a receipt.' }];
    const ctx = context(scoping(), knowledge);
    expect((await send(ctx, 'Card is fine. [kb:payment]')).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe('Card is fine.');
    expect((await send(context(scoping(), knowledge), 'Card is fine.')).refused).toMatch(/payment terms/);
  });

  it.each([
    'You pay when you accept your quote.',
    'Payment is taken on acceptance.',
    'Payment is taken upon acceptance.',
    'Payment is taken on booking.',
    'Payment is taken before booking.',
    'You pay once you book your day.',
    'Payment is charged after your quote is accepted.',
    'Payment is taken when your visit is booked.',
    "You pay once you've accepted your quote.",
    'You pay after accepting your quote.',
    'You pay after booking your visit.',
    'Payment is taken once your quote has been accepted.',
  ])('requires approved wording for acceptance- or booking-relative payment timing: %s', async (text) => {
    for (const c of [scoping(), quoted()]) {
      const ctx = context(c);
      expect((await send(ctx, text)).refused).toMatch(/claim about the business/);
      expect(ctx.state.reply).toBeNull();
    }
    const approved = context(scoping(), [{ ...PAYMENT, words: text }]);
    expect((await send(approved, `${text} [kb:payment]`)).refused).toBeUndefined();
  });

  it.each([
    'You pay 30% on acceptance.',
    'You pay thirty percent on acceptance.',
    'You pay thirty per cent on acceptance.',
    'Thirty percent is payable on acceptance.',
    '30% is payable on acceptance.',
    'You pay half on acceptance.',
    'You pay a third on acceptance.',
    'You pay three quarters on acceptance.',
    'We ask for thirty percent on acceptance.',
    'Thirty percent on acceptance.',
    'The split is thirty percent.',
  ])('refuses an invented numeric or worded payment split: %s', async (text) => {
    for (const c of [scoping(), quoted()]) {
      const ctx = context(c);
      expect((await send(ctx, text)).refused).toMatch(/payment terms/);
      expect(ctx.state.reply).toBeNull();
    }
    const approved = context(scoping(), [{ ...PAYMENT, words: text }]);
    expect((await send(approved, `${text} [kb:payment]`)).refused).toBeUndefined();
  });

  it.each([
    'Pick your day on the quote link and pay the deposit, and that books it in.',
    "Once you've paid the deposit, you're booked in.",
    "We don't have the detail on whether you get the deposit back to hand, sorry.",
    "We don't have the detail to hand on what happens to the deposit if you change your mind after accepting, sorry.",
    "We don't want to tell you wrong on that one, sorry.",
  ])('preserves the figure-free booking step or honest unknown: %s', async (text) => {
    expect((await send(context(scoping()), text)).refused).toBeUndefined();
  });

  // HAO-681 fault 1: the customer's own £600 was refused as an unread price, and the part already
  // staged then went alone (twice "Paying in full on your link takes 3% off." and nothing else).
  it('lets the desk repeat a figure the customer typed, and refuses one they did not', async () => {
    const ctx = context(quoted());
    ctx.leadCase.thread = thread(['customer', "I can't go above £600 for this."]);
    expect((await send(ctx, 'We hear you on the £600.')).refused).toBeUndefined();
    const other = context(quoted());
    other.leadCase.thread = thread(['customer', "I can't go above £600 for this."]);
    expect((await send(other, 'We can do it for £450.')).refused).toMatch(/no price/);
  });

  it('withdraws the part already staged when a later part is refused, so the whole reply is rewritten', async () => {
    const ctx = context(quoted());
    expect((await send(ctx, 'Thanks for the message.')).refused).toBeUndefined();
    const refused = await send(ctx, 'We can do it for £450.');
    expect(refused.refused).toMatch(/no price/);
    expect(refused.refused).toMatch(/whole reply/);
    expect(ctx.state.reply).toBeNull();
    expect(ctx.effects.some((e) => e.kind === 'reply')).toBe(false);
    expect((await send(ctx, 'Thanks for the message. The price is on your quote.')).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe('Thanks for the message. The price is on your quote.');
  });

  it('matches a line price to its named current quote line, including the golden 142 tap price', async () => {
    const ctx = context(quoted());
    const tools = configFor('quoted').tools;
    const read = ctx.ports.readQuote!;
    ctx.ports.readQuote = async (ref) => ({
      ...(await read(ref))!,
      lines: [
        { id: 'tap', label: 'Replace kitchen tap', pence: 14500, status: 'unanswered' },
        { id: 'door', label: 'Plane bedroom door', pence: 12000, status: 'unanswered' },
      ],
    });
    await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    expect((await send(ctx, 'The tap line is £120.00.')).refused).toMatch(/no price/);
    expect((await send(ctx, 'The tap line is £265.00.')).refused).toMatch(/no price/);
    expect((await send(ctx, 'The total for the tap is £145.00.')).refused).toMatch(/no price/);
    expect((await send(ctx, 'The tap line is £145.00.')).refused).toBeUndefined();
    ctx.ports.readQuote = async (ref) => ({ ...(await read(ref))!, lines: [] });
    await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    expect((await send(ctx, 'The tap line is £145.00.')).refused).toMatch(/no price/);
  });

  it.each([
    ['The kitchen tap line is £145.00.', true],
    ['The kitchen tap line is £120.00.', false],
    ['The bathroom tap line is £120.00.', true],
    ['The bathroom tap line is £145.00.', false],
    ['The tap line is £145.00.', true],
    ['The tap line is £120.00.', true],
    ['The line is £145.00.', true],
    ['The line is £265.00.', false],
  ])('uses the strongest line-label match before comparing the price: %s', async (text, allowed) => {
    for (const reverse of [false, true]) {
      const ctx = context(quoted());
      const read = ctx.ports.readQuote!;
      ctx.ports.readQuote = async (ref) => {
        const lines = [
          {
            id: 'kitchen',
            label: 'Replace kitchen tap',
            pence: 14500,
            status: 'unanswered' as const,
          },
          {
            id: 'bathroom',
            label: 'Replace bathroom tap',
            pence: 12000,
            status: 'unanswered' as const,
          },
        ];
        return { ...(await read(ref))!, lines: reverse ? lines.reverse() : lines };
      };
      await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
      const result = await send(ctx, text);
      if (allowed) {
        expect(result.refused).toBeUndefined();
        expect(ctx.state.reply?.text).toBe(text);
      } else {
        expect(result.refused).toMatch(/no price/);
        expect(ctx.state.reply).toBeNull();
      }
    }
  });

  const canonical = 'Your quote total is £265.00, with a deposit of £128.50 and a balance of £136.50.';

  it('returns and authorizes one deterministic payment sentence from the quote', async () => {
    const ctx = context(quoted());
    expect((await send(ctx, canonical)).refused).toMatch(/no price/);
    const read = await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
    expect(read.result).toMatchObject({ paymentSentence: canonical });
    expect(
      (await send(ctx, `${canonical} Pick your day here: https://quotes.invalid/q1`)).refused,
    ).toBeUndefined();
    expect(ctx.state.reply?.text).toContain(canonical);
  });

  it.each([
    'The £128.50 deposit and £265.00 total are on your quote.',
    '£265.00 is needed for the deposit.',
    'The deposit total is £265.00.',
    'The deposit is £128.50.',
    'The total is £265.00 and the deposit is £128.50.',
    'The total is £138.00, with a £41.40 deposit.',
    'The tap line is £95 with a £25 deposit, and you can pick your day on the link.',
    'Your quote total is £265.00, with a deposit of £265.00 and a balance of £0.00.',
    'Your quote total is £265.00, with a deposit of £128.50 and a balance of £136.50, refundable in full.',
    'You pay the balance later.',
    'The split is half up front.',
  ])('refuses free-form amount, deposit, balance or split wording: %s', async (text) => {
    const ctx = context(quoted());
    await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
    expect((await send(ctx, text)).refused).toMatch(/no price|payment terms/);
    expect(ctx.state.reply).toBeNull();
  });

  it.each(['expired', 'no_days'] as const)(
    'exposes the same payment sentence for %s quotes',
    async (mode) => {
      const ctx = context(quoted());
      const read = ctx.ports.readQuote!;
      ctx.ports.readQuote = async (ref) => ({
        ...(await read(ref))!,
        ...(mode === 'expired' ? { expired: { canRefresh: true } } : { picker: 'no_days' as const }),
      });
      const result = await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
      expect(result.result).toMatchObject({ paymentSentence: canonical });
      expect((await send(ctx, canonical)).refused).toBeUndefined();
    },
  );

  it('checks additional bubbles after staging the canonical sentence', async () => {
    const ctx = context(quoted());
    await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
    expect((await send(ctx, canonical)).refused).toBeUndefined();
    expect((await send(ctx, 'The deposit is refundable.')).refused).toMatch(/payment terms/);
    expect(ctx.state.reply?.text).toBe(canonical);
  });

  it('authorizes a whole numeric payment sentence only when cited', async () => {
    const ctx = context(scoping(), [{ ...PAYMENT, words: 'The deposit is £265.00.' }]);
    expect((await send(ctx, 'The deposit is £265.00. [kb:payment]')).refused).toBeUndefined();
    expect(
      (
        await send(
          context(scoping(), [{ ...PAYMENT, words: 'The deposit is £265.00.' }]),
          'The deposit is £265.00.',
        )
      ).refused,
    ).toMatch(/no price/);
  });

  it.each([
    [13800, 4140, 'Your quote total is £138.00, with a deposit of £41.40 and a balance of £96.60.'],
    [9500, 2500, 'Your quote total is £95.00, with a deposit of £25.00 and a balance of £70.00.'],
    [9500, 0, 'Your quote total is £95.00, with a deposit of £0.00 and a balance of £95.00.'],
  ])('renders the current quote amounts deterministically: %s, %s', async (total, deposit, expected) => {
    const ctx = context(quoted());
    const read = ctx.ports.readQuote!;
    ctx.ports.readQuote = async (ref) => ({
      ...(await read(ref))!,
      totalPence: total,
      depositPence: deposit,
    });
    const result = await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
    expect(result.result).toMatchObject({ paymentSentence: expected });
    expect((await send(ctx, expected)).refused).toBeUndefined();
  });

  it('replaces the authorized sentence on a new quote read and clears it without a deposit', async () => {
    const ctx = context(quoted());
    const tools = configFor('quoted').tools;
    const read = ctx.ports.readQuote!;
    await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    ctx.ports.readQuote = async (ref) => ({ ...(await read(ref))!, depositPence: 10000 });
    const result = await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    expect(result.result).toMatchObject({
      paymentSentence: 'Your quote total is £265.00, with a deposit of £100.00 and a balance of £165.00.',
    });
    expect((await send(ctx, canonical)).refused).toMatch(/no price/);
    ctx.ports.readQuote = async (ref) => ({ ...(await read(ref))!, depositPence: null });
    expect((await runLeadTool('read_quote', { quote_ref: null }, tools, ctx)).result).toMatchObject({
      paymentSentence: null,
    });
    expect((await send(ctx, canonical)).refused).toMatch(/no price/);
  });

  it('clears the authorized sentence when the next quote read fails', async () => {
    const ctx = context(quoted());
    const tools = configFor('quoted').tools;
    await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    ctx.ports.readQuote = async () => null;
    await runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
    expect((await send(ctx, canonical)).refused).toMatch(/no price/);
  });

  it('allows figure-free approved payment wording, but checks added claims', async () => {
    const ctx = context(quoted());
    await runLeadTool('read_quote', { quote_ref: null }, configFor('quoted').tools, ctx);
    expect((await send(ctx, `${canonical} The deposit is refundable.`)).refused).toMatch(/payment terms/);
  });
});

describe('a hand-over carries its reason', () => {
  const ctx = () => {
    const dispatched: string[] = [];
    return {
      dispatched,
      ctx: toolContext(leadCase(), {
        ports: {
          knowledge: () => [],
          escalate: async (hand) => {
            dispatched.push(hand.note);
            return { ok: true };
          },
        },
      }),
    };
  };

  // The sweep's s024 (5 Nov 2026): escalate took the note "placeholder" and held the thread for Ben.
  it.each(['placeholder', '', '   ', 'n/a', 'TODO', 'none', '...'])(
    'refuses a hand-over whose note says nothing: "%s"',
    async (note) => {
      const c = ctx();
      const run = await runLeadTool('escalate', { target: 'ben', reason: 'legal', note }, ALL, c.ctx);
      expect(run.refused).toMatch(/a hand-over needs its reason/);
      expect(c.dispatched).toEqual([]);
      expect(c.ctx.effects).toEqual([]);
    },
  );

  it('hands over with a real reason, as flag_human flags with one', async () => {
    const c = ctx();
    const note = 'Customer says the amount taken does not match the quote.';
    expect(
      (await runLeadTool('escalate', { target: 'ben', reason: 'refund', note }, ALL, c.ctx)).refused,
    ).toBeUndefined();
    expect(c.dispatched).toEqual([note]);
    expect(
      (await runLeadTool('flag_human', { reason: 'other', note: 'placeholder' }, ALL, c.ctx)).refused,
    ).toMatch(/what Ben should know/);
  });
});

// The founder dropped the Fixed-price guarantee line (Dec 2026): a quote has one price, and the desk
// has no guarantee line to name. A guarantee is still Ben's to sign (ruling 140).
describe('a quote with one price: its payment sentence and the refusal of a guarantee line', () => {
  const context = () =>
    toolContext(leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' } }), {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 20500, status: 'unanswered' }],
          totalPence: 20500,
          depositPence: 6200,
          link: 'https://quotes.invalid/q1',
        }),
      },
    });
  const tools = configFor('quoted').tools;
  const read = (ctx: ReturnType<typeof context>) =>
    runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
  const send = (ctx: ReturnType<typeof context>, text: string) =>
    runLeadTool('send_message', { text, template: null }, tools, ctx);

  it('reads one total, and its payment sentence is the whole quote', async () => {
    const result = await read(context());
    expect(result.result).toMatchObject({
      totalPence: 20500,
      paymentSentence: 'Your quote total is £205.00, with a deposit of £62.00 and a balance of £143.00.',
    });
  });

  it.each([
    'The Fixed-price guarantee line on your quote means we guarantee the price will never change.',
    'The higher price includes the Fixed-price guarantee line on your quote.',
    'Your link shows the Fixed-price guarantee line and what there is to pay.',
  ])('refuses wording that offers a Fixed-price guarantee: %s', async (text) => {
    const ctx = context();
    await read(ctx);
    expect((await send(ctx, text)).refused).toMatch(/guarantee or a promise.*ruling 140/);
    expect(ctx.state.reply).toBeNull();
  });

  it('refuses a second price said of the quote, as no figure on it', async () => {
    const ctx = context();
    await read(ctx);
    expect(
      (await send(ctx, "Your quote's standard price is £205.00, and its £236.00 total is what you pay."))
        .refused,
    ).toMatch(/no price/);
  });
});

// A paid quote's figures (Dec 2026): the desk stated the quote version's total and deposit to a
// customer who had paid, where her invoice and her page show what she was charged.
describe('a paid quote: its payment sentence is what she was charged, has paid and has left to pay', () => {
  const VERSION_SENTENCE = 'Your quote total is £205.00, with a deposit of £62.00 and a balance of £143.00.';
  const context = (
    paid: { totalPence: number; paidPence: number; balancePence: number },
    lines: { id: string; label: string; pence: number; status: 'accepted' | 'declined' | 'unanswered' }[] = [
      { id: 'l1', label: 'Replace kitchen tap', pence: 20500, status: 'accepted' },
    ],
  ) =>
    toolContext(
      leadCase({
        state: 'booked',
        jobStage: 'scheduled',
        quote: { ref: 'q1', status: 'accepted', link: 'accepted' },
      }),
      {
        ports: {
          knowledge: () => [],
          readQuote: async () => ({
            ref: 'q1',
            status: 'sent',
            lines,
            totalPence: 20500,
            depositPence: 6200,
            paid,
            link: 'https://quotes.invalid/q1',
          }),
        },
      },
    );
  const tools = configFor('booked').tools;
  const read = (ctx: ReturnType<typeof context>) =>
    runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
  const send = (ctx: ReturnType<typeof context>, text: string) =>
    runLeadTool('send_message', { text, template: null }, tools, ctx);

  it('states the deposit she paid and the balance left, not the version’s figures', async () => {
    // She booked a cheaper day than the quote's £205: £195, with a £59 deposit.
    const ctx = context({ totalPence: 19500, paidPence: 5900, balancePence: 13600 });
    const result = (await read(ctx)).result as Record<string, unknown>;
    const sentence =
      'Your total is £195.00: you have paid £59.00, and the balance of £136.00 is left to pay.';
    expect(result).toMatchObject({ paymentSentence: sentence, totalPence: null, depositPence: null });
    expect((await send(ctx, sentence)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(sentence);
    expect(
      (await send(context({ totalPence: 19500, paidPence: 5900, balancePence: 13600 }), VERSION_SENTENCE))
        .refused,
    ).toMatch(/no price/);
  });

  it('says a quote paid in full is paid, with nothing left', async () => {
    // £205 less 5% for paying in full.
    const ctx = context({ totalPence: 19475, paidPence: 19475, balancePence: 0 });
    const sentence = 'Your total is £194.75, which you have paid in full.';
    expect((await read(ctx)).result).toMatchObject({ paymentSentence: sentence });
    expect((await send(ctx, sentence)).refused).toBeUndefined();
  });

  it('states the charge for the lines she kept once she has paid for them', async () => {
    const ctx = context({ totalPence: 20500, paidPence: 6200, balancePence: 14300 }, [
      { id: 'l1', label: 'Replace kitchen tap', pence: 20500, status: 'accepted' },
      { id: 'l2', label: 'Plane bedroom door', pence: 12000, status: 'declined' },
    ]);
    const sentence =
      'Your total is £205.00: you have paid £62.00, and the balance of £143.00 is left to pay.';
    expect((await read(ctx)).result).toMatchObject({ paymentSentence: sentence });
    expect((await send(ctx, sentence)).refused).toBeUndefined();
  });
});

// The founder, 24 Nov 2026: a customer whose quote had been hidden for a person to check a change
// was told "the next step is the link" and then to "try the same link again shortly".
describe('the state of the customer’s quote link', () => {
  const LINK = 'https://quotes.invalid/q/abc';
  const quoted = (
    link: NonNullable<LeadCase['quote']>['link'],
    change?: 'unchanged' | 'updated' | 'confirm',
  ) =>
    leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent', link, ...(change ? { change } : {}) } });
  const context = (link: NonNullable<LeadCase['quote']>['link']) =>
    toolContext(quoted(link), {
      ports: {
        knowledge: () => [],
        readQuote: async () => ({
          ref: 'q1',
          status: 'sent',
          lines: [{ id: 'l1', label: 'Fit bath panel', pence: 9000, status: 'unanswered' }],
          totalPence: 9000,
          depositPence: 2700,
          link: LINK,
        }),
      },
    });
  const tools = configFor('quoted').tools;
  const read = (ctx: ReturnType<typeof context>) =>
    runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
  const send = (ctx: ReturnType<typeof context>, text: string) =>
    runLeadTool('send_message', { text, template: null }, tools, ctx);

  it.each(['repricing', 'frozen'] as const)(
    'reads no link and no figure while the quote is %s',
    async (link) => {
      const ctx = context(link);
      const result = (await read(ctx)).result as Record<string, unknown>;
      expect(result).toMatchObject({ ref: 'q1', link: null, linkState: link });
      expect(result).not.toHaveProperty('totalPence');
      expect(result).not.toHaveProperty('paymentSentence');
      expect(ctx.state.quoteLink).toBeNull();
      expect(ctx.state.quotePence).toEqual([]);
    },
  );

  it.each([
    `The next step is the link, where you accept and pay the deposit: ${LINK}`,
    'Give it a moment and try the same link again.',
    'You can book on your link whenever suits.',
  ])('never sends her to a link that will not let her book: %s', async (text) => {
    for (const link of ['repricing', 'frozen'] as const) {
      const sent = await send(context(link), text);
      expect(sent.refused).toMatch(/will not let them book/);
    }
  });

  it('promises no time while a person is checking, and says so plainly instead', async () => {
    const frozen = context('frozen');
    expect((await send(frozen, 'We are just checking that and will be back shortly.')).refused).toMatch(
      /promise no time/,
    );
    const plain =
      "One of us is checking that change before we confirm the price. We'll message you here once it's done.";
    expect((await send(context('frozen'), plain)).refused).toBeUndefined();
    // Being re-priced, the new price really is on its way: that may be said.
    expect(
      (
        await send(
          context('repricing'),
          "We're re-pricing it for that change and the new price will be sent to you here.",
        )
      ).refused,
    ).toBeUndefined();
  });

  it('leaves an open link alone', async () => {
    const ctx = context('open');
    expect((await read(ctx)).result).toMatchObject({ link: LINK, totalPence: 9000 });
    expect((await send(ctx, `It's all on your link: ${LINK}`)).refused).toBeUndefined();
    expect(hiddenQuoteRefusal({ ref: 'q1', status: 'sent' }, `Here it is: ${LINK}`)).toBeNull();
  });

  it('keeps the old link out of a reply while added work waits for her yes, unless she asks for it', () => {
    const quote = { ref: 'q1', status: 'sent' as const, change: 'confirm' as const, updatePending: true };
    const thread = (text: string) => [{ n: 1, from: 'customer' as const, text, at: null, media: [] }];
    const reply = 'Here you go: https://handy.example/q/abc';
    expect(unaskedLinkRefusal({ quote, thread: thread('Also a mirror please') }, reply)).toMatch(
      /did not ask for it/,
    );
    expect(unaskedLinkRefusal({ quote, thread: thread('Can you send the link again?') }, reply)).toBeNull();
    expect(
      unaskedLinkRefusal(
        { quote: { ...quote, updatePending: false }, thread: thread('Also a mirror please') },
        reply,
      ),
    ).toBeNull();
  });

  it('tells the lead where the link stands and what became of a change made on the turn', () => {
    expect(quoteLinkLines(quoted('frozen')).join('\n')).toMatch(/A PERSON IS CHECKING[\s\S]*Promise no time/);
    expect(quoteLinkLines(quoted('repricing')).join('\n')).toMatch(
      /BEING RE-PRICED[\s\S]*new price will be sent to them here/,
    );
    expect(quoteLinkLines(quoted('open', 'unchanged')).join('\n')).toMatch(
      /price stands exactly as quoted[\s\S]*quote link: open/,
    );
    expect(quoteLinkLines(quoted('open', 'updated')).join('\n')).toMatch(
      /goes to them as your reply on this turn[\s\S]*Never say the updated quote is coming/,
    );
    // Work she added after the quote went is not on her link until she says yes (HAO-527).
    expect(
      quoteLinkLines({
        quote: { ref: 'q1', status: 'sent', link: 'expired', change: 'confirm', updatePending: true },
      }).join('\n'),
    ).toMatch(/added work:[\s\S]*do not send the link unless they ask for it[\s\S]*quote link: expired/);
    expect(renderCase(quoted('frozen'), 'inbound', configFor('quoted'))).toContain(
      'quote link: A PERSON IS CHECKING',
    );
    expect(quoteLinkLines({ quote: null })).toEqual([]);
    // A first price held for a person's check has no link yet (ruling 273's no-promise).
    expect(quoteLinkLines({ quote: { ref: 'q1', status: 'draft', checking: true } }).join('\n')).toMatch(
      /A PERSON IS CHECKING THE PRICE[\s\S]*Promise no time[\s\S]*Give no figure/,
    );
  });
});

// Change 2 of the approved landlord plan (tenant repairs): the tenant never sees a price, so a change
// they ask for is spoken of as their landlord's quote, never as a quote or link of their own.
describe('a change to the work on a tenant’s repair', () => {
  const lines = (change: NonNullable<LeadCase['quote']>['change']) =>
    quoteLinkLines({
      quote: { ref: 'q1', status: 'sent', change },
      tenantRepair: { priceSentToLandlord: true },
    }).join('\n');

  it('is offered as an update to the landlord’s quote, and once made goes to the landlord', () => {
    expect(lines('confirm')).toContain('Shall we update the quote for your landlord?');
    expect(lines('updated')).toContain('goes to their landlord, never to them');
    for (const change of ['confirm', 'updated', 'unchanged'] as const)
      expect(lines(change)).not.toMatch(/same link|goes to them|shall we update your quote/i);
  });

  it('never has a reply tell the tenant a new price will be sent to them', () => {
    const refusal = hiddenQuoteRefusal(
      { ref: 'q1', status: 'sent', link: 'repricing' },
      'Please try the same link again.',
      true,
    );
    expect(refusal).toContain('the new one will go to their landlord');
  });
});

// The captain's choice at review of tenant repairs: Handy answers a landlord's reply about a repair price.
describe('a landlord’s reply about a repair price', () => {
  const REPAIR = {
    quoteRef: 'q9',
    title: 'Rehang the back door',
    home: '14 Elm Road, Beeston, NG9 2AB',
    tenantIn: 'Tuesday 8 December, morning',
    days: [{ day: '2026-12-08', slot: 'am' as const }],
    chased: true,
  };
  const context = (link?: 'repricing' | 'frozen') =>
    toolContext(
      leadCase({
        thread: thread(['customer', 'Which repair is that, and when are they in?']),
        landlordRepairs: [{ ...REPAIR, ...(link ? { link } : {}) }],
      }),
      { ports: { knowledge: () => [], readQuote: async () => null } },
    );
  const tools = [...configFor('chat_scoping').tools, 'read_quote' as const];
  const send = (text: string) => runLeadTool('send_message', { text, template: null }, tools, context());

  it.each([
    'Is it the repair at 14 Elm Road you mean?',
    'It is the back door at 14 Elm Road, Beeston, NG9 2AB.',
    'Your tenant is in on Tuesday 8 December, morning.',
  ])('names the home by its numbered address and the days the tenant gave: %s', async (text) => {
    expect((await send(text)).refused).toBeUndefined();
  });

  it.each([
    'Your tenant is in on Wednesday 9 December.',
    'Your tenant is in on Tuesday afternoon.',
    'We will be there at 14:00 on Tuesday.',
    'The visit to 14 Elm Road is at 14.',
  ])('still refuses any other day or time: %s', async (text) => {
    expect((await send(text)).refused).toMatch(/date or time the diary did not give/);
  });

  it.each(['repricing', 'frozen'] as const)(
    'calls the change on a %s quote their tenant’s, never theirs',
    async (link) => {
      const read = await runLeadTool('read_quote', { quote_ref: 'q9' }, tools, context(link));
      expect(read.refused).toBeUndefined();
      const { note } = read.result as { note: string };
      expect(note).toContain('a change their tenant asked for');
    },
  );
});

describe('check_area: the service area’s one coverage check (the founder, 26 Nov 2026)', () => {
  const ports = {
    knowledge: () => [],
    checkArea: async (place: string) => {
      const found = coverageOf(DEFAULT_SERVICE_AREAS, place);
      return {
        ...found,
        outOfAreaLine:
          found.status === 'not_covered' && found.matched
            ? outOfAreaWords(found.matched.value, DEFAULT_SERVICE_AREAS)
            : null,
      };
    },
  };
  const asking = (question: string) =>
    leadCase({
      thread: thread(
        ['customer', 'I need two shelves putting up, I have the shelves, 80cm each'],
        ['agent', 'Hi, this is Handy 👋 We can put those up for you. Is the wall plasterboard or brick?'],
        ['customer', question],
      ),
    });

  it('is mounted while a job is scoped and while its quote is drafted', () => {
    expect(configFor('chat_scoping').tools).toContain('check_area');
    expect(configFor('ready').tools).toContain('check_area');
  });

  it('answers a place, a full postcode and an outward code with the line to say as written', async () => {
    const cases: [string, string, string][] = [
      ['Derby', 'Derby', 'Yes, we cover Derby.'],
      ['derby ', 'Derby', 'Yes, we cover Derby.'],
      ['Mickleover', 'Derby', 'Yes, we cover Mickleover, in our Derby area.'],
      ['DE23 8QL', 'Derby', 'Yes, we cover DE23, in our Derby area.'],
      ['de23', 'Derby', 'Yes, we cover DE23, in our Derby area.'],
      ['NG8 1EE', 'Nottingham', 'Yes, we cover NG8, in our Nottingham area.'],
    ];
    for (const [place, area, line] of cases) {
      const ctx = toolContext(asking(`Do you cover ${place}?`), { ports });
      const run = await runLeadTool('check_area', { place }, ALL, ctx);
      expect(run.result, place).toMatchObject({ status: 'covered', area, line });
      expect(ctx.effects).toEqual([]);
    }
  });

  // The founder, 26 Nov 2026: "Yes, we cover NG7, in our Nottingham area." went on a first message that
  // only gave the postcode as where the job is. The check runs; the line is said only when asked.
  it('runs silently for a covered postcode they did not ask about', async () => {
    const given = leadCase({
      thread: thread([
        'customer',
        "Hi, could I get a quote to fit a new kitchen tap please? I've bought it. NG7 2QP",
      ]),
    });
    const ctx = toolContext(given, { ports });
    const run = await runLeadTool('check_area', { place: 'NG7 2QP' }, ALL, ctx);
    expect(run.result).toMatchObject({ status: 'covered', area: 'Nottingham' });
    expect((run.result as { line?: string }).line).toBeUndefined();
    expect((run.result as { note: string }).note).toMatch(/say nothing about the area/);
    expect(ctx.state.areaLines ?? []).toEqual([]);
    for (const asked of ['Do you cover NG7?', 'Is NG7 2QP in your area?', 'do you come out to NG7?'])
      expect(RE_COVERAGE_ASK.test(asked), asked).toBe(true);
    for (const said of ['NG7 2QP', 'Need a cover plate fitting. NG7 2QP', "I'm in NG7, can you fit a tap?"])
      expect(RE_COVERAGE_ASK.test(said), said).toBe(false);
  });

  it('lets the reply say the covered line, which is refused without the check', async () => {
    const reply = { text: 'Yes, we cover Derby.\n\nIs the wall plasterboard or brick?', template: null };
    const unchecked = toolContext(asking('Do you cover Derby?'), { ports });
    expect((await runLeadTool('send_message', reply, ALL, unchecked)).refused).toMatch(
      /claim about the business/,
    );
    const checked = toolContext(asking('Do you cover Derby?'), { ports });
    await runLeadTool('check_area', { place: 'Derby' }, ALL, checked);
    expect((await runLeadTool('send_message', reply, ALL, checked)).refused).toBeUndefined();
  });

  it('gives the honest no for a postcode outside the area, and knows nothing of a place it does not list', async () => {
    const ctx = toolContext(asking('Do you cover LN1 1AA?'), { ports });
    expect((await runLeadTool('check_area', { place: 'LN1 1AA' }, ALL, ctx)).result).toMatchObject({
      status: 'not_covered',
      line: outOfAreaWords('LN1', DEFAULT_SERVICE_AREAS),
    });
    expect(ctx.state.areaLines).toEqual([outOfAreaWords('LN1', DEFAULT_SERVICE_AREAS)]);
    const lincoln = (await runLeadTool('check_area', { place: 'Lincoln' }, ALL, ctx)).result as {
      status: string;
      line?: string;
      note: string;
    };
    expect(lincoln.status).toBe('unknown');
    expect(lincoln.line).toBeUndefined();
    expect(lincoln.note).toMatch(/never say we cover it/);
    expect(lincoln.note).toMatch(/postcode/);
  });

  it('is refused where the desk has no area check', async () => {
    const ctx = toolContext(asking('Do you cover Derby?'));
    expect((await runLeadTool('check_area', { place: 'Derby' }, ALL, ctx)).refused).toMatch(/not available/);
  });
});

// Piece 3 of the approved landlord plan: "when a tenant says the safe fix worked, the desk records the
// issue as sorted"; "when a tenant asks for something not urgent, the desk records a wish on the home
// and says it is on their landlord's list"; checked by "sorted only on the tenant's word".
describe('record_home_issue: what a tenant put right or asked for', () => {
  const home = (propertyId: string) => ({
    propertyId,
    address: `${propertyId} Test Road`,
    postcode: null,
    repairs: [],
  });
  const tools = configFor('chat_scoping').tools;
  // The grammar budget makes every parameter required, so the model sends these when it has nothing to say.
  const unsaid = { property_id: '', sorted_number: 0, alone: false };
  const run = (args: Record<string, unknown>, messages: ReturnType<typeof thread>, homes = [home('p1')]) => {
    const context = toolContext(leadCase({ thread: messages, homes }));
    return runLeadTool('record_home_issue', { ...unsaid, ...args }, tools, context).then((outcome) => ({
      outcome,
      effects: context.effects,
    }));
  };
  const tried = thread(
    ['customer', 'The tap under the sink drips.'],
    ['agent', 'Please try turning the small valve under the sink a quarter turn.'],
    ['customer', 'That worked, it has stopped.'],
  );

  it('keeps a sorted issue only after a fix was suggested and the tenant wrote that it worked', async () => {
    const { outcome, effects } = await run({ issue: 'sorted', title: 'Dripping tap', evidence: 3 }, tried);
    expect(outcome.refused).toBeUndefined();
    expect(effects).toEqual([
      { kind: 'home_issue', issue: 'sorted', title: 'Dripping tap', propertyId: 'p1' },
    ]);
  });

  it('refuses a sorted issue when no fix was suggested, or the evidence is not the tenant’s word', async () => {
    const unprompted = thread(['customer', 'The tap drips.'], ['customer', 'It is fine now.']);
    const none = await run({ issue: 'sorted', title: 'Dripping tap', evidence: 2 }, unprompted);
    expect(none.outcome.refused).toMatch(/nothing has been suggested/);
    expect(none.effects).toEqual([]);
    const ours = await run({ issue: 'sorted', title: 'Dripping tap', evidence: 2 }, tried);
    expect(ours.outcome.refused).toMatch(/message the tenant wrote/);
    expect(ours.effects).toEqual([]);
  });

  it('keeps a wish and gives the line that it is on the landlord’s list, with no day promised', async () => {
    const { outcome, effects } = await run(
      { issue: 'wish', title: 'Re-grout the bathroom', evidence: 1 },
      thread(['customer', 'No rush, but the bathroom grout needs redoing.']),
    );
    expect(outcome.refused).toBeUndefined();
    expect(outcome.result).toMatchObject({
      kept: 'wish',
      say: "I've put that on your landlord's list.",
    });
    expect(effects).toHaveLength(1);
  });

  it('keeps a returned fix only for a sorted issue they name, on a chat that already has its repair', async () => {
    const sorted = [
      { issueId: 'i-tap', title: 'Dripping tap' },
      { issueId: 'i-door', title: 'Door sticks' },
    ];
    const said = thread(['customer', 'The door you helped me with sticks again.']);
    const args = { issue: 'returned', title: 'Door sticks', evidence: 1 };
    const returned = (extra: Record<string, unknown>, jobId: string | null = 'job-1') => {
      const context = toolContext(leadCase({ thread: said, jobId, homes: [{ ...home('p1'), sorted }] }));
      return runLeadTool('record_home_issue', { ...unsaid, ...args, ...extra }, tools, context).then(
        (outcome) => ({
          outcome,
          effects: context.effects,
        }),
      );
    };
    const named = await returned({ sorted_number: 2 });
    expect(named.outcome.refused).toBeUndefined();
    expect(named.effects).toEqual([
      { kind: 'home_issue', issue: 'returned', title: 'Door sticks', propertyId: 'p1', issueId: 'i-door' },
    ]);
    // Not named, or not in their list: nothing is reopened and the tenant is told nothing of it.
    for (const bad of [{}, { sorted_number: 3 }]) {
      const refused = await returned(bad);
      expect(refused.outcome.refused).toMatch(/which of the sorted issues/);
      expect(refused.effects).toEqual([]);
    }
    expect((await returned({ sorted_number: 2 }, null)).outcome.refused).toMatch(/no repair is open/);
  });

  it('closes a chat’s repair for a sorted issue only when the tenant raised nothing else', async () => {
    const alone = await run({ issue: 'sorted', title: 'Dripping tap', evidence: 3, alone: true }, tried);
    expect(alone.effects).toEqual([
      { kind: 'home_issue', issue: 'sorted', title: 'Dripping tap', propertyId: 'p1', alone: true },
    ]);
    const shared = await run({ issue: 'sorted', title: 'Dripping tap', evidence: 3 }, tried);
    expect(shared.effects[0]).not.toHaveProperty('alone');
  });

  it('asks which home when a tenant rents more than one, and refuses a person with no let home', async () => {
    const said = thread(['customer', 'No rush, but the grout needs redoing.']);
    const args = { issue: 'wish', title: 'Re-grout', evidence: 1 };
    expect((await run(args, said, [home('p1'), home('p2')])).outcome.refused).toMatch(/property_id/);
    const named = await run({ ...args, property_id: 'p2' }, said, [home('p1'), home('p2')]);
    expect(named.effects).toEqual([
      { kind: 'home_issue', issue: 'wish', title: 'Re-grout', propertyId: 'p2' },
    ]);
    expect((await run(args, said, [])).outcome.refused).toMatch(/only a tenant of a let home/);
  });

  it('shows the model each home’s id beside its address only when they rent more than one', () => {
    const rendered = (homes: ReturnType<typeof home>[]) =>
      renderCase(leadCase({ homes }), 'inbound', configFor('chat_scoping'));
    expect(rendered([home('p1'), home('p2')])).toMatch(
      /p1 Test Road \(property_id p1\)[\s\S]*p2 Test Road \(property_id p2\)/,
    );
    expect(rendered([home('p1')])).not.toContain('property_id p1');
  });
});

// HAO-667 piece 2: "a lead tool taking the name and whether it is the customer's own"; the customer's
// own name goes through the customer-name path, any other name through the quote's name writer, and
// code refuses an unproven identity, a tenant's repair, an issued invoice and a word that is not a name.
describe('set_quote_name: the name on a quote the customer asked for', () => {
  const tools = configFor('quoted').tools;
  const said = thread([
    'customer',
    'Can you update the name in this quote to Ravi Asati to share it with the owner',
  ]);
  const args = { name: 'Ravi Asati', whose: 'someone_elses', organisation: false, evidence: 1 };
  const quoted = { ref: 'q1', status: 'sent' as const };
  const run = (
    over: Record<string, unknown> = {},
    c: Partial<LeadCase> = {},
    nameQuote: NonNullable<LeadPorts['nameQuote']> = async () => ({ ok: true, changed: true }),
  ) => {
    const calls: unknown[] = [];
    const context = toolContext(
      leadCase({ state: 'quoted', thread: said, quote: quoted, jobId: 'job-1', ...c }),
      {
        ports: {
          knowledge: () => [],
          nameQuote: async (input) => {
            calls.push(input);
            return nameQuote(input);
          },
        },
      },
    );
    return runLeadTool('set_quote_name', { ...args, ...over }, tools, context).then((outcome) => ({
      outcome,
      effects: context.effects,
      calls,
    }));
  };

  it('puts another name on the quote through its writer and says to point to the same link', async () => {
    const { outcome, calls, effects } = await run();
    expect(outcome.refused).toBeUndefined();
    expect(calls).toEqual([{ name: 'Ravi Asati', organisation: false }]);
    expect(effects).toEqual([]);
    expect(JSON.stringify(outcome.result)).toMatch(/same link/);
  });

  it('keeps the customer’s own name as their name, never on the quote', async () => {
    const own = thread(['customer', 'Sorry, my name is spelt Siobhan Keogh']);
    const { outcome, calls, effects } = await run({ name: 'Siobhan Keogh', whose: 'mine' }, { thread: own });
    expect(outcome.refused).toBeUndefined();
    expect(effects).toEqual([{ kind: 'customer_name', name: 'Siobhan Keogh' }]);
    expect(calls).toEqual([]);
  });

  it.each([
    ['tenant_repair', /landlord/],
    ['invoiced', /invoice has already been issued/],
    ['not_a_name', /not a name/],
  ])('gives the writer’s refusal %s to the model in words and changes nothing', async (reason, words) => {
    const { outcome, effects } = await run({}, {}, async () => ({ ok: false, reason }));
    expect(outcome.refused).toMatch(words);
    expect(effects).toEqual([]);
  });

  it('refuses a tenant’s repair before any write', async () => {
    const { outcome, calls } = await run({}, { tenantRepair: { priceSentToLandlord: true } });
    expect(outcome.refused).toMatch(/landlord/);
    expect(calls).toEqual([]);
  });

  it('refuses when the contact’s identity is not proven on this channel', async () => {
    const { outcome, calls } = await run({}, { identity: { proven: false } });
    expect(outcome.refused).toMatch(/identity is not proven/);
    expect(calls).toEqual([]);
  });

  it('refuses a name the cited message does not contain, a phone number, and a message of ours', async () => {
    expect((await run({ name: 'Someone Else' })).outcome.refused).toMatch(/must contain the name/);
    const number = thread(['customer', 'Put it under 07700 900123']);
    expect((await run({ name: '07700 900123' }, { thread: number })).outcome.refused).toMatch(
      /never a placeholder/,
    );
    const ours = thread(['agent', 'Ravi Asati?']);
    expect((await run({}, { thread: ours })).outcome.refused).toMatch(/never one of ours/);
  });

  it('refuses before there is a quote', async () => {
    const { outcome, calls } = await run({}, { quote: null });
    expect(outcome.refused).toMatch(/no quote yet/);
    expect(calls).toEqual([]);
  });

  it('is mounted once there is a quote and not while scoping', () => {
    expect(tools).toContain('set_quote_name');
    expect(configFor('booked').tools).toContain('set_quote_name');
    expect(configFor('chat_scoping').tools).not.toContain('set_quote_name');
  });
});

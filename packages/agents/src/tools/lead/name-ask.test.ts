/**
 * HAO-651 piece 2, the captain's choices: a missing name is asked once, beside the postcode in one
 * question; the after-call follow-up counts as our first reply; the name is saved as typed.
 */
import { describe, expect, it } from 'vitest';
import { LEAD_TOOLS } from '@handy-os/contracts';
import { nextStep, nextStepLine } from '../../turn/next-step';
import { renderCase } from '../../turn/prompt';
import { configFor, leadCase, thread, toolContext } from './test-case';
import { runLeadTool } from './index';
import { briefProviderSchema } from './brief-schema';
import { z } from 'zod';
import { nameAskDue, unansweredQuestions, weHaveReplied } from './tools';
import { RE_NAME_ASK, asksForName } from './questions';
import type { LeadCase } from './types';

const config = configFor('chat_scoping');

// A tap job scoped in full, no postcode yet: the step is the postcode.
const scopedBare = (over: Partial<LeadCase> = {}): LeadCase =>
  leadCase({
    thread: thread(
      ['customer', 'Please replace my kitchen mixer tap, plenty of room under the sink'],
      ['agent', 'Is it a mixer tap or two separate taps?'],
      ['customer', 'A mixer'],
    ),
    brief: {
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 },
        tap_type: { value: 'mixer', confidence: 0.95, evidence: 3 },
        under_sink_access: { value: true, confidence: 0.95, evidence: 1 },
        isolation_valve: { value: 'not known', confidence: 0.9, evidence: 3 },
      },
      questions: [],
    },
    whosePlaceSaid: true,
    settledQuestions: ['q2.1'],
    ...over,
  });
// A video came with the answer, so the one media ask is spent and the postcode is next.
const withVideo = (c: LeadCase): LeadCase => {
  c.thread[2]!.media = [{ id: 'm1', kind: 'video', description: 'A mixer tap and the cupboard under it' }];
  return c;
};

const scoped = (over: Partial<LeadCase> = {}): LeadCase => withVideo(scopedBare(over));

const send = (c: LeadCase, text: string) =>
  runLeadTool('send_message', { text, template: null }, LEAD_TOOLS, toolContext(c));

const BESIDE = "What's the postcode for the job, and what name should we put the quote under?";

describe('the name ask', () => {
  it('is due only while nobody has a name and nobody has asked', () => {
    expect(nameAskDue({ customerName: null, thread: [] })).toBe(true);
    expect(nameAskDue({ customerName: 'Karen Doyle', thread: [] })).toBe(false);
    expect(nameAskDue({ thread: [] })).toBe(false);
    for (const from of ['agent', 'ben'] as const)
      expect(
        nameAskDue({
          customerName: null,
          thread: thread([from, 'Thanks. What name should I put the quote under?']),
        }),
      ).toBe(false);
  });

  it.each([
    'Who am I speaking with?',
    'Who are we speaking with?',
    'What should we call you?',
    'What should I call you?',
    'Can I take your first name?',
    'May we take your name?',
    "What's your name?",
    'Who should we make the quote out to?',
    'Who should I make it out to?',
    'Who should we address the quote to?',
    'Who is the quote for?',
    'What name is it under?',
    'Who is this?',
  ])('recognises the name ask %s', (words) => {
    expect(RE_NAME_ASK.test(words)).toBe(true);
  });

  it('does not take other questions for a name ask', () => {
    for (const words of [
      'What name is on the tap?',
      "What's the postcode for the job?",
      'Which taps need replacing?',
      'Who is this for, yourself or a tenant?',
      'Who is the tap for, yourself or a tenant?',
      'Who is the job for, yourself or a tenant?',
      'Who should we send the video to?',
      'Who do we send the key to?',
    ])
      expect(RE_NAME_ASK.test(words)).toBe(false);
  });

  it('a reply with the postcode and no name answers the question, so the quote never waits', () => {
    const ask = "What's the postcode for the job, and what name should we put the quote under?";
    const answered = scoped({
      customerName: null,
      thread: thread(
        ['customer', 'Please replace my kitchen mixer tap'],
        ['agent', ask],
        ['customer', 'NG9 2AB'],
      ),
      brief: {
        category: 'tap_replacement',
        fields: { postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 } },
        questions: [],
      },
    });
    expect(unansweredQuestions(answered)).toEqual([]);
    const open = scoped({ customerName: null, thread: answered.thread });
    expect(unansweredQuestions(open).map((q) => q.text)).toEqual([ask]);
  });

  // Review F21: the end-of-question anchors read one sentence and one and-joined part at a time.
  it('reads a name ask first in a combined question, or followed by another sentence', () => {
    const first = "Who should we make the quote out to, and what's the postcode for the job?";
    const trailing = "What's the postcode for the job, and who is the quote for? Thanks!";
    expect(asksForName(first)).toBe(true);
    expect(asksForName(trailing)).toBe(true);
    expect(asksForName('Who is the job for, yourself or a tenant? Thanks!')).toBe(false);
    const answered = (ask: string) =>
      scoped({
        customerName: null,
        thread: thread(
          ['customer', 'Please replace my kitchen mixer tap'],
          ['agent', ask],
          ['customer', 'NG9 2AB'],
        ),
        brief: {
          category: 'tap_replacement',
          fields: { postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 } },
          questions: [],
        },
      });
    for (const ask of [first, trailing]) {
      expect(unansweredQuestions(answered(ask))).toEqual([]);
      expect(nameAskDue(answered(ask))).toBe(false);
    }
  });

  it('refuses a name-first combined question once the customer has a name', async () => {
    const run = await send(
      scoped({ customerName: 'Karen Doyle' }),
      "Who should we make the quote out to, and what's the postcode for the job?",
    );
    expect(run.refused).toMatch(/never ask for it again/);
  });

  it('joins the postcode step as one question, and only for an unnamed customer', () => {
    const unnamed = nextStep(scoped({ customerName: null }), 'inbound', config);
    expect(unnamed).toMatchObject({ kind: 'ask_postcode', name: true });
    expect(nextStepLine(unnamed!)).toMatch(/postcode of the job and the first name/);
    expect(nextStepLine(unnamed!)).toMatch(/never waits for the name/);
    const named = nextStep(scoped({ customerName: 'Karen Doyle' }), 'inbound', config);
    expect(named).toEqual({ kind: 'ask_postcode', invite: false });
    expect(nextStepLine(named!)).not.toMatch(/first name/);
  });

  it('accepts the postcode and name in one question', async () => {
    expect((await send(scoped({ customerName: null }), BESIDE)).refused).toBeUndefined();
  });

  it('refuses the name alone while the postcode is still to come', async () => {
    const run = await send(scoped({ customerName: null }), 'What name should I put the quote under?');
    expect(run.refused).toMatch(/beside the postcode/);
  });

  // The captain's answer on HAO-656's review (F9): with the postcode already known, the reply that
  // says the price is on its way asks for the name; the quote never waits for it.
  describe('with the postcode already in', () => {
    const withPostcode = (over: Partial<LeadCase> = {}): LeadCase => {
      const c = scoped({ customerName: null, ...over });
      c.brief.fields.postcode = { value: 'NG9 2AB', confidence: 0.95, evidence: 1 };
      return c;
    };

    it('makes the ready step carry the name, only for an unnamed customer', () => {
      expect(nextStep(withPostcode(), 'inbound', config)).toEqual({ kind: 'ready', name: true });
      expect(nextStepLine(nextStep(withPostcode(), 'inbound', config)!)).toMatch(
        /first name to put the quote under.*never waits/,
      );
      expect(nextStep(withPostcode({ customerName: 'Karen Doyle' }), 'inbound', config)).toEqual({
        kind: 'ready',
      });
    });

    it('lets the price-on-its-way reply ask the name on its own, once', async () => {
      const c = withPostcode();
      const ctx = toolContext(c);
      const run = await runLeadTool(
        'send_message',
        {
          text: "That's everything we need, we'll get your price over. What name should we put it under?",
          template: null,
        },
        LEAD_TOOLS,
        ctx,
      );
      expect(run.refused).toBeUndefined();
      const asked = withPostcode({
        thread: [...c.thread, { n: 99, from: 'agent', text: 'What name should we put it under?' } as never],
      });
      expect((await send(asked, 'What name should we put it under?')).refused).toMatch(
        /never ask for it again/,
      );
    });

    const ON_ITS_WAY =
      "That's everything we need, we'll get your price over. What name should we put it under?";

    it('is asked even when the question budget is spent', async () => {
      const c = withPostcode({ questionsAsked: 99 });
      expect(nextStep(c, 'inbound', config)).toMatchObject({ name: true });
      expect((await send(c, ON_ITS_WAY)).refused).toBeUndefined();
    });

    it('is never asked beside another question or the video ask', async () => {
      for (const text of [
        'Is there an isolation valve under the sink? And what name should we put the quote under?',
        'Send us a quick video of the tap when you can. What name should we put it under?',
      ])
        expect((await send(withPostcode(), text)).refused).toBeDefined();
    });

    it('carries the name on the ready step Ben marks scoped, and on a reopened brief', () => {
      expect(nextStep(withPostcode(), 'scoped', config)).toEqual({ kind: 'ready', name: true });
      expect(nextStep(scoped({ customerName: null }), 'scoped', config)).toEqual({ kind: 'ready' });
      const reopened = withPostcode();
      reopened.brief.reopened = { fields: [{ key: 'tap_type', label: 'Tap type' }] } as never;
      reopened.brief.fields.tap_type = { value: 'mixer', confidence: 0.95, evidence: 3 };
      expect(nextStep(reopened, 'inbound', config)).toEqual({ kind: 'ready', name: true });
    });

    it('lets the case move to ready with the reply asking the name staged, in either order', async () => {
      const ports = { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) };
      const send1 = (ctx: ReturnType<typeof toolContext>, text: string) =>
        runLeadTool('send_message', { text, template: null }, LEAD_TOOLS, ctx);
      const ready = (ctx: ReturnType<typeof toolContext>) =>
        runLeadTool('transition', { to_stage: 'ready' }, LEAD_TOOLS, ctx);
      const staged = toolContext(withPostcode(), { ports });
      expect((await send1(staged, 'What name should we put it under?')).refused).toBeUndefined();
      expect((await ready(staged)).refused).toBeUndefined();
      const moved = toolContext(withPostcode(), { ports });
      expect((await ready(moved)).refused).toBeUndefined();
      expect((await send1(moved, ON_ITS_WAY)).refused).toBeUndefined();
    });

    it('nudges once when the reply sent after the move to ready leaves the name out, and stages it either way', async () => {
      const ports = { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) };
      const NO_NAME = "That's everything we need, we'll get your price over.";
      const moved = async (c: LeadCase) => {
        const ctx = toolContext(c, { ports });
        await runLeadTool('transition', { to_stage: 'ready' }, LEAD_TOOLS, ctx);
        return ctx;
      };
      const ctx = await moved(withPostcode());
      const first = await runLeadTool('send_message', { text: NO_NAME, template: null }, LEAD_TOOLS, ctx);
      expect(first.refused).toMatch(/missing one short question for the first name.*goes as it is/);
      expect(ctx.state.reply?.text).toBe(NO_NAME);
      const second = await runLeadTool('send_message', { text: NO_NAME, template: null }, LEAD_TOOLS, ctx);
      expect(second.refused).toBeUndefined();
      expect(ctx.state.reply?.text).toBe(NO_NAME);
      const named = await moved(withPostcode({ customerName: 'Karen Doyle' }));
      expect(
        (await runLeadTool('send_message', { text: NO_NAME, template: null }, LEAD_TOOLS, named)).refused,
      ).toBeUndefined();
      const asking = await moved(withPostcode());
      expect(
        (await runLeadTool('send_message', { text: ON_ITS_WAY, template: null }, LEAD_TOOLS, asking)).refused,
      ).toBeUndefined();
    });

    it('never holds the quote when the name asked in that reply goes unanswered', () => {
      const c = withPostcode();
      c.thread = [
        ...c.thread,
        {
          n: 4,
          from: 'agent',
          text: 'We will get your price over. What name should we put it under?',
        } as never,
        { n: 5, from: 'customer', text: 'Thanks' } as never,
      ];
      expect(unansweredQuestions(c)).toEqual([]);
    });
  });

  it('refuses a second name ask and any ask once the name is known', async () => {
    const asked = scoped({
      customerName: null,
      thread: thread(
        ['customer', 'Please replace my kitchen mixer tap'],
        ['agent', "What's the postcode for the job, and what name should we put the quote under?"],
        ['customer', 'Just send it over'],
      ),
    });
    expect((await send(asked, BESIDE)).refused).toMatch(/never ask for it again/);
    expect((await send(scoped({ customerName: 'Karen Doyle' }), BESIDE)).refused).toMatch(
      /never ask for it again/,
    );
  });
});

describe('a chat that began with a call', () => {
  const ask = "If you can send a quick video talking us through it, that's best for pricing it.";
  const afterCall = (over: Partial<LeadCase>) =>
    leadCase({
      thread: thread(
        ['call', 'Customer: my door catches on the carpet'],
        ['ben', 'Hi Karen, thanks for the call just now about your door. Could you send a quick video?'],
        ['customer', 'Sent it above'],
      ),
      ...over,
    });

  it('counts the follow-up as our first reply, so no first-reply rule fires', async () => {
    expect(weHaveReplied(afterCall({ followedUp: true }))).toBe(true);
    expect(weHaveReplied(afterCall({}))).toBe(false);
    expect((await send(afterCall({ followedUp: true }), ask)).refused ?? '').not.toMatch(/first reply/);
    expect((await send(afterCall({}), ask)).refused).toMatch(/first reply/);
  });

  it('tells the lead the chat began with a call and was already greeted', async () => {
    const { renderCase } = await import('../../turn/prompt');
    const text = renderCase(afterCall({ callBegan: true, followedUp: true }), 'inbound', config);
    expect(text).toMatch(/began with a call/);
    expect(text).toMatch(/no greeting again/);
    expect(renderCase(afterCall({}), 'inbound', config)).not.toMatch(/began with a call/);
  });
});

describe('saving the name as typed', () => {
  const named = (value: string, evidence_message: number, from: 'customer' | 'agent' = 'customer') => {
    const c = leadCase({
      thread: thread(
        ['customer', 'Door catches'],
        [from === 'agent' ? 'agent' : 'customer', 'It is Karen Doyle'],
      ),
    });
    const ctx = toolContext(c);
    return {
      ctx,
      run: runLeadTool(
        'update_brief',
        { category: null, fields: [], customer_name: { value, confidence: 0.95, evidence_message } },
        LEAD_TOOLS,
        ctx,
      ),
    };
  };

  it('keeps the spelling the customer typed and shows it on the case', async () => {
    const { ctx, run } = named('Karen Doyle', 2);
    expect((await run).refused).toBeUndefined();
    expect(ctx.effects).toContainEqual({ kind: 'customer_name', name: 'Karen Doyle' });
    expect(ctx.leadCase.customerName).toBe('Karen Doyle');
  });

  it('refuses a name the cited message does not contain, so an echoed case name cannot overwrite a typed one', async () => {
    const { ctx, run } = named('Sarah Jones', 2);
    expect((await run).refused).toMatch(/must contain the name/);
    expect(ctx.effects.some((e) => e.kind === 'customer_name')).toBe(false);
  });

  it('records no change when the name is the one already on the case', async () => {
    const c = leadCase({
      thread: thread(['customer', 'Door catches'], ['customer', 'It is Karen Doyle']),
      customerName: 'Karen Doyle',
    });
    const ctx = toolContext(c);
    const result = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [],
        customer_name: { value: 'Karen Doyle', confidence: 0.95, evidence_message: 2 },
      },
      LEAD_TOOLS,
      ctx,
    );
    expect(result.refused).toBeUndefined();
    expect(ctx.effects.some((e) => e.kind === 'customer_name')).toBe(false);
  });

  it('refuses a placeholder, and a name cited to a message of ours', async () => {
    expect((await named('Unknown', 2).run).refused).toMatch(/customer_name/);
    expect((await named('Karen', 2, 'agent').run).refused).toMatch(/never one of ours/);
  });
});

// The model sends the name as the provider's strict schema allows: two plain values.
describe('the name through the provider schema', () => {
  it('carries the name as required plain values, so a strict model call can send it', () => {
    const json = z.toJSONSchema(briefProviderSchema(null)) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(json.required).toEqual(expect.arrayContaining(['customer_name', 'customer_name_message']));
  });

  it('reads a provider-shaped call back into the name, and an empty one as none', async () => {
    const call = (customer_name: string, customer_name_message: number) => {
      const c = leadCase({ thread: thread(['customer', 'Door catches'], ['customer', 'It is Karen Doyle']) });
      const ctx = toolContext(c);
      return runLeadTool(
        'update_brief',
        {
          category: null,
          fields: [],
          notes: '',
          settled_questions: [],
          customer_name,
          customer_name_message,
        },
        LEAD_TOOLS,
        ctx,
      ).then((run) => ({ run, ctx }));
    };
    const named = await call('Karen Doyle', 2);
    expect(named.run.refused).toBeUndefined();
    expect(named.ctx.effects).toContainEqual({ kind: 'customer_name', name: 'Karen Doyle' });
    const none = await call('', 0);
    expect(none.ctx.effects.some((e) => e.kind === 'customer_name')).toBe(false);
  });
});

describe('the customer naming the offer in their own words (HAO-723)', () => {
  const OFFER = { name: 'Christmas offer', contact: false };
  const mention = async (message: number, from: 'customer' | 'agent' = 'customer', on = true) => {
    const c = leadCase({
      ...(on ? { offer: OFFER } : {}),
      thread: thread(
        ['customer', 'Hi, I saw the Christmas offer, can you hang shelves?'],
        [from, 'Sure thing'],
      ),
    });
    const ctx = toolContext(c);
    const result = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [],
        notes: '',
        customer_name: '',
        customer_name_message: 0,
        offer_mention_message: message,
      },
      LEAD_TOOLS,
      ctx,
    );
    return { ctx, result };
  };

  it('records the mention when the plain field cites a customer message', async () => {
    const { ctx, result } = await mention(1);
    expect(result.refused).toBeUndefined();
    expect(ctx.effects).toContainEqual({ kind: 'offer_mention', turnN: 1 });
  });

  it('refuses a mention while no offer is on', async () => {
    const { ctx, result } = await mention(1, 'customer', false);
    expect(result.refused).toMatch(/no offer is on/);
    expect(ctx.effects.some((e) => e.kind === 'offer_mention')).toBe(false);
  });

  it('records nothing for 0, and refuses a message of ours', async () => {
    const none = await mention(0);
    expect(none.ctx.effects.some((e) => e.kind === 'offer_mention')).toBe(false);
    expect((await mention(2, 'agent')).result.refused).toMatch(/never one of ours/);
  });
});

describe('telling an offer contact about the offer, once (HAO-723)', () => {
  const OFFER = { name: 'Christmas offer', contact: true };
  const prompt = (c: ReturnType<typeof leadCase>) => renderCase(c, 'inbound', configFor('chat_scoping'));

  it('tells the desk an offer contact came from the offer, until we have said so', () => {
    const fresh = leadCase({ offer: OFFER, thread: thread(['customer', 'Can you hang shelves?']) });
    expect(prompt(fresh)).toMatch(/offer: they came from our Christmas offer/);
    const told = leadCase({
      offer: OFFER,
      thread: thread(
        ['customer', 'Can you hang shelves?'],
        ['agent', 'Yes, and our Christmas offer applies.'],
      ),
    });
    expect(prompt(told)).not.toMatch(/offer: they came from/);
  });

  it('adds nothing for a customer who did not come from the offer', () => {
    const plain = prompt(leadCase({ thread: thread(['customer', 'Hi']) }));
    const other = leadCase({ offer: { ...OFFER, contact: false }, thread: thread(['customer', 'Hi']) });
    expect(prompt(other)).toBe(plain);
  });

  it('adds nothing while no offer is on', () => {
    expect(prompt(leadCase({ thread: thread(['customer', 'Hi']) }))).not.toMatch(/offer: they came from/);
  });

  it('holds no figure, date or terms: the line names the offer and nothing else', () => {
    const line = prompt(leadCase({ offer: OFFER, thread: thread(['customer', 'Hi']) }))
      .split('\n')
      .find((l) => l.startsWith('offer: they came from'))!;
    expect(line).toBeDefined();
    expect(line).not.toMatch(/£|\d|pm\b|minutes|December|Sunday/);
  });
});

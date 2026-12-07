/**
 * The house rules in the lead agent (the settings design's PR4): the business's emoji style and call
 * rule reach the tools and the instructions, and an address outside the service area gets the
 * honest no (Q6a) with no call offer. The desk declines it itself (the owner's approved plan).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOUSE_RULES, LEAD_TOOLS, outOfAreaWords, type HouseRules } from '@handy-os/contracts';
import { renderCase } from '../../turn/prompt';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';

const ALL = LEAD_TOOLS;
const rules = (over: Partial<HouseRules>): HouseRules => ({ ...DEFAULT_HOUSE_RULES, ...over });

/** One job, described, after our first reply: under the selective rule no call is due. */
const oneJob = (houseRules?: HouseRules) =>
  leadCase({
    callFirst: true,
    ...(houseRules ? { houseRules } : {}),
    brief: {
      category: 'tap_replacement',
      fields: { job_type: { value: 'replace tap', confidence: 0.9, evidence: 1 } },
      questions: [],
    },
    thread: thread(
      ['customer', 'My kitchen tap drips all the time'],
      ['agent', 'Is it a mixer tap?'],
      ['customer', 'Yes, a mixer'],
    ),
  });

describe('the emoji house rule', () => {
  it('refuses any emoji when the business uses none, and allows ours by default', async () => {
    const text = 'Thanks, that helps 🙂';
    expect(
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(oneJob()))).refused,
    ).toBeUndefined();
    expect(
      (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(oneJob(rules({})))))
        .refused,
    ).toBeUndefined();
    expect(
      (
        await runLeadTool(
          'send_message',
          { text, template: null },
          ALL,
          toolContext(oneJob(rules({ emoji: 'none' }))),
        )
      ).refused,
    ).toMatch(/no emoji/);
  });
});

describe('the call offer house rule', () => {
  it('offers no call unprompted when the business offers one only on request, and still rings a customer who asks', async () => {
    const onRequest = rules({ callOffer: 'on_request' });
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(oneJob(onRequest)))).refused,
    ).toMatch(/only when the customer asks/);
    const asked = leadCase({
      houseRules: onRequest,
      thread: thread(['customer', 'My kitchen tap drips. NG9 2AB. Can you give me a ring?']),
    });
    expect(
      (await runLeadTool('offer_call', { when: 'now' }, ALL, toolContext(asked))).refused,
    ).toBeUndefined();
  });

  it('makes the call due on a single described job when every new job is offered one, and not under the selective rule', () => {
    const due = /due on this turn/;
    expect(
      renderCase(oneJob(rules({ callOffer: 'every_new_job' })), 'inbound', configFor('chat_scoping')),
    ).toMatch(due);
    const selective = renderCase(oneJob(), 'inbound', configFor('chat_scoping'));
    expect(selective).not.toMatch(due);
    expect(selective).toMatch(/likely over about £300/);
    expect(
      renderCase(oneJob(rules({ callThresholdPence: 50_000 })), 'inbound', configFor('chat_scoping')),
    ).toMatch(/likely over about £500/);
    expect(
      renderCase(oneJob(rules({ callOffer: 'on_request' })), 'inbound', configFor('chat_scoping')),
    ).toMatch(/only when they ask/);
  });

  it('holds the photo ask for the call when every new job is offered one', async () => {
    const ask = 'If you can send a photo of the tap, that helps us price it.';
    expect(
      (await runLeadTool('send_message', { text: ask, template: null }, ALL, toolContext(oneJob()))).refused,
    ).toBeUndefined();
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: ask, template: null },
          ALL,
          toolContext(oneJob(rules({ callOffer: 'every_new_job' }))),
        )
      ).refused,
    ).toMatch(/call first/);
  });
});

describe('an address outside the service area (Q6a)', () => {
  const LINE = outOfAreaWords('DE1', [{ name: 'Nottingham', districts: ['NG1', 'NG2'], places: [] }]);
  const outside = () =>
    toolContext(
      leadCase({
        callFirst: true,
        thread: thread(
          ['customer', 'Can you fix my fence? DE1 2AB'],
          ['agent', 'What happened to it?'],
          ['customer', 'A panel blew down'],
        ),
      }),
      {
        ports: {
          knowledge: () => [],
          serviceArea: async (postcode) => !postcode.startsWith('DE'),
          outOfAreaLine: async (postcode) => (postcode.startsWith('DE') ? LINE : null),
        },
      },
    );
  const recordPostcode = (ctx: ReturnType<typeof outside>) =>
    runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [{ key: 'postcode', value: 'DE1 2AB', confidence: 0.95, evidence_message: 1 }],
      },
      ALL,
      ctx,
    );

  it.each(['update_brief', 'transition'] as const)(
    'preserves closed-window templates and the close through %s',
    async (detection) => {
      for (const order of ['before', 'after', 'none'] as const) {
        const ctx = outside();
        ctx.leadCase.channel = 'form';
        ctx.leadCase.window = { open: false };
        ctx.leadCase.thread = thread(['customer', 'Can you fix my fence? DE1 2AB']);
        const stage = () =>
          runLeadTool(
            'send_message',
            {
              text: '',
              template: 'web_enquiry_ack_context',
            },
            ALL,
            ctx,
          );
        if (order === 'before') expect((await stage()).refused).toBeUndefined();
        const staged = ctx.state.reply;
        if (detection === 'update_brief') await recordPostcode(ctx);
        else {
          ctx.leadCase.brief.fields.postcode = { value: 'DE1 2AB', confidence: 0.95, evidence: 1 };
          expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
        }
        if (order === 'after') expect((await stage()).refused).toBeUndefined();
        if (order === 'none') {
          expect(ctx.state.reply).toBeNull();
          expect(ctx.effects.some((effect) => effect.kind === 'reply')).toBe(false);
        } else {
          expect(ctx.state.reply?.template).toBe('web_enquiry_ack_context');
          if (staged) expect(ctx.state.reply).toEqual(staged);
          expect(ctx.effects).toContainEqual({ kind: 'reply', ...ctx.state.reply });
        }
        expect(ctx.effects).toContainEqual({
          kind: 'transition',
          to: 'not_serviceable',
          autonomy: 'auto',
        });
        expect(ctx.effects.some((effect) => effect.kind === 'offer_call')).toBe(false);
      }
    },
  );

  it('closes at the launch level and hands the agent the honest line', async () => {
    const ctx = outside();
    const result = await recordPostcode(ctx);
    expect(result.refused).toBeUndefined();
    expect(JSON.stringify(result)).toContain(LINE);
    expect(ctx.effects).toContainEqual({ kind: 'transition', to: 'not_serviceable', autonomy: 'auto' });
  });

  it.each(['update_brief', 'transition'] as const)(
    'drops a staged call and rejects its invitation after %s finds the outside address',
    async (detection) => {
      const ctx = outside();
      const offered = await runLeadTool('offer_call', { when: 'now' }, ALL, ctx);
      expect(offered.refused).toBeUndefined();
      const invitation = 'Shall we give you a ring now?';
      expect(
        (await runLeadTool('send_message', { text: invitation, template: null }, ALL, ctx)).refused,
      ).toBeUndefined();
      if (detection === 'update_brief') await recordPostcode(ctx);
      else {
        ctx.leadCase.brief.fields.postcode = { value: 'DE1 2AB', confidence: 0.95, evidence: 1 };
        expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
      }
      expect(ctx.effects.some((effect) => effect.kind === 'offer_call')).toBe(false);
      expect(ctx.state.reply).toEqual({ text: LINE, template: null });
      expect(
        (await runLeadTool('send_message', { text: `${LINE}\n\n${invitation}`, template: null }, ALL, ctx))
          .refused,
      ).toMatch(/outside the area we cover/);
      expect(
        (await runLeadTool('send_message', { text: LINE, template: null }, ALL, ctx)).refused,
      ).toBeUndefined();
    },
  );

  it.each([
    `${LINE}\n\nCan you send a photo of the tap?`,
    `Is it a mixer tap? ${LINE}`,
    `${LINE} Can you send a video?`,
    `${LINE} Thanks for the details.`,
  ])('refuses extra content beside the out-of-area line: %s', async (text) => {
    const ctx = outside();
    await recordPostcode(ctx);
    const result = await runLeadTool('send_message', { text, template: null }, ALL, ctx);
    expect(result.refused).toMatch(/outside the area we cover/);
    expect(ctx.state.reply).toBeNull();
    expect(ctx.effects.some((effect) => effect.kind === 'reply')).toBe(false);
  });

  it('refuses a reply without the line, a promise to check, and a call offer', async () => {
    const ctx = outside();
    await recordPostcode(ctx);
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: "We'll check whether we can still get to you.", template: null },
          ALL,
          ctx,
        )
      ).refused,
    ).toMatch(/outside the area we cover/);
    expect((await runLeadTool('offer_call', { when: 'now' }, ALL, ctx)).refused).toMatch(
      /no call is offered/,
    );
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: `Thanks for the details. ${LINE}`, template: null },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
  });
});

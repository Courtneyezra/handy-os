/**
 * The approved plan for who priced a quote, 30 Nov 2026 (the founder: "say AI only when asked"): asked,
 * the reply carries the fixed sentence for who approved the price, with nothing for Ben; unasked, no
 * words about AI reach the lead from the quote.
 */
import { describe, expect, it } from 'vitest';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { LeadCase, LeadQuoteRef, QuoteSummary } from './types';

const SENTENCES = {
  system:
    "Your price was worked out by Handy AI, Handy's assistant, from the job itself: the kind of job and the time and materials it needs.",
  own_price: "That one is our handyman's own price for the job.",
  person: 'Handy AI worked it out from the job, and we checked and approved it.',
} as const;

const summary = (pricedBy: QuoteSummary['pricedBy']): QuoteSummary => ({
  ref: 'q1',
  status: 'sent',
  lines: [{ id: 'l1', label: 'Fit a new kitchen mixer tap', pence: 20500, status: 'unanswered' }],
  totalPence: 20500,
  depositPence: 6200,
  link: 'https://quotes.invalid/q1',
  page: {
    kind: 'instant',
    windowDays: 7,
    firstDay: '2026-12-02',
    dateOptions: [],
    checkFirst: false,
    payInFullPercent: 3,
    guaranteeMonths: 12,
  },
  pricedBy,
});

const context = (
  pricedBy: QuoteSummary['pricedBy'],
  lines: Parameters<typeof thread> = [['customer', 'Who worked out this price?']],
  quote: LeadQuoteRef = { ref: 'q1', status: 'sent' },
  over: Partial<LeadCase> = {},
) => {
  const dispatched: string[] = [];
  const ctx = toolContext(leadCase({ state: 'quoted', quote, thread: thread(...lines), ...over }), {
    ports: {
      knowledge: () => [],
      readQuote: async () => summary(pricedBy),
      escalate: async ({ note }) => {
        dispatched.push(note);
        return { ok: true };
      },
    },
  });
  return { ctx, dispatched };
};
type Context = ReturnType<typeof context>['ctx'];
const tools = configFor('quoted').tools;
const read = async (ctx: Context) =>
  (await runLeadTool('read_quote', { quote_ref: null }, tools, ctx)).result as {
    pricedBySentence?: string | null;
    pageSentences: { dates: string };
    note: string;
  };
const send = (ctx: Context, text: string) =>
  runLeadTool('send_message', { text, template: null }, tools, ctx);

describe('a customer who asks who priced their quote', () => {
  it.each(['system', 'own_price', 'person'] as const)(
    'is answered with the sentence for a %s price, which the reply guards let through',
    async (pricedBy) => {
      const { ctx } = context(pricedBy);
      expect((await read(ctx)).pricedBySentence).toBe(SENTENCES[pricedBy]);
      expect((await send(ctx, SENTENCES[pricedBy])).refused).toBeUndefined();
      expect(ctx.state.reply?.text).toBe(SENTENCES[pricedBy]);
    },
  );

  it('gets no reply until the quote is read and the sentence is in it word for word', async () => {
    const { ctx } = context('system');
    expect((await send(ctx, 'Thanks for asking.')).refused).toMatch(/read_quote first/);
    await read(ctx);
    expect((await send(ctx, 'Thanks for asking.')).refused).toMatch(/word for word/);
    expect(ctx.state.reply).toBeNull();
    expect((await send(ctx, `Thanks for asking.\n\n${SENTENCES.system}`)).refused).toBeUndefined();
  });

  it('is still answered when another message follows the question before our reply', async () => {
    const { ctx } = context('person', [
      ['agent', 'Your quote is on your link.'],
      ['customer', 'Was my quote done by AI?'],
      ['customer', 'thanks'],
    ]);
    expect((await read(ctx)).pricedBySentence).toBe(SENTENCES.person);
    expect((await send(ctx, 'No problem.')).refused).toMatch(/word for word/);
  });

  it.each([[['Did a person price this or a computer?']], [['Was my quote done by AI?', 'thanks']]])(
    'is never handed to Ben: %j',
    async (said) => {
      const { ctx, dispatched } = context(
        'system',
        said.map((text) => ['customer', text] as ['customer', string]),
      );
      const escalated = await runLeadTool(
        'escalate',
        { target: 'ben', reason: 'other', note: 'asks who priced the job' },
        tools,
        ctx,
      );
      expect(escalated.refused).toMatch(/pricedBySentence word for word/);
      const flagged = await runLeadTool(
        'flag_human',
        { reason: 'question_for_ben', note: 'asks who priced the job' },
        tools,
        ctx,
      );
      expect(flagged.refused).toMatch(/pricedBySentence word for word/);
      expect(dispatched).toEqual([]);
    },
  );

  it('is handed to Ben to check who they are where the channel has not proven it', async () => {
    const unproven: Partial<LeadCase> = { channel: 'email', identity: { proven: false } };
    const handOver = (ctx: Context) =>
      runLeadTool(
        'escalate',
        { target: 'ben', reason: 'identity', note: 'asks about their quote' },
        tools,
        ctx,
      );
    const priced = context('system', undefined, undefined, unproven);
    expect((await handOver(priced.ctx)).refused).toBeUndefined();
    expect(priced.dispatched).toEqual(['asks about their quote']);
    expect((await send(priced.ctx, 'Thanks, we have passed that on.')).refused).toBeUndefined();
    const bot = context('system', [['customer', 'Are you a bot?']], undefined, unproven);
    expect((await handOver(bot.ctx)).refused).toMatch(/talking to AI is ours to answer/);
    expect(bot.dispatched).toEqual([]);
  });

  it('is told no sentence where none is true, and may be answered honestly with Ben told', async () => {
    const { ctx } = context(null);
    const result = await read(ctx);
    expect(result.pricedBySentence).toBeNull();
    expect(result.note).toMatch(/never say that AI, a computer or a person priced it/);
    expect((await send(ctx, "We don't have that detail to hand.")).refused).toBeUndefined();
    const flagged = await runLeadTool(
      'flag_human',
      { reason: 'fact_not_approved', note: 'asks who priced the job' },
      tools,
      ctx,
    );
    expect(flagged.refused).toBeUndefined();
  });

  it('does not hold a reply while the quote is hidden for a change', async () => {
    const { ctx } = context('system', undefined, { ref: 'q1', status: 'sent', link: 'repricing' });
    expect((await send(ctx, 'We are re-pricing it for your change.')).refused).toBeUndefined();
  });
});

describe('a customer who has not asked', () => {
  it("is read no sentence and no word of AI: the page is Handy's fixed price", async () => {
    const { ctx } = context('system', [['customer', 'How much is the deposit?']]);
    const result = await read(ctx);
    expect(result).not.toHaveProperty('pricedBySentence');
    expect(result).not.toHaveProperty('pricedBy');
    expect(result.note).toContain("Their page is Handy's fixed price");
    expect(JSON.stringify(result)).not.toMatch(/\bAI\b/);
    expect((await send(ctx, result.pageSentences.dates)).refused).toBeUndefined();
  });
});

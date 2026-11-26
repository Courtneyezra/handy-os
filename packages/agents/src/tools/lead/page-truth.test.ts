/**
 * The founder's review of production conversations, 26 Nov 2026: read_quote says what the customer's own
 * page shows, the reply may say it in the page's sentences, and what is the desk's own to answer is
 * never handed to Ben.
 */
import { describe, expect, it } from 'vitest';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { QuotePageFacts, QuoteSummary } from './types';
import { renderCase } from '../../turn/prompt';

const summary = (page: QuotePageFacts, cover = false): QuoteSummary => ({
  ref: 'q1',
  status: 'sent',
  lines: [{ id: 'l1', label: 'Fit a new kitchen mixer tap', pence: 20500, status: 'unanswered' }],
  totalPence: 20500,
  depositPence: 6200,
  link: 'https://quotes.invalid/q1',
  ...(cover
    ? { fixedPriceCover: { coverPence: 3100, totalWithCoverPence: 23600, depositWithCoverPence: 7100 } }
    : {}),
  page,
});

const INSTANT: QuotePageFacts = {
  kind: 'instant',
  windowDays: 7,
  dateOptions: [],
  checkFirst: true,
  payInFullPercent: 3,
  guaranteeMonths: 12,
};

const quoted = (lines: Parameters<typeof thread> = [['customer', 'ok']]) =>
  leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' }, thread: thread(...lines) });

const context = (page: QuotePageFacts, cover = false, lines?: Parameters<typeof thread>) => {
  const dispatched: string[] = [];
  const ctx = toolContext(quoted(lines), {
    ports: {
      knowledge: () => [],
      readQuote: async () => summary(page, cover),
      escalate: async ({ note }) => {
        dispatched.push(note);
        return { ok: true };
      },
    },
  });
  return { ctx, dispatched };
};
const tools = configFor('quoted').tools;
const ALL = [...tools, 'escalate', 'flag_human'] as typeof tools;
const read = (ctx: ReturnType<typeof context>['ctx']) =>
  runLeadTool('read_quote', { quote_ref: null }, tools, ctx);
const send = (ctx: ReturnType<typeof context>['ctx'], text: string) =>
  runLeadTool('send_message', { text, template: null }, tools, ctx);

describe("read_quote and the customer's own page", () => {
  it('returns the page and its sentences, and says an instant page has no Flex or Relax', async () => {
    const { ctx } = context(INSTANT, true);
    const result = (await read(ctx)).result as {
      page: QuotePageFacts;
      pageSentences: Record<string, string>;
      note: string;
    };
    expect(result.page.kind).toBe('instant');
    expect(result.pageSentences.dates).toMatch(/done within 7 days/);
    expect(result.pageSentences.payInFull).toBe('Paying in full on your link takes 3% off.');
    expect(result.pageSentences.cover).toMatch(/check your photos/);
    expect(result.note).toMatch(/no Flex or Relax/);
  });

  it("lets the page's guarantee, saving and cover sentences through verbatim", async () => {
    const { ctx } = context(INSTANT, true);
    const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
    const text = `${said.pageSentences.guarantee}\n\n${said.pageSentences.payInFull}`;
    expect((await send(ctx, text)).refused).toBeUndefined();
    const { ctx: again } = context(INSTANT, true);
    const read2 = (await read(again)).result as {
      twoPricesSentence: string;
      pageSentences: Record<string, string>;
    };
    expect(
      (await send(again, `${read2.twoPricesSentence}\n\n${read2.pageSentences.cover}`)).refused,
    ).toBeUndefined();
  });

  it('still refuses a sent quote said to be on its way beside the page sentences', async () => {
    const { ctx } = context(INSTANT, true);
    const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
    expect((await send(ctx, `${said.pageSentences.cover}\n\nYour quote is on its way.`)).refused).toMatch(
      /already been sent/,
    );
  });

  it('still refuses a guarantee or a saving in the desk’s own words', async () => {
    const { ctx } = context(INSTANT, true);
    await read(ctx);
    expect((await send(ctx, 'We guarantee our work for two years.')).refused).toBeDefined();
  });
});

describe('what the desk answers itself', () => {
  it('refuses to hand shock at a price to Ben', async () => {
    const { ctx, dispatched } = context(INSTANT, false, [['customer', '£219???? Are you mad?']]);
    const result = await runLeadTool(
      'escalate',
      { target: 'ben', reason: 'complaint', note: 'customer unhappy with the price' },
      ALL,
      ctx,
    );
    expect(result.refused).toMatch(/ours to answer/);
    expect(dispatched).toEqual([]);
  });

  it('refuses to hand a question about AI to Ben', async () => {
    const { ctx, dispatched } = context(INSTANT, false, [
      ['customer', "Didn't realise I was talking with an AI generated response provider"],
    ]);
    const result = await runLeadTool(
      'escalate',
      { target: 'ben', reason: 'identity', note: 'customer surprised to be talking to AI' },
      ALL,
      ctx,
    );
    expect(result.refused).toMatch(/Handy AI/);
    expect(dispatched).toEqual([]);
  });

  it('still hands a real complaint to Ben', async () => {
    const { ctx, dispatched } = context(INSTANT, false, [['customer', 'Your man damaged my wall']]);
    const result = await runLeadTool(
      'escalate',
      { target: 'ben', reason: 'complaint', note: 'wall damaged on the visit' },
      ALL,
      ctx,
    );
    expect(result.refused).toBeUndefined();
    expect(dispatched).toEqual(['wall damaged on the visit']);
  });
});

describe("the customer's first name", () => {
  it('is refused in two replies in a row, and named on the case', async () => {
    const lines: Parameters<typeof thread> = [
      ['customer', 'Hi, can you fit a tap?'],
      ['agent', 'Thanks Sarah, we can do that.'],
      ['customer', 'Great'],
    ];
    const { ctx } = context(INSTANT, false, lines);
    expect((await send(ctx, 'Lovely, Sarah. Is it a mixer?')).refused).toMatch(/never two replies in a row/);
    expect((await send(ctx, 'Lovely. Is it a mixer?')).refused).toBeUndefined();
    expect(renderCase(ctx.leadCase, 'inbound', configFor('quoted'))).toMatch(
      /your last reply called them Sarah, so leave their name out/,
    );
  });
});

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
import { KNOWLEDGE_BASE_SEED } from '@handy-os/contracts';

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
  firstDay: '2026-10-08',
  dateOptions: [],
  checkFirst: true,
  payInFullPercent: 3,
  guaranteeMonths: 12,
};

const quoted = (lines: Parameters<typeof thread> = [['customer', 'ok']]) =>
  leadCase({ state: 'quoted', quote: { ref: 'q1', status: 'sent' }, thread: thread(...lines) });

/** The fixed_price_cover entry as Ben approved it: the only words for what the line is for (ruling 140). */
const COVER_ENTRY = {
  versionId: 'fixed-price-cover-v1',
  ...KNOWLEDGE_BASE_SEED.entries.find((entry) => entry.key === 'fixed_price_cover')!,
};

const context = (
  page: QuotePageFacts,
  cover = false,
  lines?: Parameters<typeof thread>,
  knowledge: (typeof COVER_ENTRY)[] = [],
) => {
  const dispatched: string[] = [];
  const ctx = toolContext(quoted(lines), {
    ports: {
      knowledge: () => knowledge,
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
    expect(result.pageSentences.dates).toMatch(/the earliest start is Thu 8 Oct/);
    expect(result.pageSentences.payInFull).toBe('Paying in full on your link takes 3% off.');
    // Ruling 140: what the Fixed-price guarantee line is for is never the page's to say.
    expect(result.pageSentences.cover).toBeUndefined();
    expect(Object.values(result.pageSentences).join(' ')).not.toMatch(/Fixed-price guarantee line/);
    expect(result.note).toMatch(/no Flex or Relax/);
    // Scenario 204's live run on main, 6 Dec 2026: "Great, so am I booked in then?" got the earliest
    // start again, which the quote message had named, as a bubble of its own beside the link.
    expect(result.note).toMatch(
      /Send pageSentences\.dates only when they ask when it can be done, inside the bubble that answers them; asked whether they are booked, say how booking works without it\./,
    );
  });

  it("lets the page's guarantee and saving sentences through verbatim", async () => {
    const { ctx } = context(INSTANT, true);
    const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
    const text = `${said.pageSentences.guarantee}\n\n${said.pageSentences.payInFull}`;
    expect((await send(ctx, text)).refused).toBeUndefined();
  });

  // A live run of scenario 204, 6 Dec 2026: the quote message named the earliest start, and "See you
  // Thursday?" got it again from the page's dates sentence. Asked when, it is the answer.
  const QUOTE_MESSAGE = [
    'Hi Imogen 👋',
    "It's a *fixed price*, no visit needed, and you can book it now with an earliest start of Thu 8 Oct.",
    '👉 See your quote: https://quotes.invalid/q1',
    'Handy Services',
  ].join('\n\n');
  it.each([
    [
      'given already and not asked when',
      QUOTE_MESSAGE,
      "Lovely, that's me sorted then. See you Thursday?",
      true,
    ],
    ['given already and asked when', QUOTE_MESSAGE, 'When could you start?', false],
    [
      'not given before',
      'We can get that priced up for you.',
      "Lovely, that's me sorted then. See you Thursday?",
      false,
    ],
  ] as const)('says the earliest start again only when asked when: %s', async (_, ours, asked, refused) => {
    const { ctx } = context(INSTANT, false, [
      ['customer', 'Can I get a quote for a new kitchen tap?'],
      ['agent', ours],
      ['customer', asked],
    ]);
    const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
    const result = await send(ctx, said.pageSentences.dates!);
    if (refused)
      expect(result.refused).toBe(
        '"Thu 8 Oct" is the earliest start we gave them already and they did not ask when: leave it out, and say they pick their day on their quote link',
      );
    else expect(result.refused).toBeUndefined();
  });

  it('says what the Fixed-price guarantee line is for only in the approved entry’s words (ruling 140)', async () => {
    const entry = COVER_ENTRY.words.split('. ').slice(0, 2).join('. ') + '.';
    const { ctx: approved } = context(INSTANT, true, undefined, [COVER_ENTRY]);
    const read2 = (await read(approved)).result as {
      twoPricesSentence: string;
      coverSentence: string;
      note: string;
    };
    // The entry's first sentence, cited, is what read_quote hands over to say what the line is for
    // (the live golden 261 of 26 Nov 2026 squeezed the entry under the bubble limits into its own words).
    expect(read2.coverSentence).toBe(`${COVER_ENTRY.words.split('. ')[0]}. [kb:fixed_price_cover]`);
    expect(read2.note).toMatch(/twoPricesSentence, then coverSentence, each word for word/);
    expect(
      (await send(approved, `${read2.twoPricesSentence}\n\n${entry} [kb:fixed_price_cover]`)).refused,
    ).toBeUndefined();
    expect(approved.state.reply?.text).not.toMatch(/\[kb:/);
    // With no approved entry the lead is told to say honestly it has no detail and flag it, and a
    // promise of what the line gives is refused.
    const { ctx: none } = context(INSTANT, true);
    const read3 = (await read(none)).result as { twoPricesSentence: string; note: string };
    expect(read3.note).toMatch(/fact_not_approved/);
    expect(
      (
        await send(
          none,
          `${read3.twoPricesSentence}\n\nThe Fixed-price guarantee line means we guarantee your price won't change.`,
        )
      ).refused,
    ).toMatch(/ruling 140/);
  });

  // The instant page names its first day, or says it has no dates online (30 Nov 2026):
  // the desk's sentence for it, a named day included, goes through as the page's own words.
  it("lets the instant page's dates sentence through verbatim, whatever the page says of its days", async () => {
    for (const page of [INSTANT, { ...INSTANT, firstDay: '2026-10-14' }, { ...INSTANT, firstDay: null }]) {
      const { ctx } = context(page);
      const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
      expect((await send(ctx, said.pageSentences.dates!)).refused).toBeUndefined();
    }
  });

  // Ruling 284: Priority is offered only with confirmed room, which is the page offering it now.
  it('lets Priority be sent word for word while the page offers it, and never otherwise', async () => {
    type Read = { pageSentences: Record<string, string>; note: string };
    const { ctx } = context({ ...INSTANT, dateOptions: ['priority'] });
    const offered = (await read(ctx)).result as Read;
    expect(offered.note).toMatch(/only when they asked for sooner or said it is urgent/);
    expect(offered.note).toMatch(/send pageSentences\.priority word for word/);
    const sentence = offered.pageSentences.priority!;
    expect((await send(ctx, sentence)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(sentence);

    const { ctx: without } = context(INSTANT);
    const plain = (await read(without)).result as Read;
    expect(plain.pageSentences.priority).toBeUndefined();
    expect(plain.note).not.toMatch(/Priority/);
  });

  // The accepted flexible plan: the desk names Let us pick only where the page offers it.
  it('lets Let us pick be sent word for word while the page offers it, and never otherwise', async () => {
    type Read = { pageSentences: Record<string, string>; note: string };
    const { ctx } = context({ ...INSTANT, dateOptions: ['relax'] });
    const offered = (await read(ctx)).result as Read;
    expect(offered.note).toMatch(/only when they ask for something cheaper or say any day suits/);
    expect(offered.note).toMatch(/send pageSentences\.flexible word for word/);
    const sentence = offered.pageSentences.flexible!;
    expect(sentence).toMatch(/the day itself at least 48 hours before/);
    expect((await send(ctx, sentence)).refused).toBeUndefined();
    expect(ctx.state.reply?.text).toBe(sentence);

    const { ctx: without } = context(INSTANT);
    const plain = (await read(without)).result as Read;
    expect(plain.pageSentences.flexible).toBeUndefined();
    expect(plain.note).not.toMatch(/Let us pick/);
  });

  it('tells the lead to hand a booking on an instant page with no dates online to Ben', async () => {
    const { ctx } = context({ ...INSTANT, firstDay: null });
    const result = (await read(ctx)).result as { note: string };
    expect(result.note).toMatch(/name no day, date or time frame/);
    expect(result.note).toMatch(/flag_human with customer_request so Ben finds them a day/);
  });

  it('still refuses a sent quote said to be on its way beside the page sentences', async () => {
    const { ctx } = context(INSTANT, true);
    const said = (await read(ctx)).result as { pageSentences: Record<string, string> };
    expect((await send(ctx, `${said.pageSentences.guarantee}\n\nYour quote is on its way.`)).refused).toMatch(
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

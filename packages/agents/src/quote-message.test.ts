import { describe, expect, it } from 'vitest';
import { QUOTE_CALL_LINE } from '@handy-os/contracts';
import { quoteFallbackWords, type QuoteMessageFacts } from '@handy-os/quoting';
import { composeQuoteMessage, quoteMessageProblems, QUOTE_MESSAGE_SYSTEM } from './quote-message';
import { FakeModelClient } from './models/clients';

const link = 'https://quotes.example.invalid/q/a7f3k2m9';
/** The page's first day is Thursday 8 October 2026. */
const facts: QuoteMessageFacts = {
  firstName: 'Mira',
  job: 'kitchen tap',
  instant: true,
  start: { day: '2026-10-08' },
  link,
  callLine: null,
  updated: false,
};

const good = [
  'Hi Mira 👋',
  'Your quote for the *kitchen tap* is ready.',
  "It's a *fixed price* you can book now, earliest start Thu 8 Oct. No visit needed.",
  `👉 See your quote: ${link}`,
  'Handy Services',
].join('\n\n');

describe('the quote message framework (the founder, 26 Nov 2026)', () => {
  it('lets a message to the framework go', () => {
    expect(quoteMessageProblems(good, facts)).toEqual([]);
  });

  it('refuses a price, a handyman timing, the quote coming, a stray emoji and a missing sign-off', () => {
    expect(quoteMessageProblems(good.replace('is ready.', 'is ready, £120.00.'), facts).join()).toMatch(
      /price/,
    );
    expect(
      quoteMessageProblems(good.replace('No visit needed.', 'We can come this afternoon.'), facts).join(),
    ).toMatch(/no time/);
    expect(quoteMessageProblems(good.replace('is ready.', 'is on its way.'), facts).join()).toMatch(
      /never say it is coming/,
    );
    expect(quoteMessageProblems(good.replace('👋', '🙂'), facts).join()).toMatch(/only these emojis/);
    expect(quoteMessageProblems(good.replace('\n\nHandy Services', ''), facts).join()).toMatch(/sign off/);
  });

  it('needs the link exactly as given, and the greeting by first name', () => {
    expect(quoteMessageProblems(good.replace(link, `${link}x`), facts).join()).toMatch(/link/);
    expect(quoteMessageProblems(good.replace('Hi Mira', 'Hi there'), facts).join()).toMatch(/Mira/);
  });

  it('says the instant price only for an instant version, and the call line only where the house rule says so', () => {
    expect(
      quoteMessageProblems(good.replace('*fixed price*', '*instant price*'), {
        ...facts,
        instant: false,
      }).join(),
    ).toMatch(/no instant price/);
    expect(quoteMessageProblems(good, { ...facts, callLine: QUOTE_CALL_LINE }).join()).toMatch(/call line/);
    const withCall = good.replace('\n\nHandy Services', `\n\n${QUOTE_CALL_LINE}\n\nHandy Services`);
    expect(quoteMessageProblems(withCall, { ...facts, callLine: QUOTE_CALL_LINE })).toEqual([]);
    expect(quoteMessageProblems(withCall, facts).join()).toMatch(/call/);
  });

  // The message says what the quote page does, where she picks her day: its earliest start, or no
  // dates online (30 Nov 2026). No quote-ready message says the job is done within 7 days.
  it('refuses a promise of done within 7 days, even with a first day tomorrow', () => {
    const within = good.replace('earliest start Thu 8 Oct', 'done within 7 days');
    expect(quoteMessageProblems(within, facts)).toEqual([
      'no figures or numbers: the prices are on the quote',
      'say its earliest start, the day exactly as "Thu 8 Oct"',
      'its quote page promises no week: its earliest start is Thu 8 Oct',
    ]);
    expect(quoteMessageProblems(good.replace('No visit needed.', 'Done within a week.'), facts)).toContain(
      'its quote page promises no week: its earliest start is Thu 8 Oct',
    );
  });

  it("needs the page's earliest start, the day exactly as the page writes it", () => {
    for (const text of [
      good.replace(', earliest start Thu 8 Oct', ''),
      good.replace('Thu 8 Oct', 'Thursday 8 October'),
    ])
      expect(quoteMessageProblems(text, facts)).toContain(
        'say its earliest start, the day exactly as "Thu 8 Oct"',
      );
  });

  it('says there are no dates online, never that it can be booked now, where the page has none', () => {
    const none = { ...facts, start: null };
    expect(quoteMessageProblems(good, none).join()).toMatch(/no dates online/);
    const noDates = good.replace(
      "It's a *fixed price* you can book now, earliest start Thu 8 Oct. No visit needed.",
      "It's a *fixed price*, no visit needed. There are no dates online yet, so message us and we'll find you one.",
    );
    expect(quoteMessageProblems(noDates, none)).toEqual([]);
    expect(
      quoteMessageProblems(
        noDates.replace('no visit needed.', 'no visit needed, and you can book it now.'),
        none,
      ),
    ).toEqual(['there are no dates online: never say it can be booked now']);
  });

  it('tells an updated version as an update, and a first one never as one', () => {
    expect(quoteMessageProblems(good, { ...facts, updated: true }).join()).toMatch(/updated/);
    const updated = good.replace('is ready', 'has been updated');
    expect(quoteMessageProblems(updated, { ...facts, updated: true })).toEqual([]);
    expect(quoteMessageProblems(updated, facts).join()).toMatch(/not an update/);
  });
});

describe('composeQuoteMessage', () => {
  it("sends the model's words when they meet the framework", async () => {
    const client = new FakeModelClient({ composer: () => ({ message: good }) });
    const out = await composeQuoteMessage(client, facts);
    expect(out).toMatchObject({ text: good, composed: true, attempts: 1 });
  });

  it('writes it again with the reasons, then sends the short fixed message once the tries are spent', async () => {
    const users: string[] = [];
    const client = new FakeModelClient({
      composer: (call) => {
        expect(call.system).toBe(QUOTE_MESSAGE_SYSTEM);
        users.push(call.user);
        return { message: good.replace('is ready.', 'is on its way, £95.') };
      },
    });
    const out = await composeQuoteMessage(client, facts);
    expect(out.composed).toBe(false);
    expect(out.attempts).toBe(3);
    expect(out.text).toBe(quoteFallbackWords(facts));
    expect(out.text).toBe(['Hi Mira 👋', `👉 See your quote: ${link}`, 'Handy Services'].join('\n\n'));
    expect(JSON.parse(users[1]!).problems.join()).toMatch(/price/);
  });

  it("hands the model when the page says the job can be done, in the page's words", async () => {
    const handed = async (f: QuoteMessageFacts) => {
      let when: unknown;
      const client = new FakeModelClient({
        composer: (call) => {
          when = JSON.parse(call.user).when;
          return { message: good };
        },
      });
      await composeQuoteMessage(client, f);
      return when;
    };
    expect(await handed(facts)).toBe('earliest start Thu 8 Oct');
    expect(await handed({ ...facts, start: { day: '2026-10-19' } })).toBe('earliest start Mon 19 Oct');
    expect(await handed({ ...facts, start: null })).toBe('no dates online yet');
    expect(await handed({ ...facts, instant: false })).toBeNull();
  });

  it('falls back at once when the model cannot be reached', async () => {
    const client = new FakeModelClient({});
    const out = await composeQuoteMessage(client, facts);
    expect(out.composed).toBe(false);
    expect(out.text).toContain(link);
  });
});

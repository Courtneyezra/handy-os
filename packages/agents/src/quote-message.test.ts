import { describe, expect, it } from 'vitest';
import { QUOTE_CALL_LINE } from '@handy-os/contracts';
import { quoteFallbackWords, type QuoteMessageFacts } from '@handy-os/quoting';
import { composeQuoteMessage, quoteMessageProblems, QUOTE_MESSAGE_SYSTEM } from './quote-message';
import { FakeModelClient } from './models/clients';

const link = 'https://quotes.example.invalid/q/a7f3k2m9';
/** The page's first day is tomorrow: inside the week, so the page promises done within 7 days. */
const facts: QuoteMessageFacts = {
  firstName: 'Mira',
  job: 'kitchen tap',
  instant: true,
  start: { day: '2026-10-08', withinWindow: true },
  link,
  callLine: null,
  updated: false,
};

const good = [
  'Hi Mira 👋',
  'Your quote for the *kitchen tap* is ready.',
  "It's a *fixed price* you can book now, done within 7 days. No visit needed.",
  "Our handymen may also look at your photos between jobs and send their own price. We'll message you if they do.",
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
      quoteMessageProblems(good.replace('between jobs', 'between jobs this afternoon'), facts).join(),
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
    expect(quoteMessageProblems(good, { ...facts, instant: false }).join()).toMatch(/no instant price/);
    expect(quoteMessageProblems(good, { ...facts, callLine: QUOTE_CALL_LINE }).join()).toMatch(/call line/);
    const withCall = good.replace('\n\nHandy Services', `\n\n${QUOTE_CALL_LINE}\n\nHandy Services`);
    expect(quoteMessageProblems(withCall, { ...facts, callLine: QUOTE_CALL_LINE })).toEqual([]);
    expect(quoteMessageProblems(withCall, facts).join()).toMatch(/call/);
  });

  // The message says what the quote page does (30 Nov 2026): done within 7 days only while the page's
  // first day is inside the week; otherwise that day ("earliest start Mon 19 Oct"), or no dates online.
  it('promises the seven days only where the page does, else its earliest start', () => {
    const later = { ...facts, start: { day: '2026-10-19', withinWindow: false } };
    expect(quoteMessageProblems(good, later).join()).toMatch(/earliest start is Mon 19 Oct/);
    const dated = good.replace('done within 7 days', 'earliest start Mon 19 Oct');
    expect(quoteMessageProblems(dated, later)).toEqual([]);
    expect(quoteMessageProblems(good.replace(', done within 7 days', ''), later).join()).toMatch(
      /the day exactly as "Mon 19 Oct"/,
    );
    expect(quoteMessageProblems(dated.replace('Mon 19 Oct', 'Monday 19 October'), later).join()).toMatch(
      /the day exactly as "Mon 19 Oct"/,
    );
    expect(quoteMessageProblems(dated, facts).join()).toMatch(/no figures/);
  });

  it('says there are no dates online, never that it can be booked now, where the page has none', () => {
    const none = { ...facts, start: null };
    expect(quoteMessageProblems(good, none).join()).toMatch(/no dates online/);
    const noDates = good.replace(
      "It's a *fixed price* you can book now, done within 7 days. No visit needed.",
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
    expect(await handed(facts)).toBe('done within 7 days');
    expect(await handed({ ...facts, start: { day: '2026-10-19', withinWindow: false } })).toBe(
      'earliest start Mon 19 Oct',
    );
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

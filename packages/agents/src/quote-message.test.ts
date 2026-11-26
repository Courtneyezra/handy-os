import { describe, expect, it } from 'vitest';
import { QUOTE_CALL_LINE } from '@handy-os/contracts';
import { quoteFallbackWords, type QuoteMessageFacts } from '@handy-os/quoting';
import { composeQuoteMessage, quoteMessageProblems, QUOTE_MESSAGE_SYSTEM } from './quote-message';
import { FakeModelClient } from './models/clients';

const link = 'https://quotes.example.invalid/q/a7f3k2m9';
const facts: QuoteMessageFacts = {
  firstName: 'Mira',
  job: 'kitchen tap',
  instant: true,
  link,
  callLine: null,
  updated: false,
};

const good = [
  'Hi Mira 👋',
  'Your quote for the *kitchen tap* is ready.',
  "Our handymen are on the tools, so you're not kept waiting: there's an *instant fixed price* you can book now, done within 7 days.",
  "They'll also look at your photos between jobs and may send their own prices. We'll message you when they do.",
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

  it('falls back at once when the model cannot be reached', async () => {
    const client = new FakeModelClient({});
    const out = await composeQuoteMessage(client, facts);
    expect(out.composed).toBe(false);
    expect(out.text).toContain(link);
  });
});

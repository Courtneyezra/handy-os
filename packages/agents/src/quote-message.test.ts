import { describe, expect, it } from 'vitest';
import { KNOWLEDGE_BASE_SEED, QUOTE_CALL_LINE, QUOTE_SPOKE_LINE } from '@handy-os/contracts';
import { quoteFallbackWords, QUOTE_QUESTIONS_LINE, type QuoteMessageFacts } from '@handy-os/quoting';
import {
  composeQuoteMessage,
  firstNameUses,
  quoteMessageProblems,
  QUOTE_MESSAGE_SYSTEM,
} from './quote-message';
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

describe('the fixed backup words (HAO-746, fault 4)', () => {
  it('carry on from the chat mid-chat, after a call too, and invite questions', () => {
    const midChat = { ...facts, greeted: true, spoke: true, instant: false };
    const words = quoteFallbackWords(midChat);
    expect(quoteMessageProblems(words, midChat)).toEqual([]);
    expect(words).toContain(QUOTE_QUESTIONS_LINE);
  });
});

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

  it('picks up from an earlier call with its own line, and refuses a call line beside it', () => {
    const spoke = { ...facts, spoke: true };
    const picked = good.replace('Hi Mira 👋', `Hi Mira 👋\n\n${QUOTE_SPOKE_LINE}`);
    expect(quoteMessageProblems(picked, spoke)).toEqual([]);
    expect(quoteMessageProblems(good, spoke).join()).toMatch(/good to speak/);
    expect(quoteFallbackWords({ ...spoke, callLine: null })).toContain(`\n\n${QUOTE_SPOKE_LINE}\n\n`);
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

  // Exception 12e9e3d0, 9 Dec 2026: a page whose only days were Priority's was sent "no dates online".
  it('says a page with no day to pick but Priority, or today, books that at the Priority price', () => {
    const priority: QuoteMessageFacts = { ...facts, start: { day: null, sooner: 'priority' } };
    const today: QuoteMessageFacts = { ...facts, start: { day: null, sooner: 'today' } };
    const saying = (line: string) =>
      good.replace("It's a *fixed price* you can book now, earliest start Thu 8 Oct. No visit needed.", line);
    const priorityWords = saying(
      "It's a *fixed price*, no visit needed. There's no day to pick just now, but you can book *Priority* on your quote, at its higher price.",
    );
    const todayWords = saying(
      "It's a *fixed price*, no visit needed. You can book it for today on your quote, at the Priority price, while that time is free.",
    );
    expect(quoteMessageProblems(priorityWords, priority)).toEqual([]);
    expect(quoteMessageProblems(todayWords, today)).toEqual([]);

    const noDates = saying(
      "It's a *fixed price*, no visit needed. There are no dates online yet, so message us and we'll find you one.",
    );
    expect(quoteMessageProblems(noDates, priority)).toEqual([
      'say the fixed price can be booked now',
      'say it can be booked on their quote with Priority, at the Priority price shown there',
      'its quote page books Priority: never say there are no dates',
    ]);
    expect(quoteMessageProblems(priorityWords, today)).toEqual([
      'say it can be booked on their quote for today, at the Priority price shown there',
    ]);
    // The page sells Priority within 48 hours, but the message names no time for it.
    expect(
      quoteMessageProblems(priorityWords.replace('*Priority*', '*Priority* within 48 hours'), priority),
    ).toEqual([
      'no figures or numbers: the prices are on the quote',
      'promise no time or day: never when a handyman will look, price or come',
    ]);
  });

  it('tells an updated version as an update, and a first one never as one', () => {
    expect(quoteMessageProblems(good, { ...facts, updated: true }).join()).toMatch(/updated/);
    const updated = good.replace('is ready', 'has been updated');
    expect(quoteMessageProblems(updated, { ...facts, updated: true })).toEqual([]);
    expect(quoteMessageProblems(updated, facts).join()).toMatch(/not an update/);
  });
});

// Ruling 140's guarantee row: we put it right at no charge within 12 months. Asked about it on the
// turn the quote goes, the desk's answer rides in the quote message, and its period with it.
describe("approved words the desk's answer says", () => {
  const guarantee = KNOWLEDGE_BASE_SEED.entries.find((entry) => entry.key === 'guarantee')!.words;
  const asked: QuoteMessageFacts = { ...facts, answer: guarantee, approvedWords: [guarantee] };
  const answering = (line: string) => good.replace('Hi Mira 👋', `Hi Mira 👋\n\n${line}`);
  const keepGuarantee =
    'say the approved words exactly as written: "If anything we did isn\'t right, we come back and put it right at no charge within 12 months."';

  it('lets the approved guarantee go as written, its 12 months with it', () => {
    expect(quoteMessageProblems(answering(guarantee), asked)).toEqual([]);
  });

  it('refuses the guarantee reworded or cut short', () => {
    for (const line of [
      "Yes, if anything we did isn't right, we come back and put it right at no charge, for a full year.",
      "If anything we did isn't right, we come back and put it right at no charge, whenever it's needed after the job.",
      "Yes, if anything we did isn't right, we come back and put it right at no charge.",
    ])
      expect(quoteMessageProblems(answering(line), asked)).toEqual([keepGuarantee]);
  });

  it('still refuses a figure or a price of its own, and 12 months the business has not approved', () => {
    expect(quoteMessageProblems(answering(guarantee).replace('is ready.', 'is ready, £95.'), asked)).toEqual([
      'no price, deposit or money of any kind: the prices are on the quote',
      'no figures or numbers: the prices are on the quote',
    ]);
    expect(quoteMessageProblems(answering(guarantee), { ...asked, approvedWords: [] })).toEqual([
      'no figures or numbers: the prices are on the quote',
    ]);
  });

  it('hands the model the approved words, and sends them as written', async () => {
    const users: string[] = [];
    const client = new FakeModelClient({
      composer: (call) => {
        users.push(call.user);
        return { message: answering(guarantee) };
      },
    });
    const out = await composeQuoteMessage(client, asked);
    expect(JSON.parse(users[0]!).approvedWords).toEqual([
      "If anything we did isn't right, we come back and put it right at no charge within 12 months.",
    ]);
    expect(out).toMatchObject({ text: answering(guarantee), composed: true, attempts: 1 });
  });
});

// Intent: card-e63af4b7-cue-plan part 3 - the quote message carries one fixed cue line, said once as
// written, and the short fixed message carries none.
describe('the cue line in the quote message', () => {
  const cue = "If you're happy for us to choose the day, Let us pick on your quote costs less.";
  const withCue: QuoteMessageFacts = { ...facts, cueLine: cue };
  const saying = good.replace(`👉 See your quote: ${link}`, `${cue}\n\n👉 See your quote: ${link}`);

  it('lets the line go as written, though it hints at the cost the rest may not', () => {
    expect(quoteMessageProblems(saying, withCue)).toEqual([]);
  });

  it('refuses a message that leaves it out, rewords it or says it twice', () => {
    const missing = `say, as a sentence of its own, once and exactly as written: "${cue}"`;
    expect(quoteMessageProblems(good, withCue)).toEqual([missing]);
    expect(quoteMessageProblems(saying.replace('costs less', 'is cheaper'), withCue)).toContain(missing);
    expect(quoteMessageProblems(`${saying}\n\n${cue}`, withCue)).toContain(missing);
  });

  it('still refuses a hint at cost in the words around the line', () => {
    expect(quoteMessageProblems(saying.replace('is ready.', 'is ready and cheap.'), withCue)).not.toEqual([]);
    expect(quoteMessageProblems(saying.replace('is ready.', 'is ready, only £120.'), withCue)).not.toEqual(
      [],
    );
  });

  it('hands the model the line and sends it as written; the fixed message carries none', async () => {
    const users: string[] = [];
    const client = new FakeModelClient({
      composer: (call) => {
        users.push(call.user);
        return { message: saying };
      },
    });
    expect(await composeQuoteMessage(client, withCue)).toMatchObject({ text: saying, composed: true });
    expect(JSON.parse(users[0]!).cueLine).toBe(cue);
    const failing = new FakeModelClient({ composer: () => ({ message: good }) });
    const out = await composeQuoteMessage(failing, withCue);
    expect(out.composed).toBe(false);
    expect(out.text).not.toContain(cue);
  });
});

// The captain, 4 Dec 2026: the quote arrives in the agent's own words, following the chat.
describe('a quote message inside a chat already going', () => {
  const chatting: QuoteMessageFacts = {
    ...facts,
    greeted: true,
    chat: [
      { from: 'customer', text: 'Yes just the one tap' },
      { from: 'handy', text: 'Lovely, that is everything we need.' },
    ],
  };
  const own = [
    "That's all we need, Mira. Your price for the *kitchen tap* is ready.",
    "It's a *fixed price*, no visit needed, and you can book now with an earliest start of Thu 8 Oct.",
    `👉 See your quote: ${link}`,
    'Any questions, just ask.',
  ].join('\n\n');

  it('lets its own words go with no greeting and no sign-off', () => {
    expect(quoteMessageProblems(own, chatting)).toEqual([]);
  });

  it('refuses a fresh greeting or the sign-off in a chat already going, and still needs them for a first message', () => {
    expect(quoteMessageProblems(good, chatting).join()).toMatch(/no greeting.*no sign-off/);
    expect(quoteMessageProblems(own, facts).join()).toMatch(/open with a greeting.*sign off/);
  });

  it('keeps every fact check in its own words', () => {
    expect(quoteMessageProblems(own.replace('Your price', 'Your £95 price'), chatting).join()).toMatch(
      /price/,
    );
    expect(quoteMessageProblems(own.replace('Thu 8 Oct', 'Friday'), chatting).join()).toMatch(
      /earliest start/,
    );
    expect(quoteMessageProblems(own.replace(link, `${link} ${link}`), chatting).join()).toMatch(/link/);
    expect(quoteMessageProblems(own.replace('Any questions', 'Ben will help'), chatting).join()).toMatch(
      /Ben/,
    );
  });

  // The lead's commitment checks, reused so the writer cannot answer her in its own words with them.
  it('refuses a price in words, a guarantee and a booking claim, as the lead replies are', () => {
    const say = (line: string) => own.replace('Any questions, just ask.', line);
    const reasons = (line: string) => quoteMessageProblems(say(line), chatting);
    expect(reasons('It comes in under a hundred.')).toEqual([
      'no price in words or hints at the cost: the prices are on the quote',
    ]);
    expect(reasons("It won't cost much.")).toEqual([
      'no price in words or hints at the cost: the prices are on the quote',
    ]);
    expect(reasons('We guarantee it.')).toEqual(['no guarantee or promise']);
    expect(reasons("You're booked in.")).toEqual([
      'never say anything is booked, accepted, paid or refunded: she books on the quote page',
    ]);
  });

  it('hands the writer the chat and whether we have greeted them', async () => {
    let handed: { chat?: unknown; greeted?: unknown } = {};
    const client = new FakeModelClient({
      composer: (call) => {
        handed = JSON.parse(call.user);
        return { message: own };
      },
    });
    const out = await composeQuoteMessage(client, chatting);
    expect(out).toMatchObject({ text: own, composed: true });
    expect(handed).toMatchObject({ greeted: true, chat: chatting.chat });
  });

  // A chat already going names her once, in a line, as a person carrying on would.
  it('needs a first name we have, once, inside a line and never as a greeting', () => {
    const nameless = own.replace("That's all we need, Mira.", "That's all we need.");
    expect(quoteMessageProblems(nameless, chatting)).toEqual([
      'use their first name, Mira, once inside a line, the way a chat carries on (never as a greeting)',
    ]);
    expect(quoteMessageProblems(own.replace('Any questions,', 'Any questions Mira,'), chatting)).toEqual([
      'use their first name, Mira, only once',
    ]);
    expect(quoteMessageProblems(`Mira 👋\n\n${nameless}`, chatting)).toEqual([
      'we are already chatting: no greeting and no 👋, carry on from the chat',
    ]);
    expect(quoteMessageProblems(nameless, { ...chatting, firstName: null })).toEqual([]);
  });

  it('counts a name that is also a word only where it is written as the name', () => {
    expect(firstNameUses('Will, your quote is ready. We will be glad to help.', 'Will')).toBe(1);
    expect(firstNameUses("karen, here's karen's quote", 'karen')).toBe(2);
  });
});

// Live scenario 273, played on 8 Dec 2026: Ben took the call, our follow-up asked for the video, two
// messages went back and forth, then the quote went as a new letter: a greeting, the call's line and
// the sign-off, in the middle of the chat.
describe('a quote message after a call, in the chat that followed it', () => {
  const ASK = 'What name should we put it under?';
  const afterCall: QuoteMessageFacts = {
    firstName: null,
    job: 'back door',
    instant: true,
    start: { day: '2026-12-10' },
    link,
    callLine: null,
    spoke: true,
    updated: false,
    answer: `Easing it so it clears the carpet is fine, and no tools needed from you. ${ASK}`,
    greeted: true,
    chat: [
      {
        from: 'handy',
        text: 'Got the video, that shows it clearly. Is the back door a fire door, do you know?',
      },
      {
        from: 'customer',
        text: "It's a normal internal door, not a fire door. It just needs easing so it clears the carpet",
      },
    ],
  };
  const seen = [
    'Hi there 👋',
    'Easing it so it clears the carpet is fine, and no tools needed from you.',
    'It was good to speak with you.',
    "Your quote for the job is ready. It's a *fixed price*, no visit needed, and you can book it now with the earliest start Thu 10 Dec.",
    `👉 See your quote: ${link}`,
    ASK,
    'Handy Services',
  ].join('\n');
  const carriedOn = [
    'Easing it so it clears the carpet is fine, and no tools needed from you.',
    "Your quote for the job is ready. It's a *fixed price*, no visit needed, and you can book it now with the earliest start Thu 10 Dec.",
    `👉 See your quote: ${link}`,
    ASK,
  ].join('\n');

  it("refuses the greeting, the call's line and the sign-off 273 saw, and lets the message carry on without them", () => {
    expect(quoteMessageProblems(seen, afterCall)).toEqual([
      'we are already chatting: no greeting and no 👋, carry on from the chat',
      'we are already chatting: no sign-off "Handy Services"',
      'we are already chatting: say nothing of how good it was to speak with them',
    ]);
    expect(quoteMessageProblems(carriedOn, afterCall)).toEqual([]);
  });

  it("names a caller we know once, and never hands the writer the call's line in a chat already going", async () => {
    const named = { ...afterCall, firstName: 'Karen' };
    expect(quoteMessageProblems(carriedOn, named)).toEqual([
      'use their first name, Karen, once inside a line, the way a chat carries on (never as a greeting)',
    ]);
    const withName = carriedOn.replace('Your quote for the job', 'Karen, your quote for the job');
    expect(quoteMessageProblems(withName, named)).toEqual([]);
    let handed: { spoke?: unknown; firstName?: unknown } = {};
    const client = new FakeModelClient({
      composer: (call) => {
        handed = JSON.parse(call.user);
        return { message: withName };
      },
    });
    expect(await composeQuoteMessage(client, named)).toMatchObject({ text: withName, composed: true });
    expect(handed.firstName).toBe('Karen');
    expect(handed.spoke).toBeUndefined();
  });
});

describe("the name question the desk asked on the turn (HAO-656, the captain's answer to F9)", () => {
  const ASK = 'What name should we put it under?';
  const unnamed: QuoteMessageFacts = {
    ...facts,
    firstName: null,
    answer: `Easing it so it clears the carpet is fine. We'll get your price over shortly. ${ASK}`,
  };
  const greeted = good.replace('Hi Mira 👋', 'Hi there 👋');
  const withAsk = greeted.replace('\n\nHandy Services', `\n\n${ASK}\n\nHandy Services`);

  it('refuses a message that drops the question, and lets one that keeps it go', () => {
    expect(quoteMessageProblems(greeted, unnamed).join()).toMatch(/first name in one short question/);
    expect(quoteMessageProblems(withAsk, unnamed)).toEqual([]);
  });

  it('asks nothing of a message when the answer asked no name', () => {
    expect(quoteMessageProblems(greeted, { ...unnamed, answer: 'Easing it is fine.' })).toEqual([]);
    expect(quoteMessageProblems(greeted, { ...unnamed, answer: null })).toEqual([]);
  });

  it('hands the model the question, and sends the plain fixed words when its words are refused', async () => {
    // The delivery sends the lead's answer after the fixed words, so the question still reaches them.
    const users: string[] = [];
    const client = new FakeModelClient({
      composer: (call) => {
        users.push(call.user);
        return { message: greeted };
      },
    });
    const out = await composeQuoteMessage(client, unnamed);
    expect(JSON.parse(users[0]!).nameQuestion).toBe(ASK);
    expect(out.composed).toBe(false);
    expect(out.text).toBe(quoteFallbackWords(unnamed));
    expect(out.text).toBe(
      ['Hi there 👋', `👉 See your quote: ${link}`, QUOTE_QUESTIONS_LINE, 'Handy Services'].join('\n\n'),
    );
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
    expect(out.text).toBe(
      ['Hi Mira 👋', `👉 See your quote: ${link}`, QUOTE_QUESTIONS_LINE, 'Handy Services'].join('\n\n'),
    );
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

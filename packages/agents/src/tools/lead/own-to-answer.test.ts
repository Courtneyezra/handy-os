import { describe, expect, it } from 'vitest';
import { thread } from './test-case';
import {
  aboutAi,
  asksWhoPriced,
  nameAgain,
  namesAddressed,
  ownToAnswer,
  unsureOfVideo,
} from './own-to-answer';
import { priceShock } from '../../router/case/belts';

// The founder's review of production conversations, 26 Nov 2026.
describe('shock at a price', () => {
  it.each([
    '£219???? Are you mad?',
    "£219 for a TV bracket? You're having a laugh",
    "that's way too much",
    'Seriously? £340! Can you do it cheaper?',
    '£205.50?! wow',
  ])('is the desk’s to answer: %s', (text) => {
    expect(priceShock(text)).not.toBeNull();
    expect(ownToAnswer({ thread: thread(['customer', text]) })).toBe('price_shock');
  });

  it.each([
    'Your man never turned up and £219 is a joke',
    'He damaged my wall, I want a refund',
    'Are you mad? The shelf fell off the wall',
    'Can you fit a shelf too?',
  ])('is not a complaint it lowers: %s', (text) => {
    expect(ownToAnswer({ thread: thread(['customer', text]) })).not.toBe('price_shock');
  });
});

describe('a question about AI', () => {
  it.each([
    "Didn't realise I was talking with an AI generated response provider",
    'Am I talking to a robot?',
    'is this a bot',
    'are you a real person?',
  ])('is ours to answer: %s', (text) => {
    expect(aboutAi(text)).toBe(true);
    expect(ownToAnswer({ thread: thread(['customer', text]) })).toBe('ai_question');
  });

  it.each(['Can you fit a robot vacuum dock?', 'My TV is on the wall'])(
    'is not read into job words: %s',
    (text) => {
      expect(aboutAi(text)).toBe(false);
    },
  );
});

// The approved plan for who priced a quote, 30 Nov 2026: the founder, "say AI only when asked".
describe('a question about who priced the quote', () => {
  it.each([
    'Is this price automated?',
    'Was my quote done by AI?',
    'Did a person price this or a computer?',
    'Who worked out this price?',
    'Is the price from AI?',
    'did a real person look at my photos?',
    'Hi. Who’s actually priced this?',
    'was this priced by a computer',
    'Is that quote AI generated?',
    'Do you use AI to price these?',
    'Is the quote from a real person or a bot?',
  ])('is ours to answer: %s', (text) => {
    expect(asksWhoPriced(text)).toBe(true);
    expect(ownToAnswer({ thread: thread(['customer', text]) })).toBe('ai_question');
  });

  it.each([
    'How much is the price?',
    'Is the price fixed?',
    'Does the price include materials?',
    'Can you do it cheaper?',
    'Who is coming to do the job?',
    'Who does the work for that price?',
    'Is the price for an automatic gate?',
    'I use a computer for work, can you quote for a desk?',
    'Who do I pay?',
    'Has anyone looked at my photos yet?',
    'Has someone priced this yet?',
    'Can a real person price this?',
    'Can I get a quote from a real person?',
    'I want a person to look at my photos',
    'Have you had a quote from someone else?',
    'Is that price per person?',
    'Will the quote be sent automatically?',
    'Can you fit a robot vacuum dock? What would the price be?',
  ])('is not read into an ordinary one: %s', (text) => {
    expect(asksWhoPriced(text)).toBe(false);
  });

  it.each(['thanks', ''])('is still ours when “%s” follows it before our reply', (next) => {
    const burst = thread(['customer', 'Was my quote done by AI?'], ['customer', next]);
    expect(ownToAnswer({ thread: burst })).toBe('ai_question');
  });

  it.each([
    [['Your man damaged my wall. Who priced this?']],
    [['Your man damaged my wall.', 'Who priced this?']],
    [['Who priced this?', 'Your man damaged my wall.']],
  ])('is not the desk’s own beside something of ours gone wrong: %j', (said) => {
    const burst = thread(...said.map((text) => ['customer', text] as ['customer', string]));
    expect(ownToAnswer({ thread: burst })).toBeNull();
  });
});

describe("the customer's first name", () => {
  it('reads the name a reply calls them by, and never a greeting or our own name', () => {
    expect(namesAddressed('Thanks Sarah, that helps.')).toEqual(['Sarah']);
    expect(namesAddressed('No worries, Sarah.')).toEqual(['Sarah']);
    expect(namesAddressed('Hi there, this is Handy 👋 Lovely, Ben will ring.')).toEqual([]);
  });

  it('is never said in two replies in a row', () => {
    const c = { thread: thread(['agent', 'Thanks Sarah, that helps.'], ['customer', 'ok']) };
    expect(nameAgain(c, 'Lovely, Sarah. What is the postcode?')).toBe('Sarah');
    expect(nameAgain(c, "Lovely. What's the postcode?")).toBeNull();
  });
});

describe('a customer unsure what to film', () => {
  it('has it explained once more, after the one ask, and never a third time', () => {
    const asked = thread(
      ['customer', 'Need a TV put on the wall'],
      [
        'agent',
        "If you can send a quick video of the wall it's going on, talking us through it, we can price it.",
      ],
      ['customer', 'what do you want me to film exactly?'],
    );
    expect(unsureOfVideo({ thread: asked })).toBe(true);
    const twice = thread(
      ['agent', 'If you can send a quick video of the wall, that helps.'],
      ['customer', 'not sure what you mean'],
      ['agent', 'Just a short video of the whole wall and the sockets, so we can price it without a visit.'],
      ['customer', 'not sure what you mean'],
    );
    expect(unsureOfVideo({ thread: twice })).toBe(false);
  });
});

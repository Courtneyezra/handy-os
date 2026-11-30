import { describe, expect, it } from 'vitest';
import { thread } from './test-case';
import { aboutAi, nameAgain, namesAddressed, ownToAnswer, unsureOfVideo } from './own-to-answer';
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

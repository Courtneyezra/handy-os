/**
 * The desk writes each quote follow-up (the captain, 7 Dec 2026), inside the founder's rules for them
 * (30 Nov and 1 Dec 2026): no figure, day, time or handyman's name, the "we" voice, ruling 160's one
 * bubble, ruling 264's no emoji, and never a word of what the desk read. Each wording below is typed:
 * the ones that pass are what a reasonable writer would send, the others each break one rule.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from './models/clients';
import { quoteFollowUpFault, writeQuoteFollowUp } from './quote-follow-up-writer';

describe('what the desk may send as a follow-up', () => {
  it.each([
    "Hi Alex, a quote can raise questions. Just reply here and we'll help.",
    "Hi there, if the timing is what's holding you back, just reply here and we'll sort it with you.",
    "Hi Sam, your quote's still there whenever you're ready. Just reply if you need us.",
  ])('lets %j go', (words) => {
    expect(quoteFollowUpFault(words, words.includes('Sam') ? 'Sam' : 'Alex')).toBeNull();
  });

  it.each([
    ['', 'empty'],
    ["Hi Alex, it's £120 all in. Just reply and we'll help.", 'a figure'],
    ['Hi Alex, we can be there for the 3pm slot. Just reply here.', 'a figure'],
    ['Hi Alex, we could come on Tuesday. Just reply here.', 'a day or time'],
    ['Hi Alex, we can fit you in tomorrow if you reply here.', 'a day or time'],
    ["Hi Alex, Dave can fix it. Just reply here and we'll help.", 'a name'],
    ["Hi Alex, I'll look after your quote. Just reply here.", 'not the we voice'],
    ['Hi Alex, any questions about the quote? Just reply here.', 'not the we voice'],
    ['Hi Alex, we noticed you opened your quote. Just reply here.', 'names the reading'],
    ['Hi Alex, as a landlord you will want it done right. We can help.', 'names the reading'],
    ["Hi Alex, we'll help 👍. Just reply here.", 'emoji'],
    ["Hi Alex, we'll help! Just reply here.", 'dashes or an exclamation mark'],
    ["Hi Alex, we'll help - just reply here.", 'dashes or an exclamation mark'],
    ["Hi Alex, see https://example.invalid/q/x and we'll help.", 'a link'],
    ["Hi Alex, we'll help.\nJust reply here.", 'more than one bubble'],
    [
      "Hi Alex, any questions? Anything stopping you? Just reply here and we'll help.",
      'more than one question',
    ],
    [
      `Hi Alex, ${'we will gladly help you with anything about your quote, so reply here. '.repeat(3)}`,
      'longer than one bubble',
    ],
  ])('stops %j: %s', (words, fault) => {
    expect(quoteFollowUpFault(words, 'Alex')).toBe(fault);
  });
});

describe('writing one', () => {
  const input = {
    line: 'opened',
    firstName: 'Alex',
    urgency: 'urgent',
    theirWords: ['Hi, my boiler is off and the house is freezing, need someone asap'],
  } as const;

  it('gives the customer’s own words and the point to the model, and returns what passes', async () => {
    const client = new FakeModelClient({
      specialist: () => ({ text: "Hi Alex, we'll help you sort the quote out. Just reply here." }),
    });
    const written = await writeQuoteFollowUp(client, input);
    expect(written).toMatchObject({
      text: "Hi Alex, we'll help you sort the quote out. Just reply here.",
      fault: null,
    });
    const sent = JSON.parse(client.calls[0]!.user);
    expect(sent.theirMessages).toEqual(input.theirWords);
    expect(sent.howSoonTheyNeedIt).toBe('urgent');
    expect(sent.point).toContain('did not book');
  });

  it('returns no words when they break a rule, so the approved ones go', async () => {
    const client = new FakeModelClient({
      specialist: () => ({ text: 'Hi Alex, we can be with you by 4pm if you reply here.' }),
    });
    expect(await writeQuoteFollowUp(client, input)).toMatchObject({ text: null, fault: 'a figure' });
  });

  it('returns no words when the model does not answer', async () => {
    const client = new FakeModelClient({ specialist: () => ({ error: 'provider down' }) });
    expect(await writeQuoteFollowUp(client, input)).toMatchObject({ text: null });
  });
});

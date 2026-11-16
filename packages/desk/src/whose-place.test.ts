/**
 * Whose place the job is at, read by one rule: the model reads what the customer meant, and code
 * checks only that the words are theirs and fit to keep. The picture's property fact and the said
 * context signals agree, whatever words the customer used. Every person here is invented.
 */
import { describe, expect, it } from 'vitest';
import { recordSaidContext } from './customer-context';
import { pictureOf, recordCustomerPicture } from './customer-picture';
import { openConversation } from './testing';
import { whosePlaceSaid } from './whose-place';

const deps = { now: () => new Date('2026-11-16T10:00:00Z') };
const property = (turnId: string, value: string, quote: string) => ({
  turnId,
  dimension: 'property' as const,
  value,
  quote,
  basis: 'said' as const,
  polarity: 'asserted' as const,
  speaker: 'customer' as const,
  message: 1,
});

describe('whose place the job is at, one rule', () => {
  // The phrasings the old word lists disagreed on: the stricter one refused all of these.
  it.each([
    ['The bathroom fan in my bungalow has stopped', 'my bungalow', 'own_home'],
    ['Can you come to mine on Friday to fix a shelf?', 'come to mine', 'own_home'],
    ["I've moved into a new house and the doors stick", "I've moved into a new house", 'own_home'],
    ['We live in Beeston, the kitchen tap drips', 'We live in Beeston', 'own_home'],
    ['It is a flat I rent out, the kitchen tap drips', 'a flat I rent out', 'landlord'],
    ['The tap in the salon drips', 'the salon', 'business_premises'],
  ])('keeps "%s" as the model read it, in the picture and the context alike', (text, quote, value) => {
    const { file, turn } = openConversation({ text }, deps);
    const kind =
      value === 'own_home'
        ? 'says_own_home'
        : value === 'landlord'
          ? 'says_lets_property'
          : 'says_business_premises';
    expect(recordSaidContext(file, [{ kind, quote, confidence: 0.9, turnId: turn.id }], deps)).toEqual([]);
    expect(recordCustomerPicture(file, [property(turn.id, value, quote)], deps)).toEqual([]);
    expect(pictureOf(file).facts.find((fact) => fact.dimension === 'property')).toMatchObject({
      value,
      status: 'confirmed',
    });
    expect(whosePlaceSaid(file)).toBe(true);
  });

  it('refuses words the customer did not write, in both places', () => {
    const { file, turn } = openConversation({ text: 'The kitchen tap drips all the time' }, deps);
    expect(
      recordSaidContext(
        file,
        [{ kind: 'says_own_home', quote: 'my own home', confidence: 0.9, turnId: turn.id }],
        deps,
      ),
    ).toEqual([expect.stringMatching(/not the customer's words/)]);
    expect(recordCustomerPicture(file, [property(turn.id, 'own_home', 'my own home')], deps)).toHaveLength(1);
    expect(whosePlaceSaid(file)).toBe(false);
  });

  it('never keeps a quote that says something about the person', () => {
    const { file, turn } = openConversation({ text: "The fan has stopped, it's my mum's old place" }, deps);
    expect(
      recordSaidContext(
        file,
        [{ kind: 'says_own_home', quote: "it's my mum's old place", confidence: 0.9, turnId: turn.id }],
        deps,
      ),
    ).toEqual([expect.stringMatching(/about the person/)]);
    expect(whosePlaceSaid(file)).toBe(false);
  });

  it('takes a bare yes only as agreement with what Ben had just put to them on a call', () => {
    const asked = openConversation(
      {
        kind: 'call_transcript',
        channel: 'call',
        text: 'Ben: Is it your own home?\nCustomer: Yes please.',
      },
      deps,
    );
    expect(
      recordCustomerPicture(asked.file, [property(asked.turn.id, 'own_home', 'Yes please.')], deps),
    ).toEqual([]);
    expect(pictureOf(asked.file).facts.find((fact) => fact.dimension === 'property')?.value).toBe('own_home');

    const unasked = openConversation({ text: 'Yes please.' }, deps);
    expect(
      recordCustomerPicture(unasked.file, [property(unasked.turn.id, 'own_home', 'Yes please.')], deps),
    ).toHaveLength(1);
    expect(whosePlaceSaid(unasked.file)).toBe(false);
  });
});

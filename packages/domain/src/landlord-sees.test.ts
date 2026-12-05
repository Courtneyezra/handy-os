/**
 * What of a tenant's chat the landlord reads. The intent is the approved landlord plan's rule that
 * anything about the landlord's own behaviour goes to Ben only, while the repair messages are theirs
 * to read. Invented words.
 */
import { describe, expect, it } from 'vitest';
import { keptFromLandlord } from './landlord-sees';

const kept = (...turns: ['tenant' | 'handy', string][]) =>
  keptFromLandlord(
    turns.map(([from, words]) => ({ from, words })),
    'Priya Shah',
  );

describe('what of a tenant’s chat is kept from the landlord', () => {
  it('passes words about the repair', () => {
    expect(
      kept(
        ['tenant', 'The back door sticks and the hinge is loose.'],
        ['handy', 'Thanks. Which mornings are you in?'],
        ['tenant', 'Tuesday morning.'],
      ),
    ).toEqual([false, false, false]);
  });

  it.each([
    'The landlord never gets back to me.',
    'Priya came round and shouted at me.',
    'Mrs Shah said I should pay for it.',
    'She comes in without asking.',
    'I am worried about my deposit.',
    'I will go to the council about this.',
    'The letting agent ignored it for weeks.',
  ])('keeps back "%s"', (words) => {
    expect(kept(['tenant', words])).toEqual([true]);
  });

  it('keeps back Handy’s answer to such words too, until the tenant moves on', () => {
    expect(
      kept(
        ['tenant', 'Please do not tell my landlord.'],
        ['handy', 'I have passed that to Ben.'],
        ['handy', 'He will ring you.'],
        ['tenant', 'The tap drips as well.'],
        ['handy', 'Noted.'],
      ),
    ).toEqual([true, true, true, false, false]);
  });

  it('shows Handy telling the tenant what goes to their landlord', () => {
    expect(
      kept(['tenant', 'The tap drips.'], ['handy', 'Thanks. Your landlord will get a price for it.']),
    ).toEqual([false, false]);
  });
});

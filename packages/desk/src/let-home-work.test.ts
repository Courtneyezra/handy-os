/**
 * Which let home a landlord's words are about. The intent is part 3 of the approved landlord-chat
 * plan: work asked for at a home they let is that home's repair, and work at a home they live in
 * stays a customer's quote. Every address here is invented.
 */
import { describe, expect, it } from 'vitest';
import { letHomeNamed, type LetHome } from './let-home-work';

const home = (propertyId: string, line1: string, postcode: string): LetHome => ({
  propertyId,
  address: { line1, city: 'Beeston' },
  postcode,
});
const ELM = home('elm', '14 Elm Road', 'NG9 2AB');
const OAK = home('oak', 'Flat 2, 7 Oak Street', 'NG9 3CD');
const TWIN = home('twin', '16 Elm Road', 'NG9 2AB');
const GREEN = home('green', '3 The Green', 'NG9 4EF');

const named = (said: string, homes: LetHome[], only = false) =>
  letHomeNamed(said, homes, only)?.propertyId ?? null;

describe('the let home a landlord names', () => {
  it.each([
    ['The tap drips at Elm Road', 'elm'],
    ['Fence down at 14 elm rd.', 'elm'],
    ['Boiler cupboard door at Oak St', 'oak'],
    ['Gutter loose, ng93cd', 'oak'],
    ['A tile is off at 3 The Green', 'green'],
  ])('is read from "%s"', (said, expected) => {
    expect(named(said, [ELM, OAK, GREEN])).toBe(expected);
  });

  it('is told apart from its neighbour on the same street only by the number', () => {
    expect(named('The gate at 16 Elm Road', [ELM, TWIN])).toBe('twin');
    expect(named('The gate on Elm Road', [ELM, TWIN])).toBeNull();
    expect(named('The gate at 18 Elm Road', [ELM, TWIN])).toBeNull();
  });

  it('is not read from a street name that is also an ordinary word', () => {
    expect(named('Can you paint the green gate', [GREEN, ELM])).toBeNull();
  });
});

describe('a landlord with one home, which they let', () => {
  it.each([
    'Can you fix a fence panel for me?',
    'There are weeds on the drive',
    'The latch on the way in is broken',
    'Can you tidy the plants at the back of the place',
  ])('has "%s" taken as about it', (said) => {
    expect(named(said, [ELM], true)).toBe('elm');
  });

  it.each([
    'Can you fix a fence panel at my house?',
    'A shelf to put up where I live',
    'My mum has a leaking tap',
    'The gate at 9 Birch Lane is stuck',
    'A shelf to put up on Birch Lane',
    'Gutter loose, NG7 1AA',
    'The fence at 18 Elm Road is down',
  ])('does not have "%s" taken as about it', (said) => {
    expect(named(said, [ELM], true)).toBeNull();
  });

  it('is not assumed where they have another home on their record', () => {
    expect(named('Can you fix a fence panel for me?', [ELM], false)).toBeNull();
  });
});

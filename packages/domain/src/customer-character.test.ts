// Intent: HAO-1101's approved plan: first matching rule wins, in the plan's order; level counts jobs paid.
import { describe, expect, it } from 'vitest';
import { characterOf, levelOf, type CharacterInput } from './customer-character';

const base: CharacterInput = {
  urgent: false,
  unbooked: true,
  landlordOrAgent: false,
  businessPremises: false,
  priceMinded: false,
  detail: null,
  style: null,
  jobsPaid: 0,
};
const of = (over: Partial<CharacterInput>) => characterOf({ ...base, ...over }).character;

describe('characterOf', () => {
  it('picks the Paintbrush for everyone else', () => expect(of({})).toBe('paintbrush'));
  it('picks the Stopcock for an urgent customer until booked, even a landlord', () => {
    expect(of({ urgent: true, landlordOrAgent: true })).toBe('stopcock');
    expect(of({ urgent: true, unbooked: false, landlordOrAgent: true })).toBe('master_key');
  });
  it('orders Master Key, Clipboard, Tape Measure, Spirit Level, Screwdriver', () => {
    expect(of({ landlordOrAgent: true, businessPremises: true })).toBe('master_key');
    expect(of({ businessPremises: true, priceMinded: true })).toBe('clipboard');
    expect(of({ priceMinded: true, style: 'formal' })).toBe('tape_measure');
    expect(of({ style: 'formal', detail: 'concise' })).toBe('spirit_level');
    expect(of({ style: 'casual', detail: 'detailed' })).toBe('spirit_level');
    expect(of({ style: 'casual', detail: 'concise' })).toBe('screwdriver');
  });
});

describe('levelOf', () => {
  it('moves at 1, 2 and 5 jobs paid', () => {
    expect([0, 1, 2, 4, 5, 9].map(levelOf)).toEqual([
      'newcomer',
      'booked_once',
      'returning',
      'returning',
      'regular',
      'regular',
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { greetingFirstName, knownName, readsAsRealFirstName, UNNAMED_PARTY } from './person-name';

describe('whether a name is a name', () => {
  it('treats a missing name or a placeholder as no name, in any case and punctuation', () => {
    for (const placeholder of [
      null,
      undefined,
      '',
      '   ',
      UNNAMED_PARTY,
      'unknown',
      ' UNKNOWN. ',
      '"Unknown"',
      'n/a',
      'N/A',
      'na',
      'None',
      'not given',
      'Not provided.',
      'customer',
      'The Caller',
      'anonymous',
      'no name',
      '?',
      '-',
      'Withheld number',
      'Erased person',
      '+447700900201',
      '07700 900201',
    ])
      expect(knownName(placeholder), String(placeholder)).toBeNull();
  });

  it('keeps a real name, trimmed, including one that only contains a placeholder word', () => {
    expect(knownName('  Priya   Example ')).toBe('Priya Example');
    expect(knownName('Nana')).toBe('Nana');
    expect(knownName('Noneka')).toBe('Noneka');
    expect(knownName("Dee O'Brien")).toBe("Dee O'Brien");
  });

  it('greets by the first name only, and by nobody for a placeholder', () => {
    expect(greetingFirstName('Alex Example')).toBe('Alex');
    expect(greetingFirstName('Unknown')).toBeNull();
    expect(greetingFirstName('not given')).toBeNull();
    expect(greetingFirstName(null)).toBeNull();
  });
});

describe('whether a WhatsApp profile name reads as a real first name', () => {
  it('accepts names written as people write them, spelled as given', () => {
    expect(readsAsRealFirstName('Karen')).toBe('Karen');
    expect(readsAsRealFirstName(' karen  doyle ')).toBe('karen doyle');
    expect(readsAsRealFirstName("Siobhán O'Neill")).toBe("Siobhán O'Neill");
    expect(readsAsRealFirstName('Anne-Marie')).toBe('Anne-Marie');
  });

  it('refuses business names, emoji, digits, initials, labels and placeholders', () => {
    for (const name of [
      "Dave's Plumbing Ltd",
      '🔥 Dave 🔥',
      'Dave2020',
      'K',
      'Home',
      'Mum',
      'Dad',
      'Nan',
      'Wife',
      'Hubby',
      'Mum and Dad Properties',
      'Unknown',
      '+447700900201',
      null,
      undefined,
      'One Two Three Four',
    ])
      expect(readsAsRealFirstName(name)).toBeNull();
  });
});

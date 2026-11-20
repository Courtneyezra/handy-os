import { describe, expect, it } from 'vitest';
import { greetingFirstName, knownName, UNNAMED_PARTY } from './person-name';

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

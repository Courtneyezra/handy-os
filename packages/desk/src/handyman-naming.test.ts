/**
 * Ruling 276: the customer hears a handyman's name only from his acceptance. The production reply
 * "Your job has been offered to <him>, who'll be the one doing it." named a man who had not accepted.
 * Invented names only.
 */
import { describe, expect, it } from 'vitest';
import { unacceptedHandymanHold, unacceptedHandymanNamed, type HandymanRoster } from './handyman-naming';

const open: HandymanRoster = { names: ['Ezekiel Testerton', 'Will Fakely'], accepted: null };
const taken: HandymanRoster = { ...open, accepted: 'Ezekiel Testerton' };

describe('naming a handyman to the customer (ruling 276)', () => {
  it('refuses the production reply while the offer is open', () => {
    expect(
      unacceptedHandymanNamed("Your job has been offered to Ezekiel, who'll be the one doing it.", open),
    ).toBe('Ezekiel');
    expect(unacceptedHandymanNamed("Good news, it's been offered to Ezekiel.", open)).toBe('Ezekiel');
    expect(unacceptedHandymanNamed("Ezekiel's on it.", open)).toBe('Ezekiel');
  });

  it('allows the accepted handyman, and no other', () => {
    expect(
      unacceptedHandymanNamed("Good news, Ezekiel's taking your job and will be in touch shortly.", taken),
    ).toBeNull();
    expect(unacceptedHandymanNamed('Will is doing it, and Will Fakely will be there.', taken)).toBe('Will');
  });

  it('says nothing of a reply that names nobody', () => {
    expect(unacceptedHandymanNamed("We're finding a handyman for it now.", open)).toBeNull();
    // "Will" starting a sentence is the word, not the name; "will" in lower case never is.
    expect(unacceptedHandymanNamed('Will you send a photo? We will price it then.', open)).toBeNull();
    // Nor is a name inside another word.
    expect(unacceptedHandymanNamed('Ezekielson Road, is that right?', open)).toBeNull();
  });

  it('never reads the customer’s own first name as a handyman’s', () => {
    expect(
      unacceptedHandymanNamed('Thanks Ezekiel, that helps.', { ...open, customer: 'Ezekiel Customer' }),
    ).toBeNull();
  });

  it('gives Ben a reason he can read', () => {
    expect(unacceptedHandymanHold('Ezekiel', open)).toMatch(
      /before any handyman accepted this job.*ruling 276.*nothing was sent/,
    );
    expect(unacceptedHandymanHold('Will', taken)).toMatch(/Ezekiel is the one who accepted this job/);
  });
});

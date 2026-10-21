import { describe, expect, it, vi } from 'vitest';
import * as phone from './phone';
import { carriesDirectContact, findContactDetails, withoutContactDetails } from './contact-details';

describe('contact details in words (PRD non-negotiable 6, requirement 16)', () => {
  it.each(['1 '.repeat(800), '1'.repeat(1600)])(
    'bounds phone parsing work for long numeric input',
    (text) => {
      const normalise = vi.spyOn(phone, 'normalisePhoneCandidate');
      try {
        expect(findContactDetails(text)).toEqual([]);
        expect(withoutContactDetails(text)).toBe(text);
        expect(normalise.mock.calls.length).toBeLessThanOrEqual(text.length * 8);
        expect(
          normalise.mock.calls.every(([candidate]) => (candidate?.replace(/\D/g, '').length ?? 0) <= 13),
        ).toBe(true);
      } finally {
        normalise.mockRestore();
      }
    },
  );

  it('finds a phone number however it is written, drama ranges included, and an email address', () => {
    for (const text of [
      'ring me on 07700 900123',
      'my mobile is 07700900123',
      'call +44 7700 900123 after six',
      'or +447700900123',
      'landline 01632 960001',
    ])
      expect(carriesDirectContact(text)).toBe(true);
    expect(carriesDirectContact('email me at sam@example.invalid')).toBe(true);
    expect(carriesDirectContact('Two panels, 6ft, about 1.8m high, on Tuesday at 9')).toBe(false);
  });

  it.each([
    '00447700900123',
    '0044 7700 900123',
    '(07700) 900123',
    '07700.900.123',
    '(01632) 960123',
    '01632.960.123',
  ])('detects and removes formatted phone %s', (number) => {
    expect(findContactDetails(`Call ${number} please`)).toEqual([{ kind: 'phone', text: number }]);
    expect(carriesDirectContact(`Call ${number} please`)).toBe(true);
    expect(withoutContactDetails(`Call ${number} please`)).toBe('Call [number removed] please');
  });

  it.each([
    '+447700900123',
    '+44 7700 900123',
    '00447700900123',
    '0044 7700 900123',
    '07700900123',
    '07700 900123',
  ])('keeps numeric prose after %s outside the phone number', (number) => {
    const words = `Call ${number} 10 minutes before arrival`;
    expect(findContactDetails(words)).toEqual([{ kind: 'phone', text: number }]);
    expect(withoutContactDetails(words)).toBe('Call [number removed] 10 minutes before arrival');
  });

  it('takes the details out: numbers and addresses marked, a full postcode cut to its area, names to the customer', () => {
    expect(
      withoutContactDetails(
        'Robin Example at 12 Elm Grove, NG5 1AB, wants the fence done; ring 07700 900123 or robin@example.invalid',
        ['Robin Example'],
      ),
    ).toBe(
      'the customer at [address removed], NG5, wants the fence done; ring [number removed] or [email removed]',
    );
  });

  it.each(['12 elm grove', '12 Elm Grove', '12 ELM GROVE', '12 eLm GrOvE'])(
    'finds and removes street addresses in ordinary casing: %s',
    (address) => {
      expect(findContactDetails(`repair gate at ${address}`)).toEqual([
        { kind: 'street_address', text: address },
      ]);
      expect(withoutContactDetails(`repair gate at ${address}, ng5 1ab`)).toBe(
        'repair gate at [address removed], NG5',
      );
      expect(withoutContactDetails('repair 12 fence panels in ng5')).toBe('repair 12 fence panels in ng5');
    },
  );

  it.each([
    "sam.o'hara@example.invalid",
    "sam!#$%&'*+-/=?^_`{|}~@example.invalid",
    'sam:tag@example.invalid',
  ])('detects and redacts complete supported email %s', (address) => {
    expect(findContactDetails(`Email ${address} please`)).toEqual([{ kind: 'email', text: address }]);
    expect(withoutContactDetails(`Email ${address} please`)).toBe('Email [email removed] please');
  });

  it.each([
    ["(sam.o'hara@example.invalid)", '([email removed])'],
    ["[sam.o'hara@example.invalid]", '[[email removed]]'],
    ["<sam.o'hara@example.invalid>", '<[email removed]>'],
    ['"sam.o\'hara@example.invalid"', '"[email removed]"'],
    ["'sam.o'hara@example.invalid'", "'[email removed]'"],
    ["sam.o'hara@example.invalid,", '[email removed],'],
    ["sam.o'hara@example.invalid.", '[email removed].'],
    ["'sam@example.invalid", '[email removed]'],
  ])('preserves surrounding punctuation while redacting %s', (words, redacted) => {
    expect(withoutContactDetails(words)).toBe(redacted);
  });

  it('redacts an email containing phone-shaped digits as a complete email', () => {
    expect(withoutContactDetails('Email 07700900123@example.invalid')).toBe('Email [email removed]');
  });

  it('redacts original Unicode spans without shifting surrounding text', () => {
    const first = '+44 7700\u200b900123';
    const second = '07700\u2060900124';
    const words = `Before ${first}, then ${second} 10 minutes later.`;
    expect(findContactDetails(words)).toEqual([
      { kind: 'phone', text: first },
      { kind: 'phone', text: second },
    ]);
    expect(withoutContactDetails(words)).toBe(
      'Before [number removed], then [number removed] 10 minutes later.',
    );
  });

  it('reports each kind it found', () => {
    expect(findContactDetails('Robin on 07700 900123, NG5 1AB', ['Robin']).map((d) => d.kind)).toEqual([
      'phone',
      'postcode',
      'name',
    ]);
  });
});

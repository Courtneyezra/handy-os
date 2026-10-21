import { describe, expect, it } from 'vitest';
import { carriesDirectContact, findContactDetails, withoutContactDetails } from './contact-details';

describe('contact details in words (PRD non-negotiable 6, requirement 16)', () => {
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

  it.each(['(07700) 900123', '07700.900.123', '(01632) 960123', '01632.960.123'])(
    'detects and removes formatted phone %s',
    (number) => {
      expect(findContactDetails(`Call ${number} please`)).toEqual([{ kind: 'phone', text: number }]);
      expect(carriesDirectContact(`Call ${number} please`)).toBe(true);
      expect(withoutContactDetails(`Call ${number} please`)).toBe('Call [number removed] please');
    },
  );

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

  it('reports each kind it found', () => {
    expect(findContactDetails('Robin on 07700 900123, NG5 1AB', ['Robin']).map((d) => d.kind)).toEqual([
      'phone',
      'postcode',
      'name',
    ]);
  });
});

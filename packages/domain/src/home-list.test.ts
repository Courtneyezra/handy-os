/**
 * A landlord's homes as typed or pasted: what is read, and which lines are handed back to correct.
 * The intent is change 1 of the approved landlord plan (homes): "a pasted list works for many homes".
 * Everyone here is invented, on Ofcom's drama numbers.
 */
import { describe, expect, it } from 'vitest';
import { parseHomeList } from './home-list';

describe('a pasted list of homes', () => {
  it('reads a typed line with two tenants and a spreadsheet row with the owner named', () => {
    const pasted = [
      '14 Test Road, Beeston, Nottingham, NG9 2AB, Sam Example, 07700 900123, Alex Example 07700 900124',
      '',
      '2 Sample Street\tDerby\tde1 1aa\towner: Jo Example',
    ].join('\r\n');
    expect(parseHomeList(pasted)).toMatchObject([
      {
        line: 1,
        address: { line1: '14 Test Road', line2: 'Beeston', town: 'Nottingham', postcode: 'NG9 2AB' },
        ownerName: null,
        tenants: [
          { name: 'Sam Example', phone: '07700 900123' },
          { name: 'Alex Example', phone: '07700 900124' },
        ],
      },
      {
        line: 3,
        address: { line1: '2 Sample Street', town: 'Derby', postcode: 'DE1 1AA' },
        ownerName: 'Jo Example',
        tenants: [],
      },
    ]);
  });

  it('names what is wrong with a line instead of guessing', () => {
    const pasted = [
      '14 Test Road, Nottingham, Sam Example, 07700 900123',
      '14 Test Road, NG9 2AB',
      '14 Test Road, Nottingham, NG9 2AB, 07700 900123',
      '14 Test Road, Nottingham, NG9 2AB, Sam Example',
    ].join('\n');
    expect(parseHomeList(pasted)).toMatchObject([
      { line: 1, problem: 'address' },
      { line: 2, problem: 'address' },
      { line: 3, problem: 'tenant_name' },
      { line: 4, problem: 'tenant_phone' },
    ]);
  });
});

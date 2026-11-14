/**
 * What of a product's name may go to a web search: its product words as written, never anything
 * personal. The whole name is checked before any word is dropped, so trimming cannot hide an address.
 */
import { describe, expect, it } from 'vitest';
import { cleanProductQuery, productQueryWords } from './search-query';

describe('the words of a product name that are searched', () => {
  it('keeps the product words in order and as written, and drops a brand the list does not know', () => {
    expect(productQueryWords('Patiowell Outdoor Storage Lockable Backyard')).toBe(
      'Outdoor Storage Lockable Backyard',
    );
    expect(productQueryWords('Keter 8x6 apex garden shed')).toBe('apex garden shed');
    expect(productQueryWords('IKEA PAX 200cm')).toBe('IKEA PAX 200cm');
  });

  it.each([
    '12 Oak Lane house sign',
    '12-oak-lane-house-sign',
    'shed for NG7 4DW',
    'shed sam@example.invalid',
    'shed +447700900123',
  ])('searches nothing from a name with personal data in it: %s', (name) => {
    expect(productQueryWords(name)).toBe('');
  });

  it('builds a query the search route still treats as product words only', () => {
    const query = `${productQueryWords('Patiowell Outdoor Storage Lockable Backyard')} assembly or fitting instructions: time, people and fixings needed`;
    expect(cleanProductQuery(query)).toBe(true);
  });
});

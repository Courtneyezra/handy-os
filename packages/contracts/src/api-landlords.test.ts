// Intent: part 1 of the approved landlord-chat plan sends a landlord their page, so the link opens on
// the part their question was about and never anywhere outside their own pages.
import { describe, expect, it } from 'vitest';
import { landlordPageOf, landlordPagePath } from './api-landlords';

describe('the page a landlord link opens on', () => {
  const home = '00000000-0000-4000-8000-0000000000a1';

  it.each([
    [landlordPagePath('papers', home), `/my-homes/homes/${home}`],
    [landlordPagePath('plan', null), '/my-homes/plan'],
  ])('opens %s from a link naming it', (path, page) => {
    expect(landlordPageOf(`?to=${encodeURIComponent(path)}`)).toBe(page);
  });

  it.each(['', '?to=%2F%2Fexample.invalid', '?to=%2Fdesk', '?to=https%3A%2F%2Fexample.invalid%2Fmy-homes'])(
    'opens their first page for %j',
    (search) => {
      expect(landlordPageOf(search)).toBe('/my-homes');
    },
  );
});

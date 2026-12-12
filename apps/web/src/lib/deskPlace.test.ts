/**
 * Intent (the desk hub plan): each address a desk page used to have lands at the place on the one
 * screen that now does its work, so old links still arrive.
 */
import { describe, expect, it } from 'vitest';
import { deskPlace } from './deskPlace';

const HANDYMAN = '00000000-0000-4000-8000-000000000201';

describe('where a desk address stands', () => {
  it.each([
    ['/desk/brief', { view: 'cards', sheet: { kind: 'brief' } }],
    ['/desk/activity', { view: 'cards', activity: 'latest' }],
    ['/desk/jobs', { view: 'pipeline' }],
    ['/desk/quality', { view: 'cards', receipts: true }],
    ['/desk/item/abc', { view: 'cards', sheet: { kind: 'item', exceptionId: 'abc' } }],
    ['/desk/jobs/j1', { view: 'cards', sheet: { kind: 'job', jobId: 'j1' } }],
    ['/desk/email', { view: 'cards', activity: 'email' }],
    ['/desk/payouts', { view: 'cards', sheet: { kind: 'payments' } }],
    ['/desk/visits/v1', { view: 'cards', sheet: { kind: 'visit', visitId: 'v1' } }],
    ['/desk/offers', { view: 'cards', sheet: { kind: 'settings', page: 'offers' } }],
    ['/desk/knowledge', { view: 'cards', sheet: { kind: 'settings', page: 'knowledge' } }],
    ['/desk/erasure', { view: 'cards', sheet: { kind: 'settings', page: 'erasure' } }],
    ['/desk/homes/p1', { view: 'cards', sheet: { kind: 'home', propertyId: 'p1' } }],
    ['/desk/landlords', { view: 'landlords', landlordId: null }],
    ['/desk/landlords/l1', { view: 'landlords', landlordId: 'l1' }],
  ])('%s', (address, place) => {
    expect(deskPlace(address)).toEqual(place);
  });

  it('opens Team at the handyman for each of the four handymen addresses', () => {
    expect(deskPlace('/desk/handymen')).toEqual({ view: 'team', partyId: null, part: 'record' });
    expect(deskPlace('/desk/handymen/new')).toEqual({ view: 'team', partyId: null, part: 'new' });
    expect(deskPlace(`/desk/handymen/${HANDYMAN}`)).toEqual({
      view: 'team',
      partyId: HANDYMAN,
      part: 'details',
    });
    expect(deskPlace(`/desk/handymen/${HANDYMAN}/availability`)).toEqual({
      view: 'team',
      partyId: HANDYMAN,
      part: 'days',
    });
  });

  it('keeps the quote card and the views where they were', () => {
    expect(deskPlace('/desk')).toEqual({ view: 'cards' });
    expect(deskPlace('/desk/new-quote')).toEqual({ view: 'cards' });
    expect(deskPlace('/desk/jobs/j1/manual-quote')).toEqual({ view: 'cards' });
    expect(deskPlace('/desk/pipeline')).toEqual({ view: 'pipeline' });
    expect(deskPlace(`/desk/team/${HANDYMAN}`)).toEqual({ view: 'team', partyId: HANDYMAN, part: 'record' });
  });

  it('is not the place of a page that left the desk, or of any other address', () => {
    for (const address of [
      '/desk/feed',
      '/desk/quote-page',
      '/desk/cis-return',
      '/desk/config',
      '/founder',
      '/jobs/j1',
    ])
      expect(deskPlace(address)).toBeNull();
  });
});

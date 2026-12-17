import { describe, expect, it, vi } from 'vitest';
import { scrubProperties, trackPortal } from './analytics';
import { pageNameOf } from './page-name';

// HAO-203: PostHog events carry page names only, never ids or a quote's token.
describe('pageNameOf', () => {
  it('names a quote, enquiry and invitation page without their token', () => {
    expect(pageNameOf('/quote/aB3-x_9Zk2Lm0pQrStUvWx')).toBe('/quote/:token');
    expect(pageNameOf('/quote/aB3-x_9Zk2Lm0pQrStUvWx/')).toBe('/quote/:token');
    expect(pageNameOf('/enquire/0b9f3c1e-6a3d-4f55-9a58-2f9c1d2a7e10')).toBe('/enquire/:business');
    expect(pageNameOf('/join/abcdefghijklmnopqrstuvwxyz0123456789')).toBe('/join/:token');
  });
  it('keeps fixed routes and drops the id in the signed-in app', () => {
    expect(pageNameOf('/')).toBe('/');
    expect(pageNameOf('/desk/brief')).toBe('/desk/brief');
    expect(pageNameOf('/jobs/6f1c2d3e-0a1b-4c5d-8e9f-001122334455/quote')).toBe('/jobs/:id/quote');
    expect(pageNameOf('/jobs/12345')).toBe('/jobs/:id');
  });
});

describe('scrubProperties', () => {
  it('replaces every address PostHog adds with a page name and drops the query', () => {
    const out = scrubProperties({
      $current_url: 'https://my.handyservices.app/quote/aB3-x_9Zk2Lm0pQrStUvWx?pay=1#top',
      $pathname: '/quote/aB3-x_9Zk2Lm0pQrStUvWx',
      $referrer: 'https://handyservices.app/derby?utm=x',
      page_name: '/quote/:token',
    });
    expect(out).toEqual({
      $current_url: 'https://my.handyservices.app/quote/:token',
      $pathname: '/quote/:token',
      $referrer: 'https://handyservices.app/derby',
      page_name: '/quote/:token',
    });
  });
  it('removes the recap link credential from analytics addresses (HAO-568)', () => {
    const token = 'A'.repeat(44);
    expect(
      scrubProperties({
        $current_url: `https://app.example.invalid/landlord-recap/${token}`,
        $pathname: `/landlord-recap/${token}`,
      }),
    ).toEqual({
      $current_url: 'https://app.example.invalid/landlord-recap/:token',
      $pathname: '/landlord-recap/:token',
    });
  });
  it('drops an address it cannot read', () => {
    expect(scrubProperties({ $referrer: 'not a url', $browser: 'Safari' })).toEqual({ $browser: 'Safari' });
  });
});

// Counting joins and visits is for the live app only: no key in the build, no event.
describe('trackPortal', () => {
  it('sends nothing where the build holds no PostHog key', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(import.meta.env.VITE_POSTHOG_KEY).toBeFalsy();
    expect(trackPortal('portal_joined')).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('names a homeowner’s private link without its token', () => {
    expect(pageNameOf(`/landlord/${'A'.repeat(44)}`)).toBe('/landlord/:token');
  });
});

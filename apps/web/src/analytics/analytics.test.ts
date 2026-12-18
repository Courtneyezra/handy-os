import { describe, expect, it, vi } from 'vitest';
import { scrubProperties } from './analytics';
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

// Counting joins and visits is for the live app only: no key in the build, no event. The SDK is a stand-in
// that records what the app asks it, so the test sees what would leave the page.
describe('trackPortal', () => {
  const fake = { init: vi.fn(), capture: vi.fn() };
  async function app(key: string) {
    vi.resetModules();
    fake.init.mockClear();
    fake.capture.mockClear();
    vi.stubEnv('VITE_POSTHOG_KEY', key);
    vi.doMock('posthog-js', () => ({ default: fake }));
    const analytics = await import('./analytics');
    analytics.initAnalytics();
    analytics.trackPortal('portal_joined');
    analytics.trackPortal('portal_visit');
    analytics.trackPortal('portal_book_again');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it('sends nothing, and loads no SDK, where the build holds no key', async () => {
    await app('');
    expect(fake.init).not.toHaveBeenCalled();
    expect(fake.capture).not.toHaveBeenCalled();
  });

  it('sends each count as a bare event name where the build holds the live key', async () => {
    await app('phc_live_test_only');
    expect(fake.init).toHaveBeenCalledWith(
      'phc_live_test_only',
      expect.objectContaining({ respect_dnt: true, autocapture: false }),
    );
    expect(fake.capture.mock.calls).toEqual([['portal_joined'], ['portal_visit'], ['portal_book_again']]);
  });

  it('names a homeowner’s private link without its token', () => {
    expect(pageNameOf(`/handy-home/${'A'.repeat(44)}`)).toBe('/handy-home/:token');
    expect(pageNameOf('/handy-home')).toBe('/handy-home');
  });
});

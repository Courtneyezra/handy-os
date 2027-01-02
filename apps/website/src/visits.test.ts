// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/quote/TOKEN-abc123?utm_source=mail&gclid=g1#frag"}
/**
 * HAO-2160 engineering calls: the website sends a page view from an allowlist with one request of its own,
 * no library, queue or retry, and reads the visitor's choice again right before the request leaves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { count, out, pageview } from './visits';

const HOST = 'https://eu.i.posthog.com';
const sent: { url: string; init: RequestInit }[] = [];

beforeEach(() => {
  sent.length = 0;
  sessionStorage.clear();
  document.head.innerHTML = '<link rel="canonical" href="https://invented.example.com/boiler-repair/leeds">';
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/';
  Object.defineProperty(document, 'referrer', {
    value: 'https://search.example.invalid/results/q?email=x#frag',
    configurable: true,
  });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Promise.resolve(new Response('{}'));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
});

describe('the page view', () => {
  it('is built from the page’s own address and the referring site, with no campaign, entry address or typed address', () => {
    const view = pageview('phc_invented') as { properties: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    expect(view).toMatchObject({ api_key: 'phc_invented', event: '$pageview' });
    expect(view.properties).toEqual({
      $host: 'invented.example.com',
      $pathname: '/boiler-repair/leeds',
      $current_url: 'https://invented.example.com/boiler-repair/leeds',
      $referrer: 'https://search.example.invalid',
      $session_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      $process_person_profile: false,
      $lib: 'handy-website',
    });
    expect(JSON.stringify(view)).not.toMatch(/TOKEN|utm_source|gclid|frag|email=/);
  });

  it('is counted under one fixed path when the page declares none, and under /404 on the not-found page', () => {
    document.head.innerHTML = '';
    expect(pageview('k').properties).toMatchObject({ $pathname: '/other' });
    document.head.innerHTML = '<link rel="canonical" href="https://invented.example.com/404">';
    expect(pageview('k').properties).toMatchObject({ $pathname: '/404' });
  });

  it('keeps one identifier while the tab is open, and the version of a tested page', () => {
    document.head.insertAdjacentHTML(
      'beforeend',
      '<meta name="hs-page-version" content="service-price-first">',
    );
    const first = pageview('k').properties as Record<string, unknown>;
    const second = pageview('k').properties as Record<string, unknown>;
    expect(second.$session_id).toBe(first.$session_id);
    expect(first.page_test_version).toBe('service-price-first');
  });
});

describe('sending it', () => {
  it('sends one request to the EU capture address, and nothing else', () => {
    count('phc_invented', HOST);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://eu.i.posthog.com/e/');
    expect(sent[0]!.init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
  });

  it.each([
    ['the cookie', () => (document.cookie = 'hs_visits_off=1; Path=/')],
    ['the old local-storage choice', () => localStorage.setItem('hs_visits_off', '1')],
    [
      'Global Privacy Control',
      () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }),
    ],
  ])('sends nothing when %s says stop', (_name, stop) => {
    stop();
    expect(out()).toBe(true);
    count('phc_invented', HOST);
    expect(sent).toEqual([]);
  });

  it('reads the choice again just before the request leaves, so a stop made while it was built wins', () => {
    const stringify = JSON.stringify;
    vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
      document.cookie = 'hs_visits_off=1; Path=/';
      return stringify(value, ...(rest as []));
    });
    count('phc_invented', HOST);
    expect(sent).toEqual([]);
    vi.restoreAllMocks();
  });

  it('does not try a failed request again', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    vi.stubGlobal('fetch', () => {
      attempts += 1;
      return Promise.reject(new TypeError('network down'));
    });
    count('phc_invented', HOST);
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    expect(attempts).toBe(1);
  });
});

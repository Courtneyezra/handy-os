/// <reference lib="dom" />
// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/quote/TOKEN-abc123?utm_source=mail&gclid=g1#frag"}
/**
 * HAO-2160 engineering calls: the website sends a page view from an allowlist with one request of its own,
 * no library, queue or retry, and reads the visitor's choice again right before the request leaves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { count, out, pageview, uuidV7 } from './visits';

const HOST = 'https://eu.i.posthog.com';
const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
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
      $session_id: expect.stringMatching(V7),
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

describe('the visit number', () => {
  // PostHog's session contract: a UUID version 7, whose first 48 bits are the time in milliseconds.
  it('is a UUID version 7 carrying the time it was made', () => {
    const at = Date.UTC(2027, 0, 1, 12, 30, 15, 123);
    const id = uuidV7(at);
    expect(id).toMatch(V7);
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(at);
  });

  // The boundaries are written out in minutes and hours, so a change to the code's own constants shows here.
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);

  it('is kept just under 30 idle minutes and renewed at 30, in session storage and no cookie', () => {
    const first = pageview('k', T0).distinct_id;
    expect(pageview('k', T0 + 30 * MINUTE - 1).distinct_id).toBe(first);
    const renewed = pageview('k', T0 + 30 * MINUTE - 1 + 30 * MINUTE).distinct_id;
    expect(renewed).not.toBe(first);
    expect(renewed).toMatch(V7);
    expect(document.cookie).toBe('');
  });

  it('is kept by activity every 20 minutes up to 24 hours, and renewed at 24 hours', () => {
    const first = pageview('k', T0).distinct_id;
    for (let at = T0 + 20 * MINUTE; at < T0 + 24 * HOUR; at += 20 * MINUTE)
      expect(pageview('k', at).distinct_id, `at ${(at - T0) / MINUTE} minutes`).toBe(first);
    expect(pageview('k', T0 + 24 * HOUR).distinct_id).not.toBe(first);
  });
});

describe('a script that arrives after the visitor stopped', () => {
  it.each([
    ['the cookie', () => (document.cookie = 'hs_visits_off=1; Path=/')],
    ['the old local-storage choice', () => localStorage.setItem('hs_visits_off', '1')],
    [
      'Global Privacy Control',
      () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }),
    ],
    [
      'Do Not Track',
      () => Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true }),
    ],
  ])('writes nothing to storage and sends nothing when %s says stop', (_name, stop) => {
    stop();
    count('phc_invented', HOST);
    expect(sessionStorage.length).toBe(0);
    expect(sent).toEqual([]);
  });
});

describe('sending it', () => {
  it('sends one request to the EU capture address, and nothing else', () => {
    count('phc_invented', HOST);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://eu.i.posthog.com/e/');
    expect(sent[0]!.init).toMatchObject({
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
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

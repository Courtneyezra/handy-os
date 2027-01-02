// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/privacy"}
/**
 * HAO-2145 part 1: the website counts page views into PostHog Cloud EU through its own bundled script,
 * and the visitor's one choice (a cookie, or a browser signal) stops it at load and again at each send.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyticsFooter, analyticsHead } from './analytics';
import { readSiteConfig, useSiteConfig } from './config';
import { renderPrivacy } from './pages/privacy';
import { beforeSend } from './visits';
import type { CaptureResult } from 'posthog-js';

const ENV = {
  WEBSITE_ADDRESS: 'invented.example.com',
  SITE_ADDRESS: 'my.invented.example.com',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
  WEBSITE_INDEXABLE: 'true',
};

const run = (html: string) => {
  const match = /<script>([\s\S]*)<\/script>/.exec(html)!;
  new Function(match[1]!)();
};
const clearCookie = () => {
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/';
};

beforeEach(() => {
  useSiteConfig(readSiteConfig(ENV));
  localStorage.clear();
  document.body.innerHTML = '<script></script>';
  clearCookie();
  delete (window as { hsVisits?: unknown }).hsVisits;
  document.head.innerHTML = '';
});
afterEach(() => {
  useSiteConfig(null);
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
});

describe('where the website counts', () => {
  it('sends to PostHog Cloud EU in Frankfurt unless told otherwise', () => {
    expect(readSiteConfig(ENV).posthogHost).toBe('https://eu.i.posthog.com');
    expect(analyticsHead()).toContain('"host":"https://eu.i.posthog.com"');
  });
});

describe('Stop counting my visits', () => {
  it('sets the cookie, then clears it on Count my visits again', () => {
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    const button = document.querySelector<HTMLButtonElement>('.visit-toggle')!;
    expect(button.textContent).toBe('Stop counting my visits');
    button.click();
    expect(document.cookie).toContain('hs_visits_off=1');
    expect(button.textContent).toBe('Count my visits again');
    button.click();
    expect(document.cookie).not.toContain('hs_visits_off');
    expect(button.textContent).toBe('Stop counting my visits');
  });

  // HAO-2160: the privacy page's own switch and the footer's both work, because one script serves every switch.
  it('works from the switch on the privacy page as well as the footer, and both show the one state', () => {
    const page = renderPrivacy();
    const body = new DOMParser().parseFromString(page, 'text/html').body;
    document.body.innerHTML = body.innerHTML.replace(/<script[\s\S]*?<\/script>/g, '');
    expect(page).toContain('id="counting"');
    const toggles = [...document.querySelectorAll<HTMLButtonElement>('.visit-toggle')];
    expect(toggles).toHaveLength(2);
    for (const script of body.querySelectorAll('script'))
      if (script.textContent?.includes('visit-toggle')) new Function(script.textContent)();
    toggles[0]!.click();
    expect(document.cookie).toContain('hs_visits_off=1');
    expect(toggles.map((t) => t.textContent)).toEqual(['Count my visits again', 'Count my visits again']);
    toggles[1]!.click();
    expect(document.cookie).not.toContain('hs_visits_off');
    expect(toggles.map((t) => t.textContent)).toEqual(['Stop counting my visits', 'Stop counting my visits']);
  });

  it('stops the next page view when the choice is made after the page loaded', () => {
    const view = () => beforeSend({ event: '$pageview', properties: {} } as unknown as CaptureResult);
    expect(view()).not.toBeNull();
    document.cookie = 'hs_visits_off=1; Path=/';
    expect(view()).toBeNull();
  });

  // HAO-2160: a page view is rebuilt from an allowlist, so nothing the visitor arrived with can leave.
  it('builds each page view afresh: the page declares its address and no campaign, entry address or set-once field leaves', () => {
    document.head.innerHTML =
      '<link rel="canonical" href="https://invented.example.com/boiler-repair/leeds">';
    Object.defineProperty(document, 'referrer', {
      value: 'https://search.example.invalid/results/q?email=x#frag',
      configurable: true,
    });
    const send = (event: string, properties: Record<string, unknown>, rest: object = {}) =>
      beforeSend({ event, properties, ...rest } as unknown as CaptureResult);
    expect(send('$autocapture', {})).toBeNull();
    expect(send('landing_view', {})).toBeNull();
    expect(send('$pageleave', {})).toBeNull();
    const kept = send(
      '$pageview',
      {
        token: 'phc_invented',
        distinct_id: 'id-1',
        $session_id: 's-1',
        $browser: 'Chrome',
        $current_url: 'https://invented.example.com/a?email=x#top',
        $pathname: '/a',
        $session_entry_url: 'https://invented.example.com/b?q=1',
        $session_entry_pathname: '/b',
        $session_entry_referrer: 'https://x.example.invalid/?t=1',
        $prev_pageview_pathname: '/c',
        $referrer: 'https://x.example.invalid/p?t=1',
        utm_source: 'mail',
        gclid: 'g1',
        title: 'Invented | page',
        email: 'x@example.invalid',
      },
      { $set_once: { $initial_utm_source: 'mail' }, $set: { a: 1 }, uuid: 'u-1' },
    )!;
    expect(kept).toEqual({
      uuid: 'u-1',
      event: '$pageview',
      properties: {
        token: 'phc_invented',
        distinct_id: 'id-1',
        $session_id: 's-1',
        $browser: 'Chrome',
        $host: 'invented.example.com',
        $pathname: '/boiler-repair/leeds',
        $current_url: 'https://invented.example.com/boiler-repair/leeds',
        $referrer: 'https://search.example.invalid',
      },
    });
  });

  it('sends one fixed path from a page that declares none, and the fixed error path from the not-found page', () => {
    const view = () => beforeSend({ event: '$pageview', properties: {} } as unknown as CaptureResult)!;
    expect(view().properties.$pathname).toBe('/other');
    document.head.innerHTML = `<link rel="canonical" href="${new URL('/404', location.origin)}">`;
    expect(view().properties.$pathname).toBe('/404');
  });

  it('calls the library opt-out when Stop is pressed and its opt-in when counting comes back', () => {
    const calls: string[] = [];
    (window as unknown as { hsVisits: object }).hsVisits = {
      optOut: () => calls.push('out'),
      optIn: () => calls.push('in'),
    };
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    const button = document.querySelector<HTMLButtonElement>('.visit-toggle')!;
    button.click();
    button.click();
    expect(calls).toEqual(['out', 'in']);
  });

  it('stops a page view for a browser signal even with no cookie', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    expect(beforeSend({ event: '$pageview', properties: {} } as unknown as CaptureResult)).toBeNull();
  });

  it('disables the switch and says why under a browser signal', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    const button = document.querySelector<HTMLButtonElement>('.visit-toggle')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Your browser setting is stopping counting');
  });
});

describe('the page loads nothing for a visitor who is out', () => {
  it('loads the counter for a visitor with no choice and no signal', () => {
    run(analyticsHead());
    expect((window as { hsVisits?: unknown }).hsVisits).toEqual({
      key: 'phc_invented',
      host: 'https://eu.i.posthog.com',
    });
    expect(document.head.querySelector('script[src^="/assets/visits"]')).not.toBeNull();
  });
  it.each([
    [
      'chose to stop on a customer page, which left only the cookie',
      () => (document.cookie = 'hs_visits_off=1; Path=/'),
    ],
    [
      'sends Do Not Track',
      () => Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true }),
    ],
    [
      'sends Global Privacy Control',
      () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }),
    ],
  ])('when the visitor %s', (_name, out) => {
    out();
    run(analyticsHead());
    expect((window as { hsVisits?: unknown }).hsVisits).toBeUndefined();
    expect(document.head.querySelector('script[src^="/assets/visits"]')).toBeNull();
  });
});

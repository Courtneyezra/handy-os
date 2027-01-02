/// <reference lib="dom" />
// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/privacy"}
/**
 * HAO-2145 part 1: the website counts page views into PostHog Cloud EU through its own bundled script,
 * and the visitor's one choice (a cookie, or a browser signal) stops it at load and again at each send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsFooter, analyticsHead } from './analytics';
import { readSiteConfig, useSiteConfig } from './config';
import { renderPrivacy } from './pages/privacy';
import { count } from './visits';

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

const sent: string[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal('fetch', (url: string) => {
    sent.push(url);
    return Promise.resolve(new Response('{}'));
  });
  useSiteConfig(readSiteConfig(ENV));
  localStorage.clear();
  document.body.innerHTML = '<script></script>';
  clearCookie();
  delete (window as { hsVisits?: unknown }).hsVisits;
  document.head.innerHTML = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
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

  it('writes the choice to the cookie and to local storage, and either one alone counts as out', () => {
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    document.querySelector<HTMLButtonElement>('.visit-toggle')!.click();
    expect(document.cookie).toContain('hs_visits_off=1');
    expect(localStorage.getItem('hs_visits_off')).toBe('1');
    clearCookie();
    count('phc_invented', 'https://eu.i.posthog.com');
    expect(sent).toEqual([]);
  });

  it('still stops counting when the browser refuses the cookie', () => {
    const write = vi.spyOn(document, 'cookie', 'set').mockImplementation(() => undefined);
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    document.querySelector<HTMLButtonElement>('.visit-toggle')!.click();
    write.mockRestore();
    expect(document.cookie).not.toContain('hs_visits_off');
    count('phc_invented', 'https://eu.i.posthog.com');
    expect(sent).toEqual([]);
  });

  it('removes the tab\u2019s visit number when counting is stopped', () => {
    sessionStorage.setItem('hs_visit_id', '{"id":"x","at":1}');
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    document.querySelector<HTMLButtonElement>('.visit-toggle')!.click();
    expect(sessionStorage.getItem('hs_visit_id')).toBeNull();
  });

  it('removes the old website\u2019s local-storage copy of the choice only when counting comes back', () => {
    localStorage.setItem('hs_visits_off', '1');
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    const button = document.querySelector<HTMLButtonElement>('.visit-toggle')!;
    expect(button.textContent).toBe('Count my visits again');
    button.click();
    expect(localStorage.getItem('hs_visits_off')).toBeNull();
    expect(button.textContent).toBe('Stop counting my visits');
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
      'chose to stop on the old website, which left only local storage',
      () => localStorage.setItem('hs_visits_off', '1'),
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

// HAO-2160: a choice the old website kept in local storage becomes the cookie, and the visitor stays out.
it('writes the old local-storage choice as the cookie, drops the old copy and loads nothing', () => {
  localStorage.setItem('hs_visits_off', '1');
  run(analyticsHead());
  expect(document.cookie).toContain('hs_visits_off=1');
  expect(localStorage.getItem('hs_visits_off')).toBeNull();
  expect((window as { hsVisits?: unknown }).hsVisits).toBeUndefined();
  expect(document.head.querySelector('script[src^="/assets/visits"]')).toBeNull();
});

// HAO-2160: the public page names what the register lists, and says no cookie is used for counting.
it('names the connection data and the tab’s visit identifier, and says no cookie is used for counting', () => {
  const text = new DOMParser().parseFromString(renderPrivacy(), 'text/html').body.textContent ?? '';
  expect(text).toContain('No cookie is used for counting');
  expect(text).toContain('IP address');
  expect(text).toContain('browser details');
  expect(text).toContain('approximate location');
  expect(text).toContain('random visit number');
  expect(text).toContain('only while your tab is open');
});

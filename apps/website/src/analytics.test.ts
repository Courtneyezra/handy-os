// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/privacy"}
/**
 * HAO-2145 part 1: the website counts into PostHog Cloud EU, and "Stop counting my visits" also sets a
 * cookie on the parent domain that the quote page and the other customer pages read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyticsFooter, analyticsHead, sharedParentDomain } from './analytics';
import { readSiteConfig, useSiteConfig } from './config';
import { renderPrivacy } from './pages/privacy';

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
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/; Domain=invented.example.com';
};

beforeEach(() => {
  useSiteConfig(readSiteConfig(ENV));
  localStorage.clear();
  clearCookie();
  delete (window as { posthog?: unknown }).posthog;
});
afterEach(() => {
  useSiteConfig(null);
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
});

describe('where the website counts', () => {
  it('sends to PostHog Cloud EU in Frankfurt unless told otherwise', () => {
    expect(readSiteConfig(ENV).posthogHost).toBe('https://eu.i.posthog.com');
    expect(analyticsHead()).toContain('"api_host":"https://eu.i.posthog.com"');
  });
});

describe('the parent domain of the opt-out cookie', () => {
  it('is the labels the website and the app share', () => {
    expect(sharedParentDomain('handyservices.app', 'my.handyservices.app')).toBe('handyservices.app');
    expect(sharedParentDomain('www.handyservices.app', 'my.handyservices.app')).toBe('handyservices.app');
  });
  it('is nothing when they share only a top-level label', () => {
    expect(sharedParentDomain('site.example.invalid', 'app.other.invalid')).toBeNull();
  });
});

describe('Stop counting my visits', () => {
  it('sets a cookie the customer pages read, then clears it on Count my visits again', () => {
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

  it('carries a choice an earlier version kept only in this browser into the cookie', () => {
    localStorage.setItem('hs_visits_off', '1');
    document.body.innerHTML = analyticsFooter();
    run(analyticsFooter());
    expect(document.cookie).toContain('hs_visits_off=1');
  });

  it('stops PostHog at the next event when the choice is made after the page loaded', () => {
    run(analyticsHead());
    const [, config] = (
      window as unknown as { posthog: { _i: [string, { before_send: (e: object) => unknown }][] } }
    ).posthog._i[0]!;
    expect(config.before_send({ properties: {} })).not.toBeNull();
    document.cookie = 'hs_visits_off=1; Path=/';
    expect(config.before_send({ properties: {} })).toBeNull();
  });
});

describe('the page loads nothing for a visitor who is out', () => {
  it('counts a visitor with no choice and no signal', () => {
    run(analyticsHead());
    expect((window as { posthog?: unknown }).posthog).toBeDefined();
  });
  it.each([
    [
      'chose to stop on a customer page, which left only the cookie',
      () => (document.cookie = 'hs_visits_off=1; Path=/'),
    ],
    [
      'sends Global Privacy Control',
      () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }),
    ],
  ])('when the visitor %s', (_name, out) => {
    out();
    run(analyticsHead());
    expect((window as { posthog?: unknown }).posthog).toBeUndefined();
  });
});

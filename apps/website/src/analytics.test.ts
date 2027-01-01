// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/privacy"}
/**
 * HAO-2145 part 1: the website counts into PostHog Cloud EU, and "Stop counting my visits" also sets a
 * cookie on the parent domain that the quote page and the other customer pages read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyticsFooter, analyticsHead, sharedParentDomain } from './analytics';
import { readSiteConfig, useSiteConfig } from './config';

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
    const button = document.getElementById('visit-toggle')!;
    expect(button.textContent).toBe('Stop counting my visits');
    button.click();
    expect(document.cookie).toContain('hs_visits_off=1');
    expect(localStorage.getItem('hs_visits_off')).toBe('1');
    expect(button.textContent).toBe('Count my visits again');
    button.click();
    expect(document.cookie).not.toContain('hs_visits_off');
    expect(button.textContent).toBe('Stop counting my visits');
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

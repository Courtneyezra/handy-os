// @vitest-environment jsdom
/**
 * The head script that keeps the first touch and adds the reference to a WhatsApp button, played
 * in a browser against the reader the intake uses, and PostHog's live-only rule.
 */
import { splitTouchRef } from '@handy-os/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyticsHead } from '../analytics';
import { readSiteConfig, useSiteConfig } from '../config';
import { touchHead, TOUCH_KEY } from '../touch';

const script = touchHead()
  .replace(/^\s*<script>/, '')
  .replace(/<\/script>$/, '');
// One page load is one run of the script, so a listener a run adds goes when the next page loads.
const listeners: EventListener[] = [];
const run = (url: string) => {
  for (const listener of listeners.splice(0)) document.removeEventListener('click', listener, true);
  window.history.replaceState({}, '', url);
  const add = document.addEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListener, capture?: boolean) => {
    listeners.push(listener);
    add(type, listener, capture);
  }) as typeof document.addEventListener;
  try {
    new Function(script)();
  } finally {
    document.addEventListener = add;
  }
};

beforeEach(() => {
  localStorage.clear();
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/';
  document.body.innerHTML =
    '<a id="wa" href="https://wa.me/447700900123?text=Hi%2C%20a%20question">WhatsApp</a>' +
    '<a id="bare" href="https://wa.me/447700900123">WhatsApp</a><a id="other" href="https://example.invalid/x">x</a>';
});
afterEach(() => window.history.replaceState({}, '', '/'));

const press = (id: string) => {
  const link = document.getElementById(id) as HTMLAnchorElement;
  link.addEventListener('click', (event) => event.preventDefault(), { once: true });
  link.click();
  return link.href;
};

describe('the first touch script', () => {
  it('keeps the first page and takes the campaign tags from a later page that carries them', () => {
    run('/Boiler-Repair/Leeds/');
    run('/?service=boiler-repair&utm_source=seo&utm_medium=organic&utm_campaign=boiler-repair-leeds');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!)).toEqual({
      page: '/boiler-repair/leeds',
      source: 'seo',
      medium: 'organic',
      campaign: 'boiler-repair-leeds',
    });
    run('/?utm_campaign=other');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!).campaign).toBe('boiler-repair-leeds');
  });

  it('adds a reference the intake reads and removes, and leaves other links alone', () => {
    run('/boiler-repair/leeds?utm_source=seo&utm_campaign=leeds');
    const href = new URL(press('wa'));
    const text = href.searchParams.get('text')!;
    expect(splitTouchRef(text)).toEqual({
      body: 'Hi, a question',
      touch: { page: '/boiler-repair/leeds', source: 'seo', campaign: 'leeds' },
    });
    expect(splitTouchRef(new URL(press('bare')).searchParams.get('text')!).touch).toMatchObject({
      page: '/boiler-repair/leeds',
    });
    expect(press('other')).toBe('https://example.invalid/x');
    // A second press does not add a second reference.
    expect(new URL(press('wa')).searchParams.get('text')).toBe(text);
  });

  it('keeps nothing and adds nothing for a visitor who opted out of visit counting', () => {
    document.cookie = 'hs_visits_off=1; Path=/';
    run('/boiler-repair/leeds?utm_campaign=leeds');
    expect(localStorage.getItem(TOUCH_KEY)).toBeNull();
    expect(press('wa')).toBe('https://wa.me/447700900123?text=Hi%2C%20a%20question');
  });

  it('drops a forged tag and an address that is not a plain page', () => {
    run('/a.b?utm_source=%3Cb%3E&utm_campaign=x');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!)).toEqual({ campaign: 'x' });
  });
});

describe('the version of a tested page', () => {
  const tag = (content: string) => {
    document.head.innerHTML = `<meta name="hs-page-version" content="${content}">`;
  };
  afterEach(() => {
    document.head.innerHTML = '';
  });

  it('keeps the version the first page was served as, and the reference carries it to the intake', () => {
    tag('home-price-first');
    run('/?utm_campaign=spring');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!)).toEqual({
      page: '/',
      campaign: 'spring',
      version: 'home-price-first',
    });
    tag('city-standard');
    run('/nottingham');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!).version).toBe('home-price-first');
    const text = new URL(press('wa')).searchParams.get('text')!;
    expect(text).toContain('(ref _.-.-.spring.home-price-first)');
    expect(splitTouchRef(text)).toEqual({
      body: 'Hi, a question',
      touch: { page: '/', campaign: 'spring', version: 'home-price-first' },
    });
  });

  it('keeps no version for a first page that was not part of a test, or a tag that is not a version', () => {
    tag('');
    run('/privacy');
    tag('home-price-first');
    run('/');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!)).toEqual({ page: '/privacy' });
    localStorage.clear();
    tag('home-<b>');
    run('/');
    expect(JSON.parse(localStorage.getItem(TOUCH_KEY)!)).toEqual({ page: '/' });
  });

  it('keeps nothing for a visitor who asked not to be counted', () => {
    tag('home-price-first');
    document.cookie = 'hs_visits_off=1; Path=/';
    run('/');
    expect(localStorage.getItem(TOUCH_KEY)).toBeNull();
  });
});

describe('visit counting', () => {
  const env = (indexable: string) => ({
    WEBSITE_ADDRESS: 'invented.example.com',
    SITE_ADDRESS: 'app.invented.example.com',
    WEBSITE_BRAND_NAME: 'Invented Handy Co',
    WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
    WEBSITE_MAIN_NUMBER: '+447700900123',
    WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
    WEBSITE_POSTHOG_KEY: 'phc_invented',
    WEBSITE_INDEXABLE: indexable,
  });
  afterEach(() => useSiteConfig(null));

  it('adds the version of the page to every event PostHog sends, and nothing for a page that has none', () => {
    useSiteConfig(readSiteConfig(env('true')));
    document.body.innerHTML = '<script></script>';
    document.head.innerHTML = '<meta name="hs-page-version" content="service-price-first">';
    new Function(
      analyticsHead()
        .replace(/^\s*<script>/, '')
        .replace(/<\/script>$/, ''),
    )();
    const [, config] = (
      window as unknown as {
        posthog: { _i: [string, { before_send: (e: { properties: Record<string, string> }) => unknown }][] };
      }
    ).posthog._i[0]!;
    expect(config.before_send({ properties: {} })).toEqual({
      properties: { page_test_version: 'service-price-first' },
    });
    document.head.innerHTML = '';
    expect(config.before_send({ properties: {} })).toEqual({ properties: {} });
    delete (window as { posthog?: unknown }).posthog;
  });

  it('loads PostHog on the live site and never on a staging build that was given its key', () => {
    useSiteConfig(readSiteConfig(env('true')));
    expect(analyticsHead()).toContain('posthog.init');
    useSiteConfig(readSiteConfig(env('false')));
    expect(analyticsHead()).toBe('');
  });
});

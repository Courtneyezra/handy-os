// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://my.invented.example.com/quote/aB3-x_9Zk2Lm0pQrStUvWx?pay=1#top"}
/**
 * HAO-2160: what PostHog's own library puts on an event, read as it leaves. The library is the real one
 * (its events are caught just before they would be sent, after the app's own scrubbing), so an address
 * it adds that the scrubbing misses shows here.
 */
import posthog from 'posthog-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beforeSend, posthogConfig, setCountingOff } from './analytics';

const TOKEN = 'aB3-x_9Zk2Lm0pQrStUvWx';
const sent: { event: string; properties: Record<string, unknown> }[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubEnv('VITE_ANALYTICS_LIVE', 'true');
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/';
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/; Domain=invented.example.com';
  posthog.init('phc_invented', {
    ...posthogConfig(undefined),
    before_send: [
      beforeSend,
      (event) => {
        if (event) sent.push(event as never);
        return null;
      },
    ],
  });
});

describe('the events the real PostHog library builds', () => {
  it('carry the quote token nowhere, session entry address included', () => {
    posthog.capture('$pageview', { page_name: '/quote/:token' });
    posthog.capture('$pageview', { page_name: '/quote/:token' });
    expect(sent).toHaveLength(2);
    const text = JSON.stringify(sent);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('pay=1');
    expect(text).not.toContain('#top');
    const { properties } = sent[1]!;
    expect(properties.$current_url).toBe('https://my.invented.example.com/quote/:token');
    expect(properties.$session_entry_url).toBe('https://my.invented.example.com/quote/:token');
    expect(properties.$session_entry_pathname).toBe('/quote/:token');
    expect(properties.$prev_pageview_pathname).toBe('/quote/:token');
    expect(properties).not.toHaveProperty('title');
  });
});

describe('one opt-out state for the cookie and the library', () => {
  it('stops the next event when the cookie is set, and counts again when it is cleared, with no reload', () => {
    posthog.capture('$pageview');
    expect(sent).toHaveLength(1);
    setCountingOff(true);
    posthog.capture('$pageview');
    expect(sent).toHaveLength(1);
    setCountingOff(false);
    posthog.capture('$pageview');
    expect(sent).toHaveLength(2);
  });

  it('honours a cookie the website set', () => {
    document.cookie = 'hs_visits_off=1; Path=/; Domain=invented.example.com';
    posthog.capture('$pageview');
    expect(sent).toHaveLength(0);
  });
});

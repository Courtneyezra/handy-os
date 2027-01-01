// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://invented.example.com/boiler-repair/leeds?utm_source=seo&email=x%40example.invalid#top"}
/**
 * HAO-2160 engineering call: the website counts visits and sends nothing else. The library is the real
 * posthog-js (the version the page's loader fetches), started with the settings the page gives it; every
 * request it makes is recorded, and only event capture may leave.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { posthogSettings } from './analytics';

const requests: string[] = [];
const record = (input: unknown) => {
  requests.push(
    String(typeof input === 'object' && input && 'url' in input ? (input as Request).url : input),
  );
};

beforeEach(() => {
  requests.length = 0;
  const fake = (input: unknown) => {
    record(input);
    return Promise.resolve(new Response('{}', { status: 200 }));
  };
  vi.stubGlobal('fetch', fake);
  window.fetch = fake as typeof fetch;
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      status = 200;
      responseText = '{}';
      open(_method: string, url: string) {
        record(url);
      }
      setRequestHeader() {}
      send() {}
      abort() {}
    },
  );
  navigator.sendBeacon = (url: string | URL) => {
    record(url);
    return true;
  };
  const append = document.head.appendChild.bind(document.head);
  document.head.appendChild = ((node: Node) => {
    if (node instanceof HTMLScriptElement && node.src) record(node.src);
    return append(node) as never;
  }) as typeof document.head.appendChild;
});
afterEach(() => vi.unstubAllGlobals());

describe('what the website lets PostHog send', () => {
  it('sends event capture only: no flags, remote config, surveys, recordings or script loads', async () => {
    // Loaded after the stand-in transports are in place: the library takes its transport when it loads.
    vi.resetModules();
    const { default: posthog } = await import('posthog-js');
    const seen: Record<string, unknown>[] = [];
    posthog.init('phc_invented', {
      ...posthogSettings('https://eu.i.posthog.com'),
      before_send: (event) => {
        if (event) seen.push(event.properties);
        return event;
      },
    });
    posthog.capture('$pageview');
    posthog.capture('$autocapture');
    posthog.capture('$pageleave');
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(requests.length).toBeGreaterThan(0);
    for (const url of requests) {
      const { host, pathname } = new URL(url);
      expect(host, url).toBe('eu.i.posthog.com');
      expect(pathname, url).toMatch(/^\/(e|i\/v0\/e)\/?$/);
    }
  }, 15000);
});

// Test helper: starts the real PostHog SDK in a browser stand-in and reports whether the named event left it.
import { vi } from 'vitest';

/** Whether the Book again count itself left the page: a posted batch of events that names it. */
export async function bookAgainCountLeavesPage(doNotTrack: '1' | '0') {
  localStorage.clear();
  for (const cookie of document.cookie.split(';')) document.cookie = `${cookie.split('=')[0]}=; max-age=0`;
  delete (window as { posthog?: unknown }).posthog;
  vi.doUnmock('posthog-js');
  vi.resetModules();
  const bodies: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      if (init?.body !== undefined) bodies.push(String(init.body));
      return new Response(
        JSON.stringify({
          config: { enable_collect_everything: true },
          featureFlags: {},
          supportedCompression: [],
        }),
        { status: 200 },
      );
    }),
  );
  Object.defineProperty(window.navigator, 'doNotTrack', { value: doNotTrack, configurable: true });
  Object.defineProperty(window.navigator, 'sendBeacon', {
    value: (_url: string, data?: unknown) => (bodies.push(String(data)), true),
    configurable: true,
  });
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(() => {});
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(function (this: unknown, body) {
    bodies.push(typeof body === 'string' ? body : String(body));
  });
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_live_test_only');
  const analytics = await import('./analytics');
  analytics.initAnalytics();
  analytics.trackPortal('portal_book_again');
  // The SDK queues events and posts them in one batch about three seconds later.
  await new Promise((resolve) => setTimeout(resolve, 4500));
  return bodies.some((body) => body.includes('"event":"portal_book_again"'));
}

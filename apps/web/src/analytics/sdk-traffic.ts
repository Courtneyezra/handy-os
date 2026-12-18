// Test helper: starts the real PostHog SDK in a browser stand-in and reports whether an event left it.
import { vi } from 'vitest';

/** Whether an event left the page: PostHog posts events to its `/e/` ingestion path. */
export async function eventLeavesPage(doNotTrack: '1' | '0') {
  localStorage.clear();
  for (const cookie of document.cookie.split(';')) document.cookie = `${cookie.split('=')[0]}=; max-age=0`;
  delete (window as { posthog?: unknown }).posthog;
  vi.doUnmock('posthog-js');
  vi.resetModules();
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      urls.push(String(url));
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
    value: (url: string) => (urls.push(url), true),
    configurable: true,
  });
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(function (
    this: unknown,
    _method: string,
    url: string | URL,
  ) {
    urls.push(String(url));
  });
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_live_test_only');
  const analytics = await import('./analytics');
  analytics.initAnalytics();
  analytics.trackPortal('portal_book_again');
  // The SDK queues events and posts them in one batch about three seconds later.
  await new Promise((resolve) => setTimeout(resolve, 4500));
  return urls.some((url) => /\/e\/|\/i\/v0\/e\//.test(url));
}

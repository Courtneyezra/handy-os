// @vitest-environment jsdom
/**
 * What is counted when a homeowner joins Handy Home or visits it. Intent: the approved homeowner-portal
 * plan: PostHog counts each only on the live app (a build with its key), once per join and once per
 * opened page, and respects do-not-track. The real Keep tap and the real private page run against a
 * stand-in SDK that records what the app asks of it and, as the real SDK does for `respect_dnt`, sends
 * nothing from a browser that asks not to be tracked. What the stand-in cannot prove is the SDK's own
 * detection of that signal.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import type { MyPortalView, QuotePageView } from '@handy-os/contracts';
import { HANDY_HOME_SESSION_API_PATH } from '@handy-os/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const view: MyPortalView = {
  name: 'Marguerite Holloway',
  whatsapp: null,
  next: null,
  jobs: [],
  homes: [],
  perks: { reminders: 'off' },
};

type Config = { key: string; doNotTrack: boolean };

async function run({ key, doNotTrack }: Config) {
  vi.resetModules();
  const sent: string[] = [];
  const inits: unknown[][] = [];
  vi.stubEnv('VITE_POSTHOG_KEY', key);
  vi.stubGlobal('doNotTrack', undefined);
  Object.defineProperty(navigator, 'doNotTrack', { value: doNotTrack ? '1' : '0', configurable: true });
  vi.doMock('posthog-js', () => {
    let optedOut = false;
    return {
      default: {
        init: (...args: unknown[]) => {
          inits.push(args);
          optedOut =
            Boolean((args[1] as { respect_dnt?: boolean }).respect_dnt) && navigator.doNotTrack === '1';
        },
        capture: (name: string) => {
          if (!optedOut) sent.push(name);
        },
      },
    };
  });
  const analytics = await import('../analytics/analytics');
  analytics.initAnalytics();
  const { cleanup, render, screen } = await import('@testing-library/react');
  const { default: userEvent } = await import('@testing-library/user-event');
  const { KeepJob } = await import('../quote/Keep');
  const { HandyHomeApp } = await import('./HandyHomeApp');
  const { Router } = await import('wouter');
  const { memoryLocation } = await import('wouter/memory-location');
  const { answer, fakeApi } = await import('../test/harness');

  const asClient = (page: Partial<QuotePageView>) =>
    ({ keepInPortal: vi.fn().mockResolvedValue({ state: 'accepted', ...page }) }) as never;
  const tap = async (portal: NonNullable<QuotePageView['portal']>) => {
    render(
      <KeepJob
        view={{ state: 'accepted', portal: { state: 'offer' } } as QuotePageView}
        client={asClient({ portal })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
    await screen.findByRole('status').catch(() => screen.findByRole('alert'));
    cleanup();
  };
  const visit = async () => {
    const api = fakeApi({
      ...answer('myPortal', view),
      [`POST ${HANDY_HOME_SESSION_API_PATH}`]: { ok: true },
    });
    const location = memoryLocation({ path: '/handy-home' });
    render(
      <Router hook={location.hook}>
        <HandyHomeApp api={{ fetch: api.fetch }} held={view} />
      </Router>,
    );
    await screen.findByRole('heading', { name: 'Hello Marguerite' });
    cleanup();
  };
  // Let the SDK's own start-up and each capture settle.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { sent, inits, tap, visit, settle };
}

beforeEach(() => vi.useRealTimers());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('posthog-js');
});

describe('counting a join and a visit', () => {
  it('counts a join once and a visit once on the live key, and not a renewal as a join', async () => {
    const app = await run({ key: 'phc_live_test_only', doNotTrack: false });
    await app.tap({ state: 'kept', delivery: 'sent', joined: true });
    await app.tap({ state: 'kept', delivery: 'sent' });
    await app.visit();
    await app.settle();
    expect(app.inits).toHaveLength(1);
    expect(app.inits[0]![1]).toMatchObject({ respect_dnt: true, autocapture: false });
    // The page view is the app's own and not what is counted here.
    expect(app.sent.filter((name) => name.startsWith('portal_'))).toEqual(['portal_joined', 'portal_visit']);
  });

  it('loads nothing and counts nothing where the build holds no key', async () => {
    const app = await run({ key: '', doNotTrack: false });
    await app.tap({ state: 'kept', delivery: 'sent', joined: true });
    await app.visit();
    await app.settle();
    expect(app.inits).toHaveLength(0);
    expect(app.sent).toEqual([]);
  });

  it('counts nothing from a browser that asks not to be tracked, though the key is live', async () => {
    const app = await run({ key: 'phc_live_test_only', doNotTrack: true });
    await app.tap({ state: 'kept', delivery: 'sent', joined: true });
    await app.visit();
    await app.settle();
    expect(app.inits[0]![1]).toMatchObject({ respect_dnt: true });
    expect(app.sent).toEqual([]);
  });
});

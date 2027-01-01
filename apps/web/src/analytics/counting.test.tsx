// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://my.invented.example.com/quote/aB3-x_9Zk2Lm0pQrStUvWx"}
/**
 * HAO-2145 part 1: which pages the app counts, and who is never counted. PostHog's library is stood in
 * for by a recorder of what would be sent; the page names and the opt-out reading are the real code.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  opt_out_capturing: vi.fn(),
  startSessionRecording: vi.fn(),
  stopSessionRecording: vi.fn(),
}));
vi.mock('posthog-js', () => ({ default: posthog }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const load = async () => {
  vi.resetModules();
  return import('./analytics');
};
const clearCookie = () => {
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/';
  document.cookie = 'hs_visits_off=; Max-Age=0; Path=/; Domain=invented.example.com';
};

beforeEach(() => {
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_invented');
  vi.stubEnv('VITE_ANALYTICS_LIVE', 'true');
  Object.values(posthog).forEach((fn) => fn.mockReset());
  clearCookie();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
});

describe('which pages are counted', () => {
  it.each([
    ['/quote/aB3-x_9Zk2Lm0pQrStUvWx', '/quote/:token'],
    ['/enquire/0b9f3c1e-6a3d-4f55-9a58-2f9c1d2a7e10', '/enquire/:business'],
    ['/landlord/abcdefghijklmnopqrstuvwxyz0123456789', '/landlord/:token'],
    ['/pick-a-day/abcdefghijklmnopqrstuvwxyz0123456789', '/pick-a-day/:token'],
    ['/visit-report/abcdefghijklmnopqrstuvwxyz0123456789', '/visit-report/:token'],
    ['/landlord-recap/abcdefghijklmnopqrstuvwxyz0123456789', '/landlord-recap/:token'],
    ['/my-homes', '/my-homes'],
  ])('counts %s, as %s', async (path, name) => {
    const { trackPage } = await load();
    trackPage(path);
    await flush();
    expect(posthog.capture).toHaveBeenCalledWith('$pageview', { page_name: name });
    expect(posthog.init).toHaveBeenCalledWith(
      'phc_invented',
      expect.objectContaining({ api_host: 'https://eu.i.posthog.com', disable_session_recording: true }),
    );
  });

  it.each([
    '/',
    '/desk',
    '/desk/brief',
    '/jobs/6f1c2d3e-0a1b-4c5d-8e9f-001122334455/quote',
    '/handyman/work',
    '/privacy',
  ])('sends nothing and does not even load PostHog on %s', async (path) => {
    const { trackPage } = await load();
    trackPage(path);
    await flush();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  // HAO-2160: staging never counts, even when given a project key; only the live build does.
  it.each([undefined, '', 'false'])(
    'loads nothing on a build that is not the live one (live flag %j), key or not',
    async (flag) => {
      vi.stubEnv('VITE_ANALYTICS_LIVE', flag as string);
      const { trackPage } = await load();
      trackPage('/quote/aB3-x_9Zk2Lm0pQrStUvWx');
      await flush();
      expect(posthog.init).not.toHaveBeenCalled();
      expect(posthog.capture).not.toHaveBeenCalled();
    },
  );

  it('loads nothing without a project key', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', '');
    const { trackPage } = await load();
    trackPage('/quote/aB3-x_9Zk2Lm0pQrStUvWx');
    await flush();
    expect(posthog.init).not.toHaveBeenCalled();
  });
});

describe('a visitor who is out', () => {
  const quote = '/quote/aB3-x_9Zk2Lm0pQrStUvWx';
  it.each([
    ['set the website cookie', () => (document.cookie = 'hs_visits_off=1; Path=/')],
    [
      'sends Global Privacy Control',
      () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }),
    ],
    [
      'sends Do Not Track',
      () => Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true }),
    ],
  ])('is never counted when they %s', async (_name, out) => {
    out();
    const { trackPage } = await load();
    trackPage(quote);
    await flush();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });
});

describe('the line on a customer page', () => {
  it('says what is counted, and Stop counting my visits sets the parent-domain cookie and back again', async () => {
    const { VisitNote } = await import('./VisitNote');
    render(<VisitNote />);
    expect(
      screen.getByText(/We count visits to this page, without recording your screen/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'What is counted' })).toHaveAttribute(
      'href',
      'https://invented.example.com/privacy#counting',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Stop counting my visits' }));
    expect(document.cookie).toContain('hs_visits_off=1');
    expect(screen.getByRole('button', { name: 'Count my visits again' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Count my visits again' }));
    expect(document.cookie).not.toContain('hs_visits_off');
  });

  it.each([undefined, 'false'])(
    'shows nothing on a build that is not live (flag %j), as on staging',
    async (flag) => {
      vi.stubEnv('VITE_ANALYTICS_LIVE', flag as string);
      const { VisitNote } = await import('./VisitNote');
      const { container } = render(<VisitNote />);
      expect(container).toBeEmptyDOMElement();
    },
  );

  it('shows nothing on a staff screen, and follows the page when the address changes', async () => {
    const { VisitNote } = await import('./VisitNote');
    window.history.pushState({}, '', '/desk');
    const staff = render(<VisitNote />);
    expect(staff.container).toBeEmptyDOMElement();
    staff.unmount();
    window.history.pushState({}, '', '/my-homes');
    render(<VisitNote />);
    expect(screen.getByRole('button', { name: 'Stop counting my visits' })).toBeInTheDocument();
  });

  it('is in the quote page itself, beside its privacy link', async () => {
    const { Footer } = await import('../quote/Sections');
    render(
      <Footer business={{ name: 'Handy Services', vatNumber: null, whatsapp: '+447700900123' } as never} />,
    );
    expect(screen.getByRole('link', { name: 'Privacy notice' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop counting my visits' })).toBeInTheDocument();
  });
});

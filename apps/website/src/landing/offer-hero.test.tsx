// @vitest-environment jsdom
/** The captain's words for the landing page (HAO-723): the offer in the hero, tagged, under snow that respects reduced motion. */
import { CHRISTMAS_OFFER as CHRISTMAS_RECORD, FormEnquiryRequest, publicOfferOf } from '@handy-os/contracts';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LandingContext, type Showcase, useLiveOffer } from './context';
import { Hero, ReviewsBanner } from './hero';
import { OneVisitSection } from './home-sections';
import { LandingHeader } from './header';
import { ReelsSection } from './reels';
import { type LiveOffer, toLiveOffer } from './offer';
import { startSnow } from './snow';

const CHRISTMAS_READ = publicOfferOf(CHRISTMAS_RECORD).offer!;
const CHRISTMAS_OFFER = toLiveOffer(CHRISTMAS_READ);
const BUSINESS = '00000000-0000-4000-8000-0000000000aa';
const LATER = Date.parse('2026-12-08T10:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: LATER });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function page(offer: LiveOffer | null, showcase: Showcase = {}) {
  return (
    <LandingContext.Provider
      value={{
        city: 'nottingham',
        cityName: 'Nottingham',
        brandName: 'Invented Handy Co',
        phoneE164: '+447700900123',
        phoneDisplay: '07700 900123',
        whatsappDigits: '447700900123',
        enquiryPath: `/v1/forms/${BUSINESS}/enquiry`,
        showcasePath: '/',
        offerPath: '/offer',
        services: [],
        year: 2026,
        showcase,
        currentOffer: offer,
      }}
    >
      <LandingHeader />
      <ReviewsBanner />
      <Hero />
      <ReelsSection intro="Sample clips" />
    </LandingContext.Provider>
  );
}

function stubMotion(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query.includes('reduce'),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const frames = vi.fn(() => 1);
  vi.stubGlobal('requestAnimationFrame', frames);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  return frames;
}

it('shows the offer hero with the date, the terms, a small heading for search and the form beside it', () => {
  stubMotion(false);
  render(page(CHRISTMAS_OFFER));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Handyman in Nottingham');
  expect(screen.getByText(CHRISTMAS_OFFER.eyebrow)).toBeTruthy();
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
    CHRISTMAS_OFFER.headline.replace('. ', '.'),
  );
  expect(screen.getByText('Book by Sunday 20 December')).toBeTruthy();
  expect(screen.getByText(CHRISTMAS_OFFER.terms)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Request Call Back' })).toBeTruthy();
});

it('keeps today’s hero when no offer is live', () => {
  stubMotion(false);
  render(page(null));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Local Handyman');
  expect(screen.queryByText(CHRISTMAS_OFFER.datePill)).toBeNull();
});

it('sends the offer’s own words on the phone’s WhatsApp button', () => {
  stubMotion(false);
  render(page(CHRISTMAS_OFFER));
  const href = screen.getByRole('link', { name: /WhatsApp Us/ }).getAttribute('href');
  expect(href).toBe(`https://wa.me/447700900123?text=${encodeURIComponent(CHRISTMAS_READ.whatsappWords)}`);
});

it('posts the offer key with the form and counts the press under it', async () => {
  stubMotion(false);
  const sent: string[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { body: string }) => {
    sent.push(init.body);
    return Promise.resolve(new Response('{"ok":true}', { status: 202 }));
  });
  const captured: [string, Record<string, string>][] = [];
  vi.stubGlobal('posthog', {
    capture: (event: string, props: Record<string, string>) => captured.push([event, props]),
  });
  render(page(CHRISTMAS_OFFER));
  const person = userEvent.setup();
  await person.type(screen.getByLabelText('What needs doing?'), 'A dripping tap and a mirror');
  await person.type(screen.getByLabelText('Postcode or address'), 'NG1 1AA');
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(FormEnquiryRequest.parse(JSON.parse(sent[0]!)).offer).toBe('christmas-2026');
  await person.click(screen.getByRole('link', { name: /WhatsApp Us/ }));
  expect(captured).toContainEqual([
    'landing_cta_click',
    { variant: 'landing', city: 'nottingham', offer: 'christmas-2026', source: 'hero_whatsapp' },
  ]);
});

it('posts no offer key when none is live', async () => {
  stubMotion(false);
  const sent: string[] = [];
  vi.stubGlobal('fetch', (_path: string, init: { body: string }) => {
    sent.push(init.body);
    return Promise.resolve(new Response('{"ok":true}', { status: 202 }));
  });
  render(page(null));
  const person = userEvent.setup();
  await person.type(screen.getByLabelText('What needs doing?'), 'A dripping tap');
  await person.type(screen.getByLabelText('Postcode or address'), 'NG1 1AA');
  await person.type(screen.getByLabelText('Phone number'), '07700 900456');
  await person.click(screen.getByRole('button', { name: 'Request Call Back' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(JSON.parse(sent[0]!)).not.toHaveProperty('offer');
});

it('draws no snow for a visitor who asks for reduced motion, and animates for one who does not', () => {
  const canvas = document.createElement('canvas');
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  canvas.getContext = (() => ({
    setTransform() {},
    clearRect() {},
    beginPath() {},
    arc() {},
    fill() {},
  })) as never;

  const calm = stubMotion(true);
  startSnow(canvas)();
  expect(calm).not.toHaveBeenCalled();

  const lively = stubMotion(false);
  startSnow(canvas)();
  expect(lively).toHaveBeenCalled();
});

function Probe({ built }: { built?: LiveOffer }) {
  const offer = useLiveOffer(built, '/offer');
  return <p>{offer ? offer.name : 'no offer'}</p>;
}

it('shows an offer that started after the build and hides one that ended', async () => {
  stubMotion(false);
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ offer: CHRISTMAS_READ }))));
  render(<Probe />);
  expect(screen.getByText('no offer')).toBeTruthy();
  expect(await screen.findByText('Christmas offer')).toBeTruthy();
  cleanup();

  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ offer: null }))));
  render(<Probe built={CHRISTMAS_OFFER} />);
  expect(screen.getByText('Christmas offer')).toBeTruthy();
  expect(await screen.findByText('no offer')).toBeTruthy();
});

it('drops the built offer past its closing moment even when the read fails', async () => {
  stubMotion(false);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  vi.setSystemTime(Date.parse('2026-12-21T00:00:00Z'));
  render(<Probe built={CHRISTMAS_OFFER} />);
  expect(await screen.findByText('no offer')).toBeTruthy();
});

it('separates the household count from the Google rating and shows captions while muted', async () => {
  stubMotion(true);
  const { rerender } = render(page(null));
  const header = screen.getByRole('banner');
  expect(header.textContent).toContain('300+ homeowners served');
  rerender(
    page(null, {
      reviews: { rating: 4.7, count: 36, reviews: [], url: 'https://reviews.invalid' },
      workGallery: [
        { media: 'video', real: true, url: 'https://video.invalid/tap', caption: 'Replacing a tap in Derby' },
      ],
    }),
  );
  expect(screen.getAllByText('4.7 · 36 Google reviews')).toHaveLength(2);
  expect(header.textContent).not.toContain('300+');
  expect(screen.getByText('Replacing a tap')).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Turn on sound for Replacing a tap' }));
  expect(screen.getByRole('button', { name: 'Mute Replacing a tap' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
});

it('marks the three ranges as examples and shows one read-only quote extract', () => {
  render(<OneVisitSection />);
  expect(screen.getAllByText('Example only')).toHaveLength(3);
  const sample = screen.getByRole('figure');
  expect(sample.textContent).toContain('Example only');
  expect(sample.textContent).toContain('£150');
  expect(sample.textContent).toContain('£45 deposit today');
  expect(sample.textContent).toContain('£105 after the job');
  expect(within(sample).queryByRole('button')).toBeNull();
  expect(within(sample).queryByRole('link')).toBeNull();
});

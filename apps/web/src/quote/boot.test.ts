// @vitest-environment jsdom
/**
 * The quote page's boot script in index.html: it opens the quote before any of the app's scripts
 * have arrived and preloads the hero with the srcset its img carries, and the app's client takes
 * that same answer as its one open.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QUOTE_PAGE_ROUTES, QuotePageView } from '@handy-os/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQuoteClient, takeEarlyOpen } from './api';
import { HERO_IMAGE_SIZES } from './Sections';

const TOKEN = 'quote-token-1';
const VIEW = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: null, whatsapp: null },
  customerFirstName: 'Test',
  handymanName: 'Sam',
  jobTitle: 'Fix the tap',
  quote: null,
  priceLockedUntil: null,
  canRefresh: false,
  dates: [],
  checkout: null,
  booking: null,
  extraWork: null,
  heroImageUrl: 'https://api.example.invalid/h-1600.webp',
  heroImageSrcSet:
    'https://api.example.invalid/h-800.webp 800w, https://api.example.invalid/h-1600.webp 1600w',
});

/** The boot script, as the build leaves it with the API's address put in. */
function bootScript(apiBase: string): string {
  const html = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]!)
    .find((body) => body.includes('__handyQuoteOpen'));
  if (!script) throw new Error('index.html has no quote boot script');
  return script.replace('%VITE_API_BASE_URL%', apiBase);
}

function boot(pathname: string, apiBase: string, answer: () => Response) {
  window.history.replaceState(null, '', pathname);
  const fetch = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetch);
  new Function(bootScript(apiBase))();
  return fetch;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.__handyQuoteOpen;
  document.head.querySelectorAll('link[rel="preload"]').forEach((link) => link.remove());
});

describe('the quote page’s boot script', () => {
  it('opens the quote at once and preloads the hero with the sizes its img carries', async () => {
    const fetch = boot(`/quote/${TOKEN}`, 'https://api.example.invalid', () => Response.json(VIEW));
    expect(fetch).toHaveBeenCalledWith(
      `https://api.example.invalid${QUOTE_PAGE_ROUTES.open.replace(':token', TOKEN)}`,
      { method: 'POST', headers: { accept: 'application/json' } },
    );
    await settle();
    const preload = document.head.querySelector('link[rel="preload"]')!;
    expect(preload.getAttribute('as')).toBe('image');
    expect(preload.getAttribute('href')).toBe(VIEW.heroImageUrl);
    expect(preload.getAttribute('imagesrcset')).toBe(VIEW.heroImageSrcSet);
    expect(preload.getAttribute('imagesizes')).toBe(HERO_IMAGE_SIZES);
    expect(preload.getAttribute('fetchpriority')).toBe('high');

    // The app's client takes that answer as its open, and asks the API nothing more for it.
    const asked = vi.fn();
    const client = createQuoteClient({
      token: TOKEN,
      baseUrl: 'https://api.example.invalid',
      fetch: asked as unknown as typeof globalThis.fetch,
    });
    expect(await client.open()).toEqual(VIEW);
    expect(asked).not.toHaveBeenCalled();
    // Taken once: a later open asks afresh.
    expect(takeEarlyOpen(TOKEN, 'https://api.example.invalid')).toBeUndefined();
  });

  it('uses the web app’s own origin when the build names no API, and preloads nothing without a hero', async () => {
    const fetch = boot(`/quote/${TOKEN}`, '%VITE_API_BASE_URL%', () =>
      Response.json({ ...VIEW, heroImageUrl: undefined, heroImageSrcSet: undefined }),
    );
    expect(fetch).toHaveBeenCalledWith(QUOTE_PAGE_ROUTES.open.replace(':token', TOKEN), expect.anything());
    await settle();
    expect(document.head.querySelector('link[rel="preload"]')).toBeNull();
  });

  it('does nothing on any other page, and leaves another link’s or another API’s open alone', () => {
    const fetch = boot('/jobs/1', 'https://api.example.invalid', () => Response.json(VIEW));
    expect(fetch).not.toHaveBeenCalled();
    expect(window.__handyQuoteOpen).toBeUndefined();
    boot(`/quote/${TOKEN}`, 'https://api.example.invalid', () => Response.json(VIEW));
    expect(takeEarlyOpen('another-token', 'https://api.example.invalid')).toBeUndefined();
    expect(takeEarlyOpen(TOKEN, 'https://elsewhere.example.invalid')).toBeUndefined();
    expect(takeEarlyOpen(TOKEN, 'https://api.example.invalid')).toBeDefined();
  });
});

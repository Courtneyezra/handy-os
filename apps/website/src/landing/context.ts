import type { Touch } from '@handy-os/contracts';
import { createContext, useContext, useEffect, useState } from 'react';
import type { City, LandingConfig } from './config';
import { type LiveOffer, readLiveOffer } from './offer';

/** The parts of the public read these pages use. */
export interface Showcase {
  reviews?: {
    rating: number;
    count: number;
    url: string;
    reviews: { author: string; stars: number; text: string }[];
  };
  workGallery?: { url?: string; posterUrl?: string; media: string; caption?: string; real?: boolean }[];
}

interface Landing extends LandingConfig {
  showcase: Showcase;
  /** The seasonal offer showing now: the build's, then what the public read says. */
  currentOffer?: LiveOffer | null;
}

export const LandingContext = createContext<Landing | null>(null);

export function useLanding(): Landing {
  const landing = useContext(LandingContext);
  if (!landing) throw new Error('useLanding is used outside the landing page');
  return landing;
}

export function useShowcase(path: string): Showcase {
  const [showcase, setShowcase] = useState<Showcase>({});
  useEffect(() => {
    let left = false;
    fetch(path, { headers: { accept: 'application/json' } })
      .then((reply) => (reply.ok ? (reply.json() as Promise<Showcase>) : null))
      .then((read) => {
        if (read && !left) setShowcase(read);
      })
      .catch(() => {
        // The page is complete without it: figures the read carries stay out.
      });
    return () => {
      left = true;
    };
  }, [path]);
  return showcase;
}

/**
 * The offer to show: the one the page was built with until the public read answers, then that answer.
 * An answer of no offer hides it, and an offer past its closing moment is never shown.
 */
export function useLiveOffer(built: LiveOffer | undefined, path: string): LiveOffer | null {
  const [offer, setOffer] = useState<LiveOffer | null>(() => built ?? null);
  useEffect(() => {
    let left = false;
    // A tab left open past the closing moment drops the offer without a reload.
    const closes = built ? Date.parse(built.endsAt) - Date.now() : 0;
    const closed =
      built && closes > 0 && closes < 2 ** 31
        ? setTimeout(() => setOffer((now) => (now?.key === built.key ? null : now)), closes)
        : undefined;
    if (built && closes <= 0) setOffer(null);
    fetch(path, { headers: { accept: 'application/json' } })
      .then((reply) => (reply.ok ? (reply.json() as Promise<unknown>) : undefined))
      .then((answer) => {
        if (answer !== undefined && !left) setOffer(readLiveOffer(answer));
      })
      .catch(() => {
        // The page stands on the offer it was built with, which the closing moment still ends.
      });
    return () => {
      left = true;
      clearTimeout(closed);
    };
  }, [built, path]);
  return offer;
}

/** The page and campaign tags the head script kept for this visitor; none when they opted out of visit counting. */
export function firstTouch(): Touch | undefined {
  return (window as { hsTouch?: Touch }).hsTouch;
}

export function whatsappUrl(digits: string, text?: string): string {
  const chat = `https://wa.me/${digits}`;
  return text ? `${chat}?text=${encodeURIComponent(text)}` : chat;
}

interface VisitCounter {
  capture(event: string, properties: Record<string, string>): void;
  register(properties: Record<string, string>): void;
}

/** PostHog, which the page's head loads only for a visitor who has not opted out. */
export function visitCounter(): VisitCounter | undefined {
  return (window as { posthog?: VisitCounter }).posthog;
}

/** The names the old pages' reports already group these two pages under. */
export const landingTags = (city: City): Record<string, string> => ({
  variant: city === 'nottingham' ? 'landing' : 'derby',
  city,
});

export const OFFER_TAGS: Record<string, string> = { variant: 'landlords' };

export const TREE_TAGS: Record<string, string> = { variant: 'tree-surgeon' };

/** Count a press of one of the page's contact buttons. */
export function useCtaClick(): (source: string) => void {
  const { city, offer, tree, currentOffer } = useLanding();
  const tags = offer ? OFFER_TAGS : tree ? TREE_TAGS : landingTags(city);
  const seasonal: Record<string, string> = currentOffer ? { offer: currentOffer.key } : {};
  return (source) => visitCounter()?.capture('landing_cta_click', { ...tags, ...seasonal, source });
}

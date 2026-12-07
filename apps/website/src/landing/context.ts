import { createContext, useContext, useEffect, useState } from 'react';
import type { City, LandingConfig } from './config';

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

/** Count a press of one of the page's contact buttons. */
export function useCtaClick(): (source: string) => void {
  const { city, offer } = useLanding();
  const tags = offer ? OFFER_TAGS : landingTags(city);
  return (source) => visitCounter()?.capture('landing_cta_click', { ...tags, source });
}

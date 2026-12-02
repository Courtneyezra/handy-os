/**
 * The public facts the pages state about the business. The brand name, number and addresses are the
 * deployment's (`config.ts`); the rest are carried over from the old site's single facts file, which
 * is where each figure was confirmed.
 */
import { site } from './config';

export interface BrandCity {
  slug: 'nottingham' | 'derby';
  name: string;
  county: string;
  region: string;
  postcodeArea: string;
  lat: number;
  lng: number;
  /** Neighbourhoods fed into areaServed so the page reads as genuinely local. */
  neighbourhoods: readonly string[];
}

const CITIES = {
  nottingham: {
    slug: 'nottingham',
    name: 'Nottingham',
    county: 'Nottinghamshire',
    region: 'East Midlands',
    postcodeArea: 'NG',
    lat: 52.9548,
    lng: -1.1581,
    neighbourhoods: [
      'Beeston',
      'West Bridgford',
      'Arnold',
      'Carlton',
      'Bulwell',
      'Hucknall',
      'Mapperley',
      'Wollaton',
      'Clifton',
      'Gedling',
    ],
  },
  derby: {
    slug: 'derby',
    name: 'Derby',
    county: 'Derbyshire',
    region: 'East Midlands',
    postcodeArea: 'DE',
    lat: 52.9225,
    lng: -1.4746,
    neighbourhoods: [
      'Allestree',
      'Mickleover',
      'Chaddesden',
      'Littleover',
      'Spondon',
      'Alvaston',
      'Oakwood',
      'Sinfin',
    ],
  },
} satisfies Record<string, BrandCity>;

export const BRAND_FACTS = {
  get name() {
    return site().brandName;
  },
  get url() {
    return site().origin;
  },
  get phoneE164() {
    return site().phoneE164;
  },
  get phoneDisplay() {
    return site().phoneDisplay;
  },
  get whatsappDigits() {
    return site().whatsappDigits;
  },
  foundingYear: '2015',
  priceRange: '££',
  currenciesAccepted: 'GBP',
  paymentAccepted: 'Cash, Credit Card, Debit Card, Apple Pay, Google Pay',
  ratingValue: '4.9',
  reviewCount: '130',
  bestRating: '5',
  worstRating: '1',
  reviewsUrl: 'https://g.page/r/CaTBbeu5MahxEBM/review',
  insuredAmount: '£2M',
  insuredShort: '£2M insured',
  guaranteeShort: '90-day guarantee',
  guarantee: '90-day guarantee: if anything is not right, we come back and fix it free',
  vetting: 'Vetted, DBS-checked tradespeople',
  quoteSteps: [
    'Send a photo or short video of the job by WhatsApp, or call.',
    'Get a fixed price in minutes: no call-out fee, no waiting in.',
    'Book a slot online and pay securely; photos and a receipt follow the job.',
  ],
  sameAs: ['https://g.page/r/CaTBbeu5MahxEBM'],
  cities: CITIES,
};

export type BrandCitySlug = keyof typeof CITIES;

export const BRAND_CITIES: readonly BrandCity[] = [CITIES.nottingham, CITIES.derby];

export function ratingLine(): string {
  return `${BRAND_FACTS.ratingValue}★ from ${BRAND_FACTS.reviewCount}+ Google reviews`;
}

export function brandSummary(): string {
  const cities = BRAND_CITIES.map((c) => c.name).join(' and ');
  return (
    `${BRAND_FACTS.name} is a fully insured, ${BRAND_FACTS.ratingValue}-star-rated handyman and home-improvement ` +
    `business serving ${cities} in the UK. One message and we sort it: handyman repairs, painting and decorating, ` +
    `plastering, tiling, carpentry, kitchen and bathroom fitting, fencing, decking, gutter cleaning, pressure washing ` +
    `and garden work, priced from a photo or video, booked fast and backed by a ${BRAND_FACTS.guaranteeShort}.`
  );
}

/** A link that opens a WhatsApp chat with the business, optionally with a prefilled message. */
export function whatsappUrl(text?: string): string {
  const base = `https://wa.me/${BRAND_FACTS.whatsappDigits}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

export interface LandingSeo {
  title: string;
  description: string;
  canonical: string;
}

export function landingTitle(slug: BrandCitySlug): string {
  return `Local Handyman in ${CITIES[slug].name} Near You`;
}

export function landingSeo(slug: BrandCitySlug): LandingSeo {
  const city = CITIES[slug];
  const near = city.neighbourhoods.slice(0, 3).join(', ');
  const where = slug === 'derby' ? `${city.name}, ${city.county}` : city.name;
  return {
    title: `${landingTitle(slug)} | ${BRAND_FACTS.name}`,
    description:
      `Looking for a local handyman near you in ${city.name}? Trusted, vetted handymen for repairs, painting, ` +
      `gutters & home improvements across ${near} & all of ${where}. ${BRAND_FACTS.insuredShort}, ` +
      `${BRAND_FACTS.ratingValue}★. Free fixed quote.`,
    canonical: `${BRAND_FACTS.url}/${slug}`,
  };
}

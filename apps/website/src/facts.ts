/**
 * The public facts the pages state about the business. The brand name, number and addresses are the
 * deployment's (`config.ts`); the rest are carried over from the old site's single facts file, which
 * is where each figure was confirmed.
 */
import { QUOTE_GUARANTEE_MONTHS } from '@handy-os/contracts';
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
  insuredAmount: '£2M',
  insuredShort: '£2M insured',
  // The quote page's guarantee (ruling 140), so the site and the quote promise the same months.
  guaranteeShort: `${QUOTE_GUARANTEE_MONTHS}-month guarantee`,
  guarantee: `${QUOTE_GUARANTEE_MONTHS}-month guarantee: if anything is not right, we come back and fix it free`,
  vetting: 'Vetted, DBS-checked tradespeople',
  quoteSteps: [
    'Send a photo or short video of the job by WhatsApp, or call.',
    'Get a fixed price in minutes: no call-out fee, no waiting in.',
    'Book a slot online and pay securely; photos and a receipt follow the job.',
  ],
  get streetAddress() {
    return site().streetAddress;
  },
  get postalCode() {
    return site().postalCode;
  },
  get sameAs(): readonly string[] {
    return site().sameAs;
  },
  cities: CITIES,
};

export type BrandCitySlug = keyof typeof CITIES;

export const BRAND_CITIES: readonly BrandCity[] = [CITIES.nottingham, CITIES.derby];

export function brandSummary(): string {
  const cities = BRAND_CITIES.map((c) => c.name).join(' and ');
  return (
    `${BRAND_FACTS.name} is a fully insured handyman and home-improvement ` +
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

export function landingTitle(slug: BrandCitySlug): string {
  return `Local Handyman in ${CITIES[slug].name} Near You`;
}

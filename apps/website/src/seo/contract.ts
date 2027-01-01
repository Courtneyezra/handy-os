/**
 * The shapes and constants the programmatic landing pages are built from.
 *
 * URL structure:
 *   T1 city hub        /:city                         e.g. /nottingham
 *   T2 service x city  /:city/:service                e.g. /nottingham/gutter-cleaning
 *   T3 job x suburb    /:city/:service/:suburb         e.g. /nottingham/gutter-cleaning/beeston
 */

import { BRAND_FACTS, BRAND_CITIES } from '../facts';

// ---- Core value types ---------------------------------------------------

export interface SeoCity {
  slug: string; // "nottingham"
  name: string; // "Nottingham"
  county: string; // "Nottinghamshire"
  region: string; // "East Midlands"
  lat: number;
  lng: number;
}

export interface SeoSuburb {
  slug: string; // "beeston"
  name: string; // "Beeston"
  citySlug: string; // "nottingham"
  postcodeArea?: string; // "NG9"
}

/** Rich, page-ready content for a service (provided by the content module). */
export interface SeoServiceContent {
  slug: string; // "gutter-cleaning"
  label: string; // "Gutter Cleaning"

  h1Template: string; // "{service} in {place}" — {place} = suburb or city
  metaTitleTemplate: string;
  metaDescriptionTemplate: string;
  intro: string; // 2-3 sentences, service-level
  benefits: string[]; // 3-6 bullet points
  faq: { q: string; a: string }[]; // 3-5 Q&A, used for FAQPage schema + visible
  priceFrom?: string; // "£89" — optional "from" anchor
  /** Concrete example job types for this trade (NO invented prices) — shown as chips in
   *  the pricing block. Makes pricing tangible + gives AI job-type coverage. */
  priceExamples?: string[];
}

export interface RenderResult {
  html: string;
  /** Whether a search engine may index the page: not thin, not held back, and the deployment is live. */
  indexable: boolean;
  /** The thin-content guard failed: too few words, questions or internal links. */
  thin: boolean;
}

// ---- Authoritative constants (single source of truth) -------------------

export const SEO_CITIES: SeoCity[] = [
  // Identity and coordinates come from facts.ts.
  ...BRAND_CITIES.map((c) => ({
    slug: c.slug,
    name: c.name,
    county: c.county,
    region: c.region,
    lat: c.lat,
    lng: c.lng,
  })),
];

/**
 * Brand facts for meta and JSON-LD: a view over facts.ts, which llms.txt and the home page read too.
 * Add a fact there; this object only picks the spellings the renderer needs.
 */
export const SEO_BRAND = {
  get name() {
    return BRAND_FACTS.name;
  },
  get url() {
    return BRAND_FACTS.url;
  },
  get telephone() {
    return BRAND_FACTS.phoneE164;
  },
  get whatsapp() {
    return BRAND_FACTS.whatsappDigits;
  },
  insured: BRAND_FACTS.insuredShort,
  insuredAmount: BRAND_FACTS.insuredAmount,
  guarantee: BRAND_FACTS.guaranteeShort,
  priceRange: BRAND_FACTS.priceRange,
  get logo() {
    return `${BRAND_FACTS.url}/logo.svg`;
  },
  get streetAddress() {
    return BRAND_FACTS.streetAddress;
  },
  get postalCode() {
    return BRAND_FACTS.postalCode;
  },
  get sameAs() {
    return BRAND_FACTS.sameAs;
  },
};

/** Thin-content guard: a rendered page must clear these to be indexable (owned by contracts, which a page record's draft is checked against). */
export { SEO_THIN_CONTENT } from '@handy-os/contracts';

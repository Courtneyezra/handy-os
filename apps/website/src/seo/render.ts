/**
 * HTML for the two programmatic page tiers and the sitemap:
 *   T2  renderServiceCity    /:city/:service
 *   T3  renderJobSuburb      /:city/:service/:suburb
 *
 * Pure string generation from the content module. Each page carries its full content, meta and
 * JSON-LD in the HTML, so it is crawlable without JavaScript.
 */

import {
  type RenderResult,
  type SeoCity,
  type SeoServiceContent,
  type SeoSuburb,
  SEO_BRAND,
  SEO_THIN_CONTENT,
} from './contract';
import { websiteVersionToken, type WebsitePageVersion } from '@handy-os/contracts';
import { PRICE_FIRST } from '../content/page-tests';
import { content } from './content';
import { renderLayout, type OgTag } from './layout';
import { absUrl, sitePagePaths, type PageOverlay } from './site-pages';
import { site } from '../config';
import { escapeHtml } from '../html';
import { showcaseSlot } from '../pages/showcase';
import { BRAND_FACTS, whatsappUrl as businessWhatsAppUrl } from '../facts';

// ---- small pure helpers -------------------------------------------------

/** First sentence of a text, for a hero subhead and a page's one-line description. */
export function firstSentence(text: string): string {
  const m = text.match(/^[\s\S]*?[.!?](?=\s|$)/);
  return (m ? m[0] : text).trim();
}

/**
 * Substitute {service}/{place}/{city} tokens in a template string, plus the brand tokens {brand} and
 * {insuredAmount}, so a figure quoted in service copy cannot drift from
 * the JSON-LD, llms.txt or the home page.
 */
export function subst(template: string, v: { service: string; place: string; city: string }): string {
  return template
    .replace(/\{service\}/g, v.service)
    .replace(/\{place\}/g, v.place)
    .replace(/\{city\}/g, v.city)
    .replace(/\{brand\}/g, BRAND_FACTS.name)
    .replace(/\{insuredAmount\}/g, SEO_BRAND.insuredAmount)
    .replace(/\{guarantee\}/g, SEO_BRAND.guarantee);
}

/** Count visible words after stripping tags and entities. */
function visibleWordCount(html: string): number {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Count the different internal links (href to an app-relative path) in body HTML: a link repeated is one. */
function internalLinkCount(html: string): number {
  return new Set(html.match(/href="\/[^"]*"/g) ?? []).size;
}

// ---- shared UI fragments ------------------------------------------------

/** Inline check-in-circle icon used by benefit cards. */
const CHECK_ICON =
  '<span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg></span>';

/** The hero's trust strip: insured, vetted, fixed quotes, guaranteed. The rating is in the cred row. */
function heroTrust(): string {
  const svg = (paths: string) => `<svg class="ti" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const items: { icon: string; label: string }[] = [
    {
      icon: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'),
      label: SEO_BRAND.insured,
    },
    {
      icon: svg(
        '<circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4"/><path d="M15 11l2 2 4-4"/>',
      ),
      label: 'Vetted local team',
    },
    {
      icon: svg(
        '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.4"/>',
      ),
      label: 'Fixed quotes',
    },
    {
      icon: svg('<circle cx="12" cy="8" r="6"/><path d="M15.5 12.9 17 22l-5-3-5 3 1.5-9.1"/>'),
      label: 'Work guaranteed',
    },
  ];
  return [
    '                    <ul class="trust-hero">',
    ...items.map((i) => `                        <li>${i.icon} ${escapeHtml(i.label)}</li>`),
    '                    </ul>',
  ].join('\n');
}

/** The quote form on the home page; the query keeps the page's service, city and campaign in the visit's address for PostHog. */
export function quoteHref(citySlug: string, serviceSlug?: string, suburbSlug?: string): string {
  const p = new URLSearchParams();
  if (serviceSlug) p.set('service', serviceSlug);
  p.set('city', citySlug);
  if (suburbSlug) p.set('area', suburbSlug);
  p.set('utm_source', 'seo');
  p.set('utm_medium', 'organic');
  p.set('utm_campaign', serviceSlug ? `${serviceSlug}-${citySlug}` : citySlug);
  return `/?${p.toString()}#quote`;
}

/** Contextual WhatsApp link for the Ben sticky — includes the source page so Ben knows where it came from. */
export function waLink(placeLabel: string, serviceLabel?: string, sourceUrl?: string): string {
  const svc = serviceLabel ? serviceLabel.toLowerCase() : 'your handyman service';
  let text = `Hi, I have a question about ${svc} in ${placeLabel}`;
  if (sourceUrl) text += ` (via ${sourceUrl})`;
  return businessWhatsAppUrl(text);
}

/** The hero: eyebrow, H1, first sentence of the intro, quote and WhatsApp buttons, trust strip. */
export function heroSection(opts: { eyebrow: string; h1: string; intro: string }): string {
  const { eyebrow, h1, intro } = opts;
  const waText = `Hi, I'd like a free quote — ${eyebrow}`;
  const wa = businessWhatsAppUrl(waText);
  const copy = [
    `                    <p class="eyebrow">${escapeHtml(eyebrow)}</p>`,
    `                    <h1>${escapeHtml(h1)}</h1>`,
    `                    <p class="lede">${escapeHtml(firstSentence(intro))}</p>`,
    '                    <div class="hero-cta">',
    '                        <a class="btn btn-amber btn-arrow" href="/">Get a free quote</a>',
    `                        <a class="btn btn-wa" href="${wa}" target="_blank" rel="noopener">WhatsApp us</a>`,
    '                    </div>',
    heroTrust(),
  ].join('\n');

  return [
    '        <section class="hero">',
    '            <div class="container hero-inner">',
    '                <div class="hero-copy">',
    copy,
    '                </div>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/** Benefit list -> rounded cards with green check icons. */
export function benefitsCards(
  benefits: string[],
  v: { service: string; place: string; city: string },
  heading = 'Why choose us',
): string {
  if (!benefits.length) return '';
  const items = benefits
    .map(
      (b) => `                    <li>${CHECK_ICON}<span class="txt">${escapeHtml(subst(b, v))}</span></li>`,
    )
    .join('\n');
  return [
    '        <section class="block">',
    '            <div class="container">',
    `                <h2>${escapeHtml(heading)}</h2>`,
    '                <ul class="cards">',
    items,
    '                </ul>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/**
 * Two universal, objection-killing FAQs appended to every service page. They
 * cover the questions that convert (speed + is-it-really-fixed) without
 * duplicating the trade-specific FAQs, and are answer-shaped for AI engines.
 * {service}/{place} tokens are substituted per page so each renders uniquely.
 */
const UNIVERSAL_FAQS: { q: string; a: string }[] = [
  {
    q: 'How quickly can you start {service} in {place}?',
    a: "Most {place} jobs are booked within a few days, and urgent work is often same-week. Tell us your ideal date when you enquire and we'll confirm the soonest slot — with a text before we're on our way.",
  },
  {
    q: 'Is the quote free, and is the price really fixed?',
    a: 'Yes to both. Quotes are free with no obligation, and the price is fixed and agreed in writing before any work starts — no call-out charge and no hourly-rate surprises.',
  },
];

/** Trade-specific FAQs + the two universal ones — used for both the visible block and the schema. */
export function pageFaqs(service: SeoServiceContent): { q: string; a: string }[] {
  return [...service.faq, ...UNIVERSAL_FAQS];
}

/** FAQ -> styled Q&A blocks. */
export function faqBlocks(
  faq: { q: string; a: string }[],
  v: { service: string; place: string; city: string },
): string {
  if (!faq.length) return '';
  const items = faq
    .map((f) =>
      [
        '                    <div class="qa">',
        `                        <dt>${escapeHtml(subst(f.q, v))}</dt>`,
        `                        <dd>${escapeHtml(subst(f.a, v))}</dd>`,
        '                    </div>',
      ].join('\n'),
    )
    .join('\n');
  return [
    '        <section class="block">',
    '            <div class="container">',
    '                <h2>Frequently asked questions</h2>',
    '                <dl class="faq">',
    items,
    '                </dl>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/**
 * Brand-level "How it works" — the same 4 steps for every trade. Numbered
 * icon circles, great for AI/answer-engine extraction. Rendered on a soft band.
 */
export function howItWorksSection(): string {
  const steps: { t: string; d: string }[] = [
    {
      t: 'Tell us the job',
      d: 'Send a few details and photos in minutes — online or over the phone. No site visit needed to get started.',
    },
    {
      t: 'Get a fixed quote',
      d: 'We come back with a clear, itemised price — usually the same day. No hourly-rate surprises, no call-out charge.',
    },
    {
      t: 'We turn up on time',
      d: 'A vetted, insured local tradesperson arrives in the agreed window and gets straight to work.',
    },
    {
      t: 'Job done, guaranteed',
      d: 'You get before-and-after photos and a tidy finish, backed by our work guarantee. Not right? We put it right.',
    },
  ];
  const items = steps
    .map((s, i) =>
      [
        '                    <li>',
        `                        <div class="n" aria-hidden="true">${i + 1}</div>`,
        `                        <h3>${escapeHtml(s.t)}</h3>`,
        `                        <p>${escapeHtml(s.d)}</p>`,
        '                    </li>',
      ].join('\n'),
    )
    .join('\n');
  return [
    '        <section class="block navy">',
    '            <div class="container">',
    '                <p class="kicker">Simple from start to finish</p>',
    '                <h2>How it works</h2>',
    '                <p class="section-lead">Four steps from your first message to a finished job you are happy with.</p>',
    '                <ol class="steps">',
    items,
    '                </ol>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/**
 * Pricing block — big "from £X" anchor, a scannable "what's included" list
 * (derived from the service benefits), and a one-line "what affects the price"
 * note. Only rendered when the service has a priceFrom anchor.
 */
function pricingSection(
  service: SeoServiceContent,
  placeName: string,
  v: { service: string; place: string; city: string },
): string {
  if (!service.priceFrom) return '';
  const label = service.label.toLowerCase();
  const source = service.benefits.length
    ? service.benefits
    : [
        'A fixed price agreed before any work starts',
        'Vetted, insured local tradespeople',
        'Tidy finish with before-and-after photos',
        'Every job backed by our work guarantee',
      ];
  const included = source
    .slice(0, 4)
    .map((b) => `                            <li>${CHECK_ICON}<span>${escapeHtml(subst(b, v))}</span></li>`)
    .join('\n');
  // Concrete example job types (no invented prices) — makes pricing tangible + AI-friendly.
  const examples =
    service.priceExamples && service.priceExamples.length
      ? [
          '                <div class="jobex">',
          `                    <p class="jobex-h">Common ${escapeHtml(label)} jobs we quote in ${escapeHtml(placeName)}:</p>`,
          '                    <ul class="jobchips">',
          ...service.priceExamples.map((j) => `                        <li>${escapeHtml(subst(j, v))}</li>`),
          '                    </ul>',
          '                </div>',
        ].join('\n')
      : '';
  return [
    '        <section class="block soft">',
    '            <div class="container">',
    '                <p class="kicker">Transparent pricing</p>',
    `                <h2>Typical ${escapeHtml(label)} prices in ${escapeHtml(placeName)}</h2>`,
    `                <p class="section-lead">Every quote is fixed and agreed up front, so the price we give is the price you pay.</p>`,
    '                <div class="pricing">',
    '                    <div class="anchor">',
    '                        <div class="rel">',
    '                            <div class="from">From</div>',
    `                            <div class="amt">${escapeHtml(service.priceFrom)}</div>`,
    `                            <p class="note">Typical starting price for ${escapeHtml(label)} in ${escapeHtml(placeName)}. You get an exact fixed quote before booking.</p>`,
    '                        </div>',
    '                    </div>',
    '                    <div class="incl">',
    "                        <h3>What's included</h3>",
    '                        <ul>',
    included,
    '                        </ul>',
    `                        <p class="affects"><b>What affects the price:</b> the size of the property, ease of access, and the condition and scope of the ${escapeHtml(label)} work. We factor it all into one fixed quote.</p>`,
    '                    </div>',
    '                </div>',
    examples,
    '            </div>',
    '        </section>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** High-contrast trust-score band built from SEO_BRAND facts. */
export function socialProofBand(placeName: string): string {
  return [
    '        <section class="block">',
    '            <div class="container">',
    '                <div class="proof">',
    '                    <div class="in">',
    '                        <div>',
    `                            <p class="say">The reliable, fixed-price way to get jobs done around your home in ${escapeHtml(placeName)}.</p>`,
    '                            <ul class="facts">',
    `                                <li><span class="tick">&#10003;</span> ${escapeHtml(SEO_BRAND.insured)}</li>`,
    '                                <li><span class="tick">&#10003;</span> Vetted local team</li>',
    '                                <li><span class="tick">&#10003;</span> No call-out charge</li>',
    '                                <li><span class="tick">&#10003;</span> Work guaranteed</li>',
    '                            </ul>',
    '                        </div>',
    '                    </div>',
    '                </div>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/** Big navy CTA band. */
export function ctaBlock(headline: string, sub: string): string {
  return [
    '        <section class="block">',
    '            <div class="container">',
    '                <div class="cta">',
    '                    <div class="in">',
    `                        <h2>${escapeHtml(headline)}</h2>`,
    `                        <p>${escapeHtml(sub)}</p>`,
    '                        <a class="btn btn-amber btn-arrow" href="/">Get a free quote</a>',
    '                    </div>',
    '                </div>',
    '            </div>',
    '        </section>',
  ].join('\n');
}

/** Prose section (localised copy paragraphs + optional price line). */
export function proseSection(paragraphs: string[]): string {
  if (!paragraphs.length) return '';
  return [
    '        <section class="block">',
    '            <div class="container prose">',
    ...paragraphs,
    '            </div>',
    '        </section>',
  ].join('\n');
}

/** Internal-link mesh as chips (nearby suburbs) or a card grid (other trades). */
export function linkMeshSection(
  heading: string,
  intro: string | null,
  links: { href: string; label: string }[],
  style: 'chips' | 'linkgrid',
): string {
  if (!links.length) return '';
  const items = links
    .map((l) => `                    <li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`)
    .join('\n');
  return [
    '        <section class="block">',
    '            <div class="container">',
    `                <h2>${escapeHtml(heading)}</h2>`,
    intro ? `                <p class="section-lead">${escapeHtml(intro)}</p>` : '',
    `                <ul class="${style}">`,
    items,
    '                </ul>',
    '            </div>',
    '        </section>',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---- JSON-LD builders ---------------------------------------------------

export function localBusinessLd(city: SeoCity, placeName?: string): Record<string, unknown> {
  const areaServed: Record<string, unknown>[] = [
    { '@type': 'City', name: city.name },
    { '@type': 'AdministrativeArea', name: city.county },
  ];
  if (placeName && placeName !== city.name) {
    areaServed.unshift({ '@type': 'Place', name: `${placeName}, ${city.name}` });
  }
  return {
    '@context': 'https://schema.org',
    '@type': 'HomeAndConstructionBusiness',
    name: SEO_BRAND.name,
    url: SEO_BRAND.url,
    image: SEO_BRAND.logo,
    logo: SEO_BRAND.logo,
    ...(SEO_BRAND.telephone ? { telephone: SEO_BRAND.telephone } : {}),
    priceRange: SEO_BRAND.priceRange,
    address: {
      '@type': 'PostalAddress',
      streetAddress: SEO_BRAND.streetAddress,
      // The premises the Business Profile shows, on every page: the page's city is areaServed.
      addressLocality: BRAND_FACTS.cities.nottingham.name,
      addressRegion: BRAND_FACTS.cities.nottingham.county,
      postalCode: SEO_BRAND.postalCode,
      addressCountry: 'GB',
    },
    geo: {
      '@type': 'GeoCoordinates',
      latitude: city.lat,
      longitude: city.lng,
    },
    areaServed,
    // No aggregateRating: Google disallows self-serving review markup for a
    // business on its own site (reviews live on Google, not on-page). The
    // visible star badge + "Read our Google reviews" link carry the proof.
    ...(SEO_BRAND.sameAs.length ? { sameAs: SEO_BRAND.sameAs } : {}),
  };
}

export function serviceLd(
  serviceName: string,
  areaName: string,
  description: string,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: serviceName,
    serviceType: serviceName,
    description,
    areaServed: { '@type': 'Place', name: areaName },
    provider: {
      '@type': 'HomeAndConstructionBusiness',
      name: SEO_BRAND.name,
      url: SEO_BRAND.url,
    },
  };
}

export function faqLd(
  faq: { q: string; a: string }[],
  v: { service: string; place: string; city: string },
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({
      '@type': 'Question',
      name: subst(f.q, v),
      acceptedAnswer: { '@type': 'Answer', text: subst(f.a, v) },
    })),
  };
}

export function breadcrumbLd(trail: { name: string; url: string }[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((t, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: t.name,
      item: t.url,
    })),
  };
}

/** What the thin-content guard measures on a page's body, and whether it fails the guard. */
export function isThinContent(
  bodyHtml: string,
  faqCount: number,
): { thin: boolean; words: number; faqs: number; links: number } {
  const words = visibleWordCount(bodyHtml);
  const links = internalLinkCount(bodyHtml);
  const thin =
    words < SEO_THIN_CONTENT.minVisibleWords ||
    faqCount < SEO_THIN_CONTENT.minFaqItems ||
    links < SEO_THIN_CONTENT.minInternalLinks;
  return { thin, words, faqs: faqCount, links };
}

/** Assemble the final RenderResult, applying the thin-content guard. */
export function finalize(
  parts: {
    title: string;
    metaDescription: string;
    canonicalUrl: string;
    ogTags?: OgTag[];
    jsonLdBlocks: unknown[];
    bodyHtml: string;
    ctaHref?: string;
    waHref?: string;
    /** Rollout gate: when true, force noindex regardless of content depth. */
    forceNoindex?: boolean;
    /** A founder's draft preview: noindex, with no visit counting or attribution. */
    preview?: boolean;
    pageVersion?: string;
  },
  faqCount: number,
): RenderResult {
  const thin = isThinContent(parts.bodyHtml, faqCount).thin;
  const noindex = thin || parts.forceNoindex === true || parts.preview === true;

  // Point the in-body "Get a free quote" buttons (hero + CTA band) at the
  // context-carrying quote URL, in one place.
  const bodyHtml = parts.ctaHref
    ? parts.bodyHtml
        .split('class="btn btn-amber btn-arrow" href="/"')
        .join(`class="btn btn-amber btn-arrow" href="${escapeHtml(parts.ctaHref)}"`)
    : parts.bodyHtml;

  const html = renderLayout({
    title: parts.title,
    metaDescription: parts.metaDescription,
    canonicalUrl: parts.canonicalUrl,
    ogTags: parts.ogTags,
    jsonLdBlocks: parts.jsonLdBlocks,
    bodyHtml,
    noindex,
    preview: parts.preview === true,
    ctaHref: parts.ctaHref,
    waHref: parts.waHref,
    ...(parts.pageVersion !== undefined ? { pageVersion: parts.pageVersion } : {}),
  });

  return { html, thin, indexable: !noindex && site().indexable };
}

/**
 * A page record's words drawn through the code pages' own assembly, so a record and a code page cannot
 * drift apart. `service` is the record's fields over the code page's price anchor and examples.
 */
export interface RecordParts {
  service: SeoServiceContent;
  /** The record's own sections as prose paragraphs, after its introduction. */
  sections: string[];
  /** A revision's own title leads, instead of the price-first opening. */
  ownOpening?: boolean;
  preview?: boolean;
  /** A suburb the code lists no page for. */
  suburb?: SeoSuburb;
}

// ---- T2: service x city -------------------------------------------------

export function renderServiceCity(
  citySlug: string,
  serviceSlug: string,
  opts?: { indexable?: boolean; version?: WebsitePageVersion; record?: RecordParts },
): RenderResult {
  const city = content.getCity(citySlug);
  const coded = content.getService(serviceSlug);
  const service = opts?.record?.service ?? coded;
  if (!city || !service) throw new Error(`no page for ${citySlug}/${serviceSlug}`);

  const v = { service: service.label, place: city.name, city: city.name };
  const canonical = absUrl(`${citySlug}/${serviceSlug}`);

  const title = subst(service.metaTitleTemplate, v);
  const metaDescription = subst(service.metaDescriptionTemplate, v);
  const priceFirst = opts?.version === 'price-first';
  const h1 =
    priceFirst && !opts?.record?.ownOpening
      ? PRICE_FIRST.service.h1(service.label, city.name)
      : subst(service.h1Template, v);
  const intro = subst(service.intro, v);

  const suburbs = content.getSuburbs(citySlug);
  const siblings = content.listServices().filter((s) => s.slug !== service.slug);

  const hero = heroSection({
    eyebrow: `${service.label} · ${city.name}`,
    h1,
    intro,
  });

  const introSection = proseSection([
    `                <p>${escapeHtml(intro)}</p>`,
    ...(opts?.record?.sections ?? []),
    `                <p>Whether it is a quick fix or a full project, ${escapeHtml(SEO_BRAND.name)} matches you with vetted, insured ${escapeHtml(service.label.toLowerCase())} specialists working right across ${escapeHtml(city.name)}. You get a fixed price agreed up front, a tradesperson who turns up when they say they will, and a finish that is guaranteed.</p>`,
    `                <p><a href="/${escapeHtml(citySlug)}">All ${escapeHtml(city.name)} services</a> &middot; ${escapeHtml(SEO_BRAND.insured)} &middot; work guaranteed.</p>`,
  ]);

  // A trade the code has no page for has no suburb pages to link to.
  const suburbMesh = !coded
    ? ''
    : linkMeshSection(
        `${service.label} in your area`,
        `We cover ${service.label.toLowerCase()} jobs right across ${city.name}. Choose your neighbourhood:`,
        suburbs.map((sub) => ({
          href: `/${citySlug}/${serviceSlug}/${sub.slug}`,
          label: `${service.label} in ${sub.name}`,
        })),
        'chips',
      );

  const siblingMesh = linkMeshSection(
    `Other services in ${city.name}`,
    null,
    siblings.map((s) => ({
      href: `/${citySlug}/${s.slug}`,
      label: `${s.label} in ${city.name}`,
    })),
    'linkgrid',
  );

  const faq = pageFaqs(service);
  const bodyHtml = [
    hero,
    introSection,
    howItWorksSection(),
    benefitsCards(service.benefits, v),
    pricingSection(service, city.name, v),
    // Mid-page CTA — catch the visitor the moment the price convinces them.
    ctaBlock(
      `Ready for a fixed ${service.label.toLowerCase()} price in ${city.name}?`,
      'Send a photo and a few details — most quotes come back the same day, with no obligation.',
    ),
    showcaseSlot(),
    socialProofBand(city.name),
    faqBlocks(faq, v),
    suburbMesh,
    siblingMesh,
    ctaBlock(
      `Book ${service.label.toLowerCase()} in ${city.name}`,
      'Send us the details and we will come back with a clear fixed price, usually the same day.',
    ),
  ]
    .filter(Boolean)
    .join('\n');

  const jsonLdBlocks = [
    localBusinessLd(city),
    serviceLd(`${service.label} in ${city.name}`, city.name, intro),
    faqLd(faq, v),
    breadcrumbLd([
      { name: SEO_BRAND.name, url: SEO_BRAND.url },
      { name: city.name, url: absUrl(citySlug) },
      { name: service.label, url: canonical },
    ]),
  ];

  return finalize(
    {
      title,
      metaDescription,
      canonicalUrl: canonical,
      jsonLdBlocks,
      bodyHtml,
      ctaHref: quoteHref(citySlug, serviceSlug),
      waHref: waLink(city.name, service.label, canonical),
      // Rollout gate: T2 is indexable only when its trade is published.
      forceNoindex: opts?.indexable === false,
      ...(opts?.record?.preview ? { preview: true } : {}),
      // Both versions are the one page to a search engine: the same canonical address, tagged by version.
      pageVersion: opts?.version ? websiteVersionToken('service', opts.version) : '',
    },
    faq.length,
  );
}

// ---- T3: job x suburb ---------------------------------------------------

export function renderJobSuburb(
  citySlug: string,
  serviceSlug: string,
  suburbSlug: string,
  opts?: { indexable?: boolean; record?: RecordParts },
): RenderResult {
  const city = content.getCity(citySlug);
  const coded = content.getService(serviceSlug);
  const service = opts?.record?.service ?? coded;
  const listed = content.getSuburb(citySlug, suburbSlug);
  const suburb = listed ?? opts?.record?.suburb;
  if (!city || !service || !suburb) throw new Error(`no page for ${citySlug}/${serviceSlug}/${suburbSlug}`);

  const v = { service: service.label, place: suburb.name, city: city.name };
  const canonical = absUrl(`${citySlug}/${serviceSlug}/${suburbSlug}`);

  const title = subst(service.metaTitleTemplate, v);
  const metaDescription = subst(service.metaDescriptionTemplate, v);
  const h1 = subst(service.h1Template, v);
  const intro = subst(service.intro, v);

  const nearby: SeoSuburb[] = content.getSuburbs(citySlug).filter((s) => s.slug !== suburb.slug);
  const otherServices: SeoServiceContent[] = content.listServices().filter((s) => s.slug !== service.slug);

  const hero = heroSection({
    eyebrow: `${service.label} · ${suburb.name}, ${city.name}`,
    h1,
    intro,
  });

  const localised = proseSection([
    `                <p>${escapeHtml(intro)}</p>`,
    ...(opts?.record?.sections ?? []),
    `                <p>Looking for a reliable ${escapeHtml(service.label.toLowerCase())} in ${escapeHtml(suburb.name)}? ${escapeHtml(SEO_BRAND.name)} covers ${escapeHtml(suburb.name)}${suburb.postcodeArea ? ` (${escapeHtml(suburb.postcodeArea)})` : ''} and the surrounding ${escapeHtml(city.name)} area. Our tradespeople know the local streets and housing, turn up on time, and give you a fixed price before starting so there are no surprises.</p>`,
    `                <p>Whether it is a small repair or a bigger project in ${escapeHtml(suburb.name)}, you get the same promise every time: a clear quote, ${escapeHtml(SEO_BRAND.insured)} cover, and a job that is not finished until you are happy with it.</p>`,
    // A trade the code has no page for may have no page for the whole city, so only the city hub is linked.
    `                <p>${coded ? `<a href="/${escapeHtml(citySlug)}/${escapeHtml(serviceSlug)}">All ${escapeHtml(service.label.toLowerCase())} in ${escapeHtml(city.name)}</a> &middot; ` : ''}<a href="/${escapeHtml(citySlug)}">${escapeHtml(city.name)} home services</a></p>`,
  ]);

  const coverageLine = `We cover ${service.label.toLowerCase()} across ${suburb.name}${suburb.postcodeArea ? ` and the ${suburb.postcodeArea} postcode area` : ''} — and every neighbouring part of ${city.name}:`;

  // A trade the code has no page for has no neighbouring suburb pages, and a suburb the code lists no page
  // for has no other-trade pages: link only to pages that are built.
  const nearbyMesh = !coded
    ? ''
    : linkMeshSection(
        `${service.label} near ${suburb.name}`,
        coverageLine,
        nearby.slice(0, 12).map((s) => ({
          href: `/${citySlug}/${serviceSlug}/${s.slug}`,
          label: `${service.label} in ${s.name}`,
        })),
        'chips',
      );

  // A record's suburb page links the city's service pages whether or not the code lists the suburb, so the
  // links its draft is checked for are the same for every suburb and all of them are built.
  const suburbLinks = listed && !opts?.record;
  const otherServicesMesh = linkMeshSection(
    suburbLinks ? `Other trades in ${suburb.name}` : `Other services in ${city.name}`,
    null,
    otherServices.slice(0, 12).map((s) => ({
      href: suburbLinks ? `/${citySlug}/${s.slug}/${suburbSlug}` : `/${citySlug}/${s.slug}`,
      label: suburbLinks ? `${s.label} in ${suburb.name}` : `${s.label} in ${city.name}`,
    })),
    'linkgrid',
  );

  const faq = pageFaqs(service);
  const bodyHtml = [
    hero,
    localised,
    howItWorksSection(),
    benefitsCards(service.benefits, v),
    pricingSection(service, suburb.name, v),
    // Mid-page CTA — catch the visitor the moment the price convinces them.
    ctaBlock(
      `Ready for a fixed ${service.label.toLowerCase()} price in ${suburb.name}?`,
      'Send a photo and a few details — most quotes come back the same day, with no obligation.',
    ),
    showcaseSlot(),
    socialProofBand(suburb.name),
    faqBlocks(faq, v),
    nearbyMesh,
    otherServicesMesh,
    ctaBlock(
      `Book ${service.label.toLowerCase()} in ${suburb.name}`,
      `Tell us about your job in ${suburb.name} and we will send a fixed quote, usually the same day.`,
    ),
  ]
    .filter(Boolean)
    .join('\n');

  const jsonLdBlocks = [
    localBusinessLd(city, suburb.name),
    serviceLd(`${service.label} in ${suburb.name}`, `${suburb.name}, ${city.name}`, intro),
    faqLd(faq, v),
    breadcrumbLd([
      { name: SEO_BRAND.name, url: SEO_BRAND.url },
      { name: city.name, url: absUrl(citySlug) },
      ...(coded ? [{ name: service.label, url: absUrl(`${citySlug}/${serviceSlug}`) }] : []),
      { name: suburb.name, url: canonical },
    ]),
  ];

  return finalize(
    {
      title,
      metaDescription,
      canonicalUrl: canonical,
      jsonLdBlocks,
      bodyHtml,
      ctaHref: quoteHref(citySlug, serviceSlug, suburbSlug),
      waHref: waLink(suburb.name, service.label, canonical),
      // Rollout gate: suburb pages ship as noindex,follow until enriched.
      forceNoindex: opts?.indexable === false,
      ...(opts?.record?.preview ? { preview: true } : {}),
    },
    faq.length,
  );
}

// ---- sitemap ------------------------------------------------------------

export function renderSitemapXml(
  publishedByCity?: Map<string, Set<string>>,
  opts?: { includeSuburbs?: boolean },
  overlay?: PageOverlay,
): string {
  // One catalogue for the sitemap, llms.txt, llms-full.txt and the homepage's link block:
  // homepage, the audience pages, then each launched city's hub and its published service pages
  // (suburb pages only when they are indexable — they ship noindex during rollout, so a noindex
  // URL never appears here). See site-pages.ts.
  const urls = sitePagePaths(publishedByCity, { includeSuburbs: opts?.includeSuburbs === true }, overlay).map(
    (p) => `    <url><loc>${escapeHtml(absUrl(p))}</loc></url>`,
  );

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`;
}

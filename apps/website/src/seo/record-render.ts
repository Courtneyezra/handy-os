/**
 * The page renderer the web service runs for page records (HAO-1300, part growth-page-records). A record
 * holds the fields of a code-built service page for a trade in a city or in one suburb; it is drawn in the
 * same layout as those pages, through the same parts, quote links, attribution tags and facts tokens, so
 * a record is indistinguishable from a page written in code. The build bundles this file as a server
 * module beside the pages (`build-server.ts`); the module is never served.
 *
 * Pure string work: no network, no clock. What the web service decides (which record, which version,
 * whether the API answered) is in `deploy/railway/web.mjs`.
 */
import {
  SEO_THIN_CONTENT,
  pageOwnWordCount,
  pageRecordPath,
  pageTradeSlug,
  websiteVersionToken,
  type PageDraftFields,
} from '@handy-os/contracts';
import { SEO_BRAND, type SeoCity, type SeoServiceContent, type SeoSuburb } from './contract';
import { content } from './content';
import {
  benefitsCards,
  breadcrumbLd,
  ctaBlock,
  faqBlocks,
  faqLd,
  finalize,
  firstSentence,
  heroSection,
  howItWorksSection,
  isThinContent,
  linkMeshSection,
  localBusinessLd,
  pageFaqs,
  proseSection,
  quoteHref,
  serviceLd,
  socialProofBand,
  subst,
  waLink,
} from './render';
import { PRICE_FIRST } from '../content/page-tests';
import { escapeHtml } from '../html';
import { showcaseSlot } from '../pages/showcase';
import { absUrl } from './site-pages';
import { readSiteConfig, useSiteConfig } from '../config';

/** Give the bundle the deployment's own variables; the web service passes its environment. */
export function configureSite(env: Record<string, string | undefined>): void {
  useSiteConfig(readSiteConfig(env));
}

export interface RecordPage {
  html: string;
  /** The address the page is for, and its one canonical address. */
  path: string;
  /** Whether a search engine may index it: false for a preview and for a page too thin to rank. */
  indexable: boolean;
}

export interface RecordRenderOptions {
  /** Version B of a trade-in-a-city page's test, tagged as such. */
  version?: 'price-first';
  /** With version B: the page's own words stay, as in a revision approved to be version B; otherwise the opening leads with the fixed price. */
  ownOpening?: boolean;
  /** The founder's preview: never indexable. */
  preview?: boolean;
}

const titleCase = (text: string): string =>
  text
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');

/** A record's fields in the shape of a code service page. A trade the code has a page for keeps its label. */
function serviceOf(fields: PageDraftFields): SeoServiceContent {
  const slug = pageTradeSlug(fields.trade);
  return {
    slug,
    label: content.getService(slug)?.label ?? titleCase(fields.trade),
    h1Template: fields.title,
    metaTitleTemplate: fields.title,
    metaDescriptionTemplate: fields.metaDescription,
    intro: fields.intro,
    benefits: fields.benefits,
    faq: fields.faq,
  };
}

const cityOf = (fields: PageDraftFields): SeoCity | undefined =>
  content.listCities().find((c) => c.name.toLowerCase() === fields.city.trim().toLowerCase());

/** The pieces of a draw that do not change with the visitor, used by the sitemap and llms.txt too. */
function describe(fields: PageDraftFields) {
  const city = cityOf(fields);
  if (!city) return null;
  const service = serviceOf(fields);
  const suburb: SeoSuburb | null =
    fields.suburb === null
      ? null
      : (content.getSuburbs(city.slug).find((s) => s.name.toLowerCase() === fields.suburb!.toLowerCase()) ?? {
          slug: pageRecordPath(fields).split('/')[3]!,
          name: fields.suburb,
          citySlug: city.slug,
        });
  const place = suburb?.name ?? city.name;
  const v = { service: service.label, place, city: city.name };
  const path = pageRecordPath(fields);
  return { city, service, suburb, place, v, path };
}

/** The sections of the record's own words, each a heading and its paragraph. */
function ownSections(fields: PageDraftFields, v: { service: string; place: string; city: string }): string[] {
  return fields.sections.flatMap((section) => [
    `                <h2>${escapeHtml(subst(section.heading, v))}</h2>`,
    `                <p>${escapeHtml(subst(section.body, v))}</p>`,
  ]);
}

/**
 * Draw a record, or null when it cannot be drawn as a page worth serving: a city the website does not
 * list, or a page too thin to index (a record clears the guard when drafted and when approved, so a thin
 * one has been altered or the bar has risen; it is then left to the code page, or a 404).
 */
export function renderPageRecord(fields: PageDraftFields, opts: RecordRenderOptions = {}): RecordPage | null {
  const d = describe(fields);
  if (!d) return null;
  const { city, service, suburb, place, v, path } = d;
  if (
    pageOwnWordCount(fields) < SEO_THIN_CONTENT.minVisibleWords ||
    fields.faq.length < SEO_THIN_CONTENT.minFaqItems
  )
    return null;

  const canonical = absUrl(path);
  const title = subst(fields.title, v);
  const metaDescription = subst(fields.metaDescription, v);
  const intro = subst(fields.intro, v);
  // Version B is written for a trade in a city only: a suburb has no test.
  const versionB = opts.version === 'price-first' && suburb === null;
  const h1 = versionB && !opts.ownOpening ? PRICE_FIRST.service.h1(service.label, place) : title;

  const hero = heroSection({
    eyebrow: suburb ? `${service.label} · ${suburb.name}, ${city.name}` : `${service.label} · ${city.name}`,
    h1,
    intro,
  });
  const prose = proseSection([
    `                <p>${escapeHtml(intro)}</p>`,
    ...ownSections(fields, v),
    suburb
      ? `                <p><a href="/${escapeHtml(city.slug)}/${escapeHtml(service.slug)}">All ${escapeHtml(service.label.toLowerCase())} in ${escapeHtml(city.name)}</a> &middot; <a href="/${escapeHtml(city.slug)}">${escapeHtml(city.name)} home services</a></p>`
      : `                <p><a href="/${escapeHtml(city.slug)}">All ${escapeHtml(city.name)} services</a> &middot; ${escapeHtml(SEO_BRAND.insured)} &middot; work guaranteed.</p>`,
  ]);
  const places = content.getSuburbs(city.slug).filter((s) => s.slug !== suburb?.slug);
  const placeMesh = linkMeshSection(
    suburb ? `${service.label} near ${suburb.name}` : `${service.label} in your area`,
    suburb
      ? `We cover ${service.label.toLowerCase()} across ${suburb.name} and every neighbouring part of ${city.name}:`
      : `We cover ${service.label.toLowerCase()} jobs right across ${city.name}. Choose your neighbourhood:`,
    places.slice(0, 12).map((s) => ({
      href: `/${city.slug}/${service.slug}/${s.slug}`,
      label: `${service.label} in ${s.name}`,
    })),
    'chips',
  );
  const siblings = content
    .listServices()
    .filter((s) => s.slug !== service.slug)
    .slice(0, 12);
  const siblingMesh = linkMeshSection(
    suburb ? `Other trades in ${suburb.name}` : `Other services in ${city.name}`,
    null,
    siblings.map((s) => ({
      href: suburb ? `/${city.slug}/${s.slug}/${suburb.slug}` : `/${city.slug}/${s.slug}`,
      label: `${s.label} in ${place}`,
    })),
    'linkgrid',
  );

  const faq = pageFaqs(service);
  const bodyHtml = [
    hero,
    prose,
    howItWorksSection(),
    benefitsCards(service.benefits, v),
    ctaBlock(
      `Ready for a fixed ${service.label.toLowerCase()} price in ${place}?`,
      'Send a photo and a few details — most quotes come back the same day, with no obligation.',
    ),
    showcaseSlot(),
    socialProofBand(place),
    faqBlocks(faq, v),
    placeMesh,
    siblingMesh,
    ctaBlock(
      `Book ${service.label.toLowerCase()} in ${place}`,
      'Send us the details and we will come back with a clear fixed price, usually the same day.',
    ),
  ]
    .filter(Boolean)
    .join('\n');

  const jsonLdBlocks = [
    localBusinessLd(city, suburb?.name),
    serviceLd(`${service.label} in ${place}`, suburb ? `${suburb.name}, ${city.name}` : city.name, intro),
    faqLd(faq, v),
    breadcrumbLd([
      { name: SEO_BRAND.name, url: SEO_BRAND.url },
      { name: city.name, url: absUrl(city.slug) },
      ...(suburb ? [{ name: service.label, url: absUrl(`${city.slug}/${service.slug}`) }] : []),
      { name: suburb?.name ?? service.label, url: canonical },
    ]),
  ];

  const thin = isThinContent(bodyHtml, faq.length).thin;
  const indexable = !thin && !opts.preview;
  const result = finalize(
    {
      title,
      metaDescription,
      canonicalUrl: canonical,
      jsonLdBlocks,
      bodyHtml,
      ctaHref: quoteHref(city.slug, service.slug, suburb?.slug),
      waHref: waLink(place, service.label, canonical),
      forceNoindex: !indexable,
      // A trade in a city is a service page of the page test: the standard page is untagged here and the web
      // service tags it for a visitor it places in the test, as for a code page. A suburb has no test.
      ...(suburb ? {} : { pageVersion: versionB ? websiteVersionToken('service', 'price-first') : '' }),
    },
    faq.length,
  );
  return { html: result.html, path, indexable };
}

// ---------------------------------------------------------------- the crawler files

/** Pages that are published and may be indexed, by their address. */
export function indexablePaths(records: readonly { fields: PageDraftFields }[]): string[] {
  const paths: string[] = [];
  for (const { fields } of records) {
    const page = renderPageRecord(fields);
    if (page?.indexable && !paths.includes(page.path)) paths.push(page.path);
  }
  return paths;
}

/** The built sitemap with each indexable record added once, a record on a listed address not twice. */
export function sitemapWithRecords(xml: string, records: readonly { fields: PageDraftFields }[]): string {
  const extra = indexablePaths(records)
    .filter((path) => !xml.includes(`<loc>${escapeHtml(absUrl(path))}</loc>`))
    .map((path) => `    <url><loc>${escapeHtml(absUrl(path))}</loc></url>`);
  return extra.length ? xml.replace('</urlset>', `${extra.join('\n')}\n</urlset>`) : xml;
}

/**
 * llms.txt, and llms-full.txt when `full`, with the records added after the built text: a link to each
 * (with its opening sentence), and for the full file the words of the page. A record on an address the
 * text already names is not listed twice.
 */
export function llmsWithRecords(
  text: string,
  records: readonly { fields: PageDraftFields }[],
  full: boolean,
): string {
  const lines: string[] = [];
  const listed = new Set<string>();
  for (const { fields } of records) {
    const d = describe(fields);
    const page = renderPageRecord(fields);
    if (!d || !page?.indexable) continue;
    const url = absUrl(page.path);
    if (text.includes(`(${url})`) || text.includes(`URL: ${url}`) || listed.has(url)) continue;
    listed.add(url);
    const title = subst(fields.title, d.v);
    if (full) {
      lines.push(
        `### ${title}`,
        '',
        `URL: ${url}`,
        '',
        subst(fields.intro, d.v),
        '',
        ...fields.sections.flatMap((s) => [`${subst(s.heading, d.v)}: ${subst(s.body, d.v)}`, '']),
        'What you get:',
        '',
        ...fields.benefits.map((b) => `- ${subst(b, d.v)}`),
        '',
        'Questions customers ask:',
        '',
        ...fields.faq.flatMap((f) => [`- Q: ${subst(f.q, d.v)}`, `  A: ${subst(f.a, d.v)}`]),
        '',
      );
    } else {
      lines.push(`- [${title}](${url}): ${firstSentence(subst(fields.intro, d.v))}`);
    }
  }
  if (!lines.length) return text;
  const more = `## More pages\n\n${lines.join('\n')}\n`;
  // llms.txt ends with its Optional section by convention, so the pages go before it.
  const optional = text.indexOf('\n## Optional');
  if (!full && optional >= 0) return `${text.slice(0, optional)}\n${more}${text.slice(optional)}`;
  return `${text.replace(/\n+$/, '')}\n\n${more}`;
}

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
  pageRecordPath,
  pageTargetProblem,
  pageThinProblems,
  pageTradeSlug,
  PublicPageRecordsView,
  type PageDraftFields,
} from '@handy-os/contracts';
import { type SeoCity, type SeoServiceContent, type SeoSuburb } from './contract';
import { content } from './content';
import { renderJobSuburb, renderServiceCity, renderSitemapXml, subst } from './render';
import { renderLlmsFullTxt, renderLlmsTxt } from './llms';
import { PUBLISHED_TRADES, ROLLOUT } from './rollout';
import { escapeHtml } from '../html';
import type { PageOverlay } from './site-pages';
import { readSiteConfig, useSiteConfig } from '../config';

/** Give the bundle the deployment's own variables; the web service passes its environment. */
export function configureSite(env: Record<string, string | undefined>): void {
  useSiteConfig(readSiteConfig(env));
}

/** The service's check of the API's answer: the whole view, or null when any part of it is not a record. */
export function readRecordsView(value: unknown): PublicPageRecordsView | null {
  const parsed = PublicPageRecordsView.safeParse(value);
  if (!parsed.success) return null;
  // A record at a path its fields do not make, or two at one path, is a bad answer, not a page to draw.
  const sound = (records: { path: string; fields: PageDraftFields }[]) =>
    new Set(records.map((r) => r.path)).size === records.length &&
    records.every((r) => r.path === pageRecordPath(r.fields));
  return sound(parsed.data.published) && sound(parsed.data.revisions) ? parsed.data : null;
}

export interface RecordPage {
  html: string;
  /** The address the page is for, and its one canonical address. */
  path: string;
  /** Whether a search engine may index it: false for a preview, a thin page and a deployment that is not live. */
  indexable: boolean;
}

export interface RecordRenderOptions {
  /** Version B of a trade-in-a-city page's test, tagged as such. */
  version?: 'price-first';
  /** With version B: the page's own words stay, as in a revision approved to be version B; otherwise the opening leads with the fixed price. */
  ownOpening?: boolean;
  /** The founder's preview: never indexable, never counted. */
  preview?: boolean;
}

const titleCase = (text: string): string =>
  text
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');

/** A record's fields in the shape of a code service page; a trade the code has a page for keeps its price anchor and label. */
function serviceOf(fields: PageDraftFields): SeoServiceContent {
  const slug = pageTradeSlug(fields.trade);
  const coded = content.getService(slug);
  return {
    ...(coded?.priceFrom ? { priceFrom: coded.priceFrom } : {}),
    ...(coded?.priceExamples ? { priceExamples: coded.priceExamples } : {}),
    slug,
    label: coded?.label ?? titleCase(fields.trade),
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

/** The sections of the record's own words, each a heading and its paragraph. */
function ownSections(fields: PageDraftFields, v: { service: string; place: string; city: string }): string[] {
  return fields.sections.flatMap((section) => [
    `                <h2>${escapeHtml(subst(section.heading, v))}</h2>`,
    `                <p>${escapeHtml(subst(section.body, v))}</p>`,
  ]);
}

/**
 * Draw a record through the code pages' own assembly, or null when it cannot be drawn as a page worth
 * serving: a city the website does not list, an address no page has, or a page too thin to index. A record
 * clears the guard when drafted and when approved, so a thin one has been altered or the bar has risen; it
 * is then left to the code page, or a 404.
 */
export function renderPageRecord(fields: PageDraftFields, opts: RecordRenderOptions = {}): RecordPage | null {
  const city = cityOf(fields);
  if (!city || pageTargetProblem(fields) || pageThinProblems(fields).length) return null;
  const path = pageRecordPath(fields);
  const [, citySlug, serviceSlug, suburbSlug] = path.split('/') as [string, string, string, string?];
  const service = serviceOf(fields);
  const suburb: SeoSuburb | undefined =
    fields.suburb === null
      ? undefined
      : (content.getSuburbs(city.slug).find((s) => s.name.toLowerCase() === fields.suburb!.toLowerCase()) ?? {
          slug: suburbSlug!,
          name: fields.suburb,
          citySlug: city.slug,
        });
  const place = suburb?.name ?? city.name;
  const sections = ownSections(fields, { service: service.label, place, city: city.name });
  const record = {
    service,
    sections,
    ...(opts.ownOpening ? { ownOpening: true } : {}),
    ...(opts.preview ? { preview: true } : {}),
    ...(suburb ? { suburb } : {}),
  };
  const result = suburb
    ? renderJobSuburb(citySlug, serviceSlug, suburb.slug, { indexable: true, record })
    : renderServiceCity(citySlug, serviceSlug, {
        indexable: true,
        ...(opts.version ? { version: 'price-first' as const } : {}),
        record,
      });
  if (result.thin) return null;
  return { html: result.html, path, indexable: result.indexable };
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

/**
 * The published records as the one overlay the sitemap and both AI files read: each indexable record once, by
 * address, the first of two at one address winning.
 */
export function pageOverlay(records: readonly { fields: PageDraftFields }[]): PageOverlay {
  const overlay: PageOverlay = new Map();
  for (const { fields } of records) {
    const page = renderPageRecord(fields);
    // The catalogue's own addresses have no leading slash.
    const path = page?.path.replace(/^\//, '');
    if (!page?.indexable || !path || overlay.has(path)) continue;
    const city = cityOf(fields)!;
    overlay.set(path, {
      path,
      city,
      place: fields.suburb ?? city.name,
      service: serviceOf(fields),
      sections: fields.sections,
    });
  }
  return overlay;
}

/**
 * sitemap.xml, llms.txt and llms-full.txt with the records in them, all made from the website's one page
 * catalogue and one overlay, so a taken-over page keeps its code-sourced price examples and questions and
 * leaves no old title or summary behind, and the three files list the same pages.
 */
export function crawlerFiles(records: readonly { fields: PageDraftFields }[]): {
  sitemap: string;
  llms: string;
  llmsFull: string;
} {
  const overlay = pageOverlay(records);
  return {
    sitemap: renderSitemapXml(PUBLISHED_TRADES, { includeSuburbs: ROLLOUT.T3_INDEXABLE }, overlay),
    llms: renderLlmsTxt(PUBLISHED_TRADES, overlay),
    llmsFull: renderLlmsFullTxt(PUBLISHED_TRADES, overlay),
  };
}

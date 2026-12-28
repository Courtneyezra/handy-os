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
import { firstSentence, renderJobSuburb, renderServiceCity, subst } from './render';
import { escapeHtml } from '../html';
import { absUrl } from './site-pages';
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

/** The built sitemap with each indexable record added once, a record on a listed address not twice. */
export function sitemapWithRecords(xml: string, records: readonly { fields: PageDraftFields }[]): string {
  const extra = indexablePaths(records)
    .filter((path) => !xml.includes(`<loc>${escapeHtml(absUrl(path))}</loc>`))
    .map((path) => `    <url><loc>${escapeHtml(absUrl(path))}</loc></url>`);
  return extra.length ? xml.replace('</urlset>', `${extra.join('\n')}\n</urlset>`) : xml;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * llms.txt, and llms-full.txt when `full`, with the records in them: a record on an address the built text
 * already lists takes that entry's place, so the old title, summary and words are not left beside the
 * published page; any other record is added after the built text, with its opening sentence, or for the
 * full file its words.
 */
export function llmsWithRecords(
  text: string,
  records: readonly { fields: PageDraftFields }[],
  full: boolean,
): string {
  let out = text;
  const added: string[] = [];
  const seen = new Set<string>();
  for (const { fields } of records) {
    const page = renderPageRecord(fields);
    if (!page?.indexable || seen.has(page.path)) continue;
    seen.add(page.path);
    const city = cityOf(fields)!;
    const place = fields.suburb ?? city.name;
    const v = { service: serviceOf(fields).label, place, city: city.name };
    const url = absUrl(page.path);
    const title = subst(fields.title, v);
    const entry = full
      ? [
          `### ${title}`,
          '',
          `URL: ${url}`,
          '',
          subst(fields.intro, v),
          '',
          ...fields.sections.flatMap((s) => [`${subst(s.heading, v)}: ${subst(s.body, v)}`, '']),
          'What you get:',
          '',
          ...fields.benefits.map((b) => `- ${subst(b, v)}`),
          '',
          'Questions customers ask:',
          '',
          ...fields.faq.flatMap((f) => [`- Q: ${subst(f.q, v)}`, `  A: ${subst(f.a, v)}`]),
          '',
        ].join('\n')
      : `- [${title}](${url}): ${firstSentence(subst(fields.intro, v))}`;
    if (full) {
      const at = out.indexOf(`\nURL: ${url}\n`);
      if (at >= 0) {
        const start = out.lastIndexOf('\n### ', at) + 1;
        const next = out.slice(at).search(/\n#{2,3} /);
        out = out.slice(0, start) + entry + (next >= 0 ? out.slice(at + next) : '');
        continue;
      }
    } else {
      const line = new RegExp(`^- \\[[^\\]]*\\]\\(${escapeRegExp(url)}\\):.*$`, 'm');
      if (line.test(out)) {
        out = out.replace(line, () => entry);
        continue;
      }
    }
    added.push(entry);
  }
  if (!added.length) return out;
  const more = `## More pages\n\n${added.join('\n')}\n`;
  // llms.txt ends with its Optional section by convention, so the pages go before it.
  const optional = out.indexOf('\n## Optional');
  if (!full && optional >= 0) return `${out.slice(0, optional)}\n${more}${out.slice(optional)}`;
  return `${out.replace(/\n+$/, '')}\n\n${more}`;
}

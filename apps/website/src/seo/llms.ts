/**
 * /llms.txt and /llms-full.txt — the site as an AI answer engine reads it.
 *
 * llms.txt follows the llms.txt convention (https://llmstxt.org): an H1, a blockquote summary,
 * short fact paragraphs, then H2 sections of `- [name](url): one line`, with an `## Optional`
 * section last. llms-full.txt carries the fuller text of the same pages.
 *
 * Every link is a page from site-pages.ts, the catalogue the sitemap is built from, so nothing here
 * can point at a page the sitemap does not list; every figure is BRAND_FACTS or the service pages'
 * own copy through the renderer's token substitution, so nothing here can drift from the pages or
 * the JSON-LD.
 */
import { BRAND_FACTS, BRAND_CITIES, brandSummary } from '../facts';
import { SEO_BRAND, type SeoCity, type SeoServiceContent } from './contract';
import { firstSentence, pageFaqs, subst } from './render';
import { ROLLOUT } from './rollout';
import {
  audiencePages,
  absUrl,
  cityPageTitle,
  launchedCityPages,
  type CityPages,
  type PageOverlay,
  type PageOverlayEntry,
} from './site-pages';
import { whatsappUrl as businessWhatsAppUrl } from '../facts';

const home = (): string => absUrl('');

function tokens(city: SeoCity, service: SeoServiceContent, place: string = city.name) {
  return { service: service.label, place, city: city.name };
}

function cityHubLine(city: SeoCity): string {
  const areas = BRAND_FACTS.cities[city.slug as keyof typeof BRAND_FACTS.cities];
  const near = areas ? ` across ${areas.neighbourhoods.slice(0, 3).join(', ')} and all of ${city.name}` : '';
  return `Local handyman in ${city.name}${near}: trusted, vetted handymen for repairs, painting, gutters and home improvements. ${SEO_BRAND.insured}. Free fixed quote.`;
}

/** The insurance, guarantee and vetting facts describe the handyman service; the tree pages claim none of them and say nothing of tree cover. */
const TREE_EXCLUDED = (): string => (ROLLOUT.TREE_PUBLISHED ? ' (handyman service information)' : '');

function factLines(): string[] {
  const cities = BRAND_CITIES.map((c) => `${c.name} (${c.county}, ${c.postcodeArea} postcodes)`).join('; ');
  return [
    `- Brand: ${BRAND_FACTS.name}`,
    `- Cities served: ${cities}`,
    `- Insurance: ${BRAND_FACTS.insuredAmount + ' public-liability insurance'}${TREE_EXCLUDED()}`,
    `- Guarantee: ${BRAND_FACTS.guarantee}${TREE_EXCLUDED()}`,
    `- Team: ${BRAND_FACTS.vetting}${TREE_EXCLUDED()}`,
    `- Quotes: fixed price agreed in writing before work starts, no call-out charge; photos of the finished job`,
    `- Website: ${BRAND_FACTS.url}`,
  ];
}

function contactLines(): string[] {
  return [
    `- [Get a quote](${home()}): send a photo or short video of the job and get a fixed price in minutes.`,
    `- WhatsApp: ${businessWhatsAppUrl()}`,
    `- Phone: ${BRAND_FACTS.phoneDisplay}`,
  ];
}

function overlayLine(entry: PageOverlayEntry): string {
  const v = tokens(entry.city, entry.service, entry.place);
  return `- [${subst(entry.service.h1Template, v)}](${absUrl(entry.path)}): ${firstSentence(subst(entry.service.intro, v))}`;
}

function cityLinkSection(cp: CityPages, overlay?: PageOverlay): string[] {
  const lines = [
    `## ${cp.city.name}`,
    '',
    `- [${cityPageTitle(cp.city)}](${absUrl(cp.hubPath)}): ${cityHubLine(cp.city)}`,
  ];
  for (const sp of cp.services) {
    const taken = overlay?.get(sp.path);
    if (taken) {
      lines.push(overlayLine(taken));
      continue;
    }
    const v = tokens(cp.city, sp.service);
    lines.push(
      `- [${subst(sp.service.h1Template, v)}](${absUrl(sp.path)}): ${firstSentence(subst(sp.service.intro, v))}`,
    );
  }
  return lines;
}

/** The overlay's pages the built catalogue has no entry for, in the overlay's order. */
function unlisted(cities: CityPages[], overlay?: PageOverlay): PageOverlayEntry[] {
  if (!overlay) return [];
  const listed = new Set(cities.flatMap((cp) => [cp.hubPath, ...cp.services.map((sp) => sp.path)]));
  return [...overlay.values()].filter((entry) => !listed.has(entry.path));
}

/**
 * The llms.txt document for the pages currently published. A published record takes the place of the
 * catalogue's entry at its address and one with no entry is listed under More pages (see `PageOverlay`).
 */
export function renderLlmsTxt(publishedByCity?: Map<string, Set<string>>, overlay?: PageOverlay): string {
  const cities = launchedCityPages(publishedByCity);
  const out: string[] = [
    `# ${BRAND_FACTS.name}`,
    '',
    `> ${brandSummary()}`,
    '',
    `${BRAND_FACTS.name} is a local, professional handyman and trades company covering ${BRAND_CITIES.map((c) => `${c.name} (${c.county})`).join(' and ')}. Every ${ROLLOUT.TREE_PUBLISHED ? 'handyman and trades ' : ''}job is delivered by ${BRAND_FACTS.vetting.replace(/^Vetted/, 'vetted')}, priced from a photo or video before anyone visits, and backed by a ${BRAND_FACTS.guaranteeShort}. The fuller text of every page below is in [llms-full.txt](${absUrl('llms-full.txt')}).`,
    '',
    ...factLines(),
    '',
  ];
  for (const cp of cities) out.push(...cityLinkSection(cp, overlay), '');
  const more = unlisted(cities, overlay);
  if (more.length) out.push('## More pages', '', ...more.map(overlayLine), '');
  out.push('## For landlords and businesses', '');
  for (const p of audiencePages()) out.push(`- [${p.title}](${absUrl(p.path)}): ${p.summary}`);
  out.push('', '## Contact and quotes', '', ...contactLines(), '');
  out.push(
    '## Optional',
    '',
    `- [llms-full.txt](${absUrl('llms-full.txt')}): the full text of every page above, for engines that want more than a summary.`,
    `- [Sitemap](${absUrl('sitemap.xml')}): every indexable page.`,
    '',
  );
  return out.join('\n');
}

function servicePageText(
  city: SeoCity,
  path: string,
  service: SeoServiceContent,
  taken?: PageOverlayEntry,
): string[] {
  const v = tokens(city, service, taken?.place);
  const lines = [
    `### ${subst(service.h1Template, v)}`,
    '',
    `URL: ${absUrl(path)}`,
    '',
    subst(service.intro, v),
    '',
    ...(taken?.sections ?? []).flatMap((s) => [`${subst(s.heading, v)}: ${subst(s.body, v)}`, '']),
  ];
  if (service.priceFrom) {
    lines.push(`Price: from ${service.priceFrom}, fixed in writing before work starts.`);
    if (service.priceExamples?.length)
      lines.push(`Typical jobs: ${service.priceExamples.map((j) => subst(j, v)).join('; ')}.`);
    lines.push('');
  }
  lines.push('What you get:', '');
  for (const b of service.benefits) lines.push(`- ${subst(b, v)}`);
  lines.push('', 'Questions customers ask:', '');
  for (const f of pageFaqs(service)) lines.push(`- Q: ${subst(f.q, v)}`, `  A: ${subst(f.a, v)}`);
  lines.push('');
  return lines;
}

/** The llms-full.txt document: the text of every page llms.txt links to, a published record's words in place of the code's. */
export function renderLlmsFullTxt(publishedByCity?: Map<string, Set<string>>, overlay?: PageOverlay): string {
  const cities = launchedCityPages(publishedByCity);
  const out: string[] = [
    `# ${BRAND_FACTS.name}: full site text`,
    '',
    `> ${brandSummary()}`,
    '',
    `This file carries the text of the pages listed in [llms.txt](${absUrl('llms.txt')}), for AI answer engines. Figures are the same ones the pages and their structured data carry.`,
    '',
    `## About ${BRAND_FACTS.name}`,
    '',
    ...factLines(),
    '',
    'How to get a quote:',
    '',
    ...BRAND_FACTS.quoteSteps.map((s, i) => `${i + 1}. ${s}`),
    '',
    ...contactLines(),
    '',
  ];
  for (const cp of cities) {
    out.push(
      `## ${cp.city.name}`,
      '',
      `### ${cityPageTitle(cp.city)}`,
      '',
      `URL: ${absUrl(cp.hubPath)}`,
      '',
      cityHubLine(cp.city),
      '',
    );
    for (const sp of cp.services) {
      const taken = overlay?.get(sp.path);
      out.push(...servicePageText(cp.city, sp.path, taken?.service ?? sp.service, taken));
    }
  }
  for (const p of audiencePages()) out.push(`## ${p.title}`, '', `URL: ${absUrl(p.path)}`, '', p.body, '');
  for (const entry of unlisted(cities, overlay))
    out.push(...servicePageText(entry.city, entry.path, entry.service, entry));
  return out.join('\n');
}

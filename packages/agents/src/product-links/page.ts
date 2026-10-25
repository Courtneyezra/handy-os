/**
 * What a product page says about the product, read for scoping: the facts a handyman's quote turns
 * on (what it is, how big and heavy, what assembly or fitting involves, what comes in the box) and
 * the instruction documents it links to, by title and address only.
 *
 * The structured data a retailer publishes comes first: schema.org Product JSON-LD, then OpenGraph
 * and product meta tags. The page's readable text follows, trimmed to a budget, so what the
 * structured data leaves out can still be read. Pure: no network and no model, and nothing kept.
 * Every word in the result is the retailer's, so the caller hands it on as data, never instructions.
 */

export interface ProductPage {
  url: string;
  name: string | null;
  brand: string | null;
  retailer: string | null;
  /** The retailer's price as the page states it; never a price of ours. */
  price: string | null;
  description: string | null;
  /** Dimensions as the page gives them: structured values, then lines of the page that state them. */
  dimensions: string[];
  weight: string[];
  /** Lines of the page about assembly, fitting, installation, fixings or lifting. */
  assembly: string[];
  /** Lines about what comes in the box. */
  included: string[];
  /** Other stated specifications (name: value), from the structured data. */
  specifications: string[];
  /** Instruction or manual documents the page links to, by title and address. */
  instructions: { title: string; url: string }[];
  /** The page's readable text, trimmed to the budget. */
  text: string;
}

export const PAGE_TEXT_BUDGET = 4_000;
const LINE_MAX = 240;
const LIST_MAX = 8;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  pound: '£',
  euro: '€',
  times: '×',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  deg: '°',
  frac12: '½',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const clip = (text: string, max = LINE_MAX) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function attr(tag: string, name: string): string | null {
  const found = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return found ? decodeEntities(found[2] ?? found[3] ?? found[4] ?? '') : null;
}

/** Schema.org nodes of a JSON-LD document, flattened: arrays, `@graph` and nested objects. */
function nodesOf(value: unknown, out: Record<string, unknown>[] = [], depth = 0): Record<string, unknown>[] {
  if (depth > 6 || value == null || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    for (const item of value) nodesOf(item, out, depth + 1);
    return out;
  }
  const node = value as Record<string, unknown>;
  out.push(node);
  for (const child of Object.values(node))
    if (child && typeof child === 'object') nodesOf(child, out, depth + 1);
  return out;
}

const typeIs = (node: Record<string, unknown>, ...types: string[]) => {
  const t = node['@type'];
  const list = Array.isArray(t) ? t : [t];
  return list.some((x) => typeof x === 'string' && types.includes(x.replace(/^.*[/#]/, '')));
};

function text(value: unknown): string | null {
  if (typeof value === 'string') return squash(decodeEntities(value.replace(/<[^>]*>/g, ' '))) || null;
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return text(v.name ?? v['@value'] ?? null);
  }
  return null;
}

/** A schema.org QuantitativeValue (or a bare value) in words: `120 cm`. */
function quantity(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'object') return text(value);
  const v = value as Record<string, unknown>;
  const amount = text(v.value ?? v.name);
  if (!amount) return null;
  const unit = text(v.unitText) ?? text(v.unitCode);
  return unit ? `${amount} ${unit}` : amount;
}

function productLd(html: string): Record<string, unknown> | null {
  const scripts = html.matchAll(
    /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const [, body] of scripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body!.trim());
    } catch {
      continue;
    }
    const product = nodesOf(parsed).find((node) =>
      typeIs(node, 'Product', 'ProductGroup', 'IndividualProduct'),
    );
    if (product) return product;
  }
  return null;
}

function metaTags(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop'))?.toLowerCase();
    const content = attr(tag, 'content');
    if (key && content && !out.has(key)) out.set(key, squash(content));
  }
  return out;
}

/** The page's readable text: scripts, styles and markup removed, block ends kept as line breaks. */
export function readableText(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const stripped = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|dd|dt|ul|ol|table)\s*>/gi, '\n')
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(stripped).split('\n').map(squash).filter(Boolean).join('\n');
}

const RE_DIMENSION =
  /\b(?:dimensions?|height|width|depth|length|size|diameter|thickness|(?:h|w|d)\s*[x×])\b[^\n]{0,40}\d|\d+(?:\.\d+)?\s*(?:mm|cm|m)\b\s*(?:\(?[hwdl]\)?\s*)?[x×]\s*\d/i;
const RE_WEIGHT =
  /\b(?:weight|weighs|max(?:imum)? load|load capacity|holds up to)\b[^\n]{0,40}\d|\d+(?:\.\d+)?\s*(?:kg|kilos?|lbs?)\b/i;
const RE_ASSEMBLY =
  /\b(?:assembl\w*|self[- ]assembly|flat[- ]?pack|install\w*|fitting|fitted|wall[- ]mount\w*|fixings?|screws?|plugs?|brackets?|drill\w*|stud|plasterboard|masonry|two[- ]person|2[- ]person|tools? (?:required|needed)|wired|hardwired|electrician)\b/i;
const RE_INCLUDED = /\b(?:in the box|included|includes|supplied with|comes with|pack contents|what's in)\b/i;
const RE_INSTRUCTIONS =
  /\b(?:instructions?|manuals?|assembly|install\w*|fitting guides?|guides?|leaflet|datasheet)\b/i;

/** Lines of the text that match, short and unique, at most `LIST_MAX`. */
function linesMatching(lines: string[], pattern: RegExp, seen: Set<string>): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (out.length >= LIST_MAX) break;
    if (!pattern.test(line)) continue;
    const short = clip(line);
    if (seen.has(short)) continue;
    seen.add(short);
    out.push(short);
  }
  return out;
}

function instructionLinks(html: string, base: string): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  for (const [whole, inner] of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (out.length >= 5) break;
    const href = attr(whole.slice(0, whole.indexOf('>') + 1), 'href');
    if (!href) continue;
    const title = clip(squash(decodeEntities(inner!.replace(/<[^>]+>/g, ' '))), 120);
    const isPdf = /\.pdf(?:$|[?#])/i.test(href);
    if (!isPdf && !RE_INSTRUCTIONS.test(title)) continue;
    if (!isPdf && !/\b(?:instructions?|manuals?|guides?|leaflet|datasheet)\b/i.test(`${title} ${href}`))
      continue;
    let url: string;
    try {
      url = new URL(href, base).toString();
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url) || out.some((link) => link.url === url)) continue;
    out.push({ title: title || 'document', url });
  }
  return out;
}

/** The product facts a page states, structured data first and its readable text after. */
export function extractProductPage(html: string, url: string, budget = PAGE_TEXT_BUDGET): ProductPage {
  const ld = productLd(html);
  const meta = metaTags(html);
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const offers = ld ? (nodesOf(ld.offers).find((n) => typeIs(n, 'Offer', 'AggregateOffer')) ?? null) : null;
  const price = offers
    ? [text(offers.price ?? offers.lowPrice), text(offers.priceCurrency)].filter(Boolean).join(' ') || null
    : [
        meta.get('product:price:amount') ?? meta.get('og:price:amount'),
        meta.get('product:price:currency') ?? meta.get('og:price:currency'),
      ]
        .filter(Boolean)
        .join(' ') || null;
  const seller = offers ? text(offers.seller) : null;
  let host: string | null;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    host = null;
  }

  const dimensions: string[] = [];
  const weight: string[] = [];
  const specifications: string[] = [];
  if (ld) {
    for (const key of ['height', 'width', 'depth', 'length', 'size'] as const) {
      const value = quantity(ld[key]);
      if (value) dimensions.push(`${key}: ${value}`);
    }
    const w = quantity(ld.weight);
    if (w) weight.push(`weight: ${w}`);
    for (const prop of nodesOf(ld.additionalProperty)
      .filter((n) => typeIs(n, 'PropertyValue'))
      .slice(0, 20)) {
      const name = text(prop.name);
      const value = quantity(prop);
      if (!name || !value) continue;
      const line = clip(`${name}: ${value}`);
      if (/dimension|height|width|depth|length|size|diameter/i.test(name)) dimensions.push(line);
      else if (/weight|load/i.test(name)) weight.push(line);
      else specifications.push(line);
    }
  }

  const fullText = readableText(html);
  const lines = fullText.split('\n');
  const seen = new Set<string>([...dimensions, ...weight]);
  dimensions.push(...linesMatching(lines, RE_DIMENSION, seen));
  weight.push(...linesMatching(lines, RE_WEIGHT, seen));
  const assembly = linesMatching(lines, RE_ASSEMBLY, seen);
  const included = linesMatching(lines, RE_INCLUDED, seen);

  return {
    url,
    name: (ld && text(ld.name)) ?? meta.get('og:title') ?? (title ? squash(decodeEntities(title)) : null),
    brand: ld ? text(ld.brand) : (meta.get('product:brand') ?? null),
    retailer: seller ?? meta.get('og:site_name') ?? host,
    price,
    description:
      clip(
        (ld && text(ld.description)) ?? meta.get('og:description') ?? meta.get('description') ?? '',
        600,
      ) || null,
    dimensions: dimensions.slice(0, LIST_MAX),
    weight: weight.slice(0, LIST_MAX),
    assembly,
    included,
    specifications: specifications.slice(0, LIST_MAX),
    instructions: instructionLinks(html, url),
    text: fullText.length > budget ? `${fullText.slice(0, budget)}…` : fullText,
  };
}

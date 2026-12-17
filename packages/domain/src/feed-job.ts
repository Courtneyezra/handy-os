/**
 * What a job's Feed post says about each part, worked out from what the job already holds: the
 * scope line's detail, the quote line's steps, assumptions and materials, the quote version's open
 * questions, and the description the desk holds for each picture.
 *
 * Everything here is a rule over words, with no IO. Three rules run through all of it:
 *
 * - A question, a picture or a supplied material belongs to the part it is about, and only that
 *   part (`ownersByWords`). One that is about no part in particular is of the whole job.
 * - Nothing that says a price or a length of time reaches the Feed: the handyman times each part
 *   blind, and a paid job never shows what the customer pays (`feedSafe`).
 * - Nothing that could identify a person reaches the Feed: a name, a number, an address
 *   (`identifying`). A picture's caption that might is not shown at all.
 */
import { jobFieldKey } from './gate';

/** A part as these rules read it: its title, the detail it was scoped with, and its kind of work. */
export interface FeedLineWords {
  title: string;
  detail?: string | null;
  category?: string | null;
}

/** Words that say nothing about which part a sentence is about. */
const COMMON = new Set(
  (
    'the and for are is was were there this that these those with what which does did can will how any has have ' +
    'had need needs you your our their its it not but from into onto over under about already still ' +
    'customer handyman job work part parts fit fix install replace new old one two three all check confirm ' +
    'type kind made make size sized photo picture video image shows showing shown show view seen ' +
    'assumes assume assumed supplied supplies supply supplying provide provides provided'
  ).split(' '),
);

const stemsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((word) => word.length > 2 && !COMMON.has(word))
    .map((word) => word.replace(/s$/, ''));

/**
 * The parts a sentence is about: those whose words it shares most, a word of the title counting
 * twice a word of the detail or the kind of work. Several when they tie; none when it shares a
 * word with no part, which makes it a sentence about the whole job.
 */
export function ownersByWords(text: string, lines: readonly FeedLineWords[]): number[] {
  const said = new Set(stemsOf(text));
  if (!said.size) return [];
  const scores = lines.map((line) => {
    const title = new Set(stemsOf(line.title));
    const rest = new Set(stemsOf(`${line.detail ?? ''} ${(line.category ?? '').replaceAll('_', ' ')}`));
    let score = 0;
    for (const word of said) score += title.has(word) ? 2 : rest.has(word) ? 1 : 0;
    return score;
  });
  const best = Math.max(0, ...scores);
  return best > 0 ? scores.flatMap((score, index) => (score === best ? [index] : [])) : [];
}

/**
 * The lines a quoter's open question belongs to. A field keyed to one job of a list (`jobFieldKey`)
 * names its line outright; otherwise the question's own words and its field's name say. Empty when
 * it is about no line in particular: a question of the whole job.
 */
export function questionOwners(
  question: { question: string; field?: string | null },
  lines: readonly FeedLineWords[],
): number[] {
  const field = question.field?.trim().toLowerCase() ?? '';
  const [key = '', job] = field.split('__');
  if (job) {
    const named = lines.flatMap((line, index) =>
      jobFieldKey('', line.title).slice(2) === job.replace(/_\d+$/, '') ? [index] : [],
    );
    if (named.length) return named;
  }
  return ownersByWords(`${question.question} ${key.replaceAll('_', ' ')}`, lines);
}

const RE_STILL_TO_CONFIRM = /^Still to confirm:\s*(.+?)(?:\s*The handyman checks this on arrival\.?)?$/i;

/** The question inside an assumption the quoter wrote for a question it could not ask again, or null. */
export function stillToConfirm(assumption: string): string | null {
  return RE_STILL_TO_CONFIRM.exec(assumption.trim())?.[1]?.trim() || null;
}

// ---------------------------------------------------------------- what may be shown

const RE_PRICE = /£\s?\d|\b\d+(?:\.\d+)?\s?(?:p|pence|pounds?|quid|gbp)\b|\bper hour\b/i;
const RE_DURATION =
  /\b\d+(?:\.\d+)?\s?(?:hours?|hrs?|h|minutes?|mins?|days?)\b|\b(?:half|an|a) (?:hour|day)\b/i;
const RE_EMAIL_OR_LINK = /@|\bhttps?:|\bwww\./i;
const RE_PHONE = /(?:\+?\d[\s().-]?){9,}/;
const RE_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const RE_STREET =
  /\b\d+[a-z]?,?\s+(?:[A-Za-z']+\s+){0,2}(?:road|street|avenue|lane|close|drive|way|crescent|court|gardens|terrace|place|grove|rd|st|ave)\b/i;
const RE_TITLED = /\b(?:[Mm]rs?|[Mm]s|[Mm]iss|[Dd]r)\.?\s+[A-Z]/;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words of a person's name that are long enough to look for. */
const nameWords = (names: readonly string[]): string[] =>
  names.flatMap((name) => name.split(/[^\p{L}]+/u)).filter((word) => word.length >= 3);

/**
 * Whether words could identify a person: an email address or a link, a phone number, a postcode, a
 * house number on a street, a title before a name, or any word of a name the caller knows (the
 * customer's).
 */
export function identifying(text: string, names: readonly string[] = []): boolean {
  if ([RE_EMAIL_OR_LINK, RE_PHONE, RE_POSTCODE, RE_STREET, RE_TITLED].some((re) => re.test(text)))
    return true;
  return nameWords(names).some((word) => new RegExp(`\\b${escaped(word)}\\b`, 'iu').test(text));
}

/** Whether the words carry a sum of money or a rate. */
export const namesPrice = (text: string): boolean => RE_PRICE.test(text);

// RE_PRICE only has to find a sum; taking one out has to take every digit of it.
const RE_SUM = /£\s?\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?\s?(?:p|pence|pounds?|quid|gbp)\b|\bper hour\b/gi;

/** The words with every sum and rate taken out, for a line that cannot be left off. */
export const withoutPrice = (text: string): string =>
  namesPrice(text)
    ? text
        .replace(RE_SUM, '')
        .replace(/\(\s*\)/g, '')
        .replace(/\s+/g, ' ')
        .replace(/ (?=[,.;:)])/g, '')
        .replace(/[\s,;:-]+$/, '')
        .trim()
    : text;

/** Words as the Feed may show them, or null: nothing that prices, times or identifies. */
export function feedSafe(text: string, names: readonly string[] = []): string | null {
  const said = text.replace(/\s+/g, ' ').trim();
  if (!said || RE_PRICE.test(said) || RE_DURATION.test(said) || identifying(said, names)) return null;
  return said;
}

const clip = (text: string, most: number): string => {
  if (text.length <= most) return text;
  const cut = text.slice(0, most + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[\s,;:]+$/, '');
};

const sentence = (text: string): string => {
  const said = text.trim();
  return said.slice(0, 1).toUpperCase() + said.slice(1);
};

/** The safe ones of a list, each once, in order. */
export function feedSafeList(items: readonly unknown[], names: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const item of items) {
    const safe = typeof item === 'string' ? feedSafe(item, names) : null;
    if (safe && !out.some((held) => held.toLowerCase() === safe.toLowerCase())) out.push(safe);
  }
  return out;
}

// ---------------------------------------------------------------- a part's detail and description

const DETAIL_MOST = 90;
const DESCRIPTION_MOST = 240;
const UNIT = '(?:mm|cm|m2|m²|sq\\.? ?m|metres?|meters?|m|ft|feet|foot|inch(?:es)?|in|")';
const NUMBER = '\\d+(?:[.,]\\d+)?';
/** A size ("330 x 242 cm", "2.4m") or a count ("about 99 tiles"), wherever it sits in a sentence. */
const RE_MEASURE = new RegExp(
  `${NUMBER}\\s?${UNIT}?\\s?(?:x|×|by)\\s?${NUMBER}(?:\\s?(?:x|×|by)\\s?${NUMBER})?\\s?${UNIT}?` +
    `|${NUMBER}\\s?${UNIT}(?![a-z])` +
    `|(?:(?:about|around|approx\\.?|approximately|roughly|up to)\\s)?${NUMBER}\\s[a-z][a-z-]+`,
  'gi',
);

/**
 * A scope line's detail as the Feed shows it: `detail` is its sizes and counts in one line ("330 x
 * 242 cm, about 99 tiles"), `description` what the part involves in a sentence or two. A short
 * clause that is all sizes is the detail whole; sizes inside a longer sentence are lifted out of it
 * and the sentence stays the description. Without a description the quote's own steps stand in.
 */
export function feedPartText(
  detail: string | null | undefined,
  steps: readonly string[] = [],
  names: readonly string[] = [],
): { detail: string | null; description: string | null; fromSteps: boolean } {
  const clauses = (detail ?? '')
    .split(/(?<=[.;!?])\s+|\s*\n+\s*/)
    .map((clause) => feedSafe(clause.replace(/[.;]+$/, ''), names))
    .filter((clause): clause is string => !!clause);
  const sizes: string[] = [];
  const prose: string[] = [];
  for (const clause of clauses) {
    if (!/\d/.test(clause)) prose.push(clause);
    else if (clause.length <= 60) sizes.push(clause);
    else {
      prose.push(clause);
      for (const found of clause.match(RE_MEASURE) ?? []) sizes.push(found.trim());
    }
  }
  const distinct = sizes.filter((size, index) => sizes.indexOf(size) === index);
  const told = prose.slice(0, 2).map((clause) => `${sentence(clause)}.`);
  const stepped = told.length
    ? []
    : feedSafeList(steps, names)
        .slice(0, 2)
        .map((step) => `${sentence(step.replace(/\.$/, ''))}.`);
  const description = [...told, ...stepped].join(' ');
  return {
    detail: distinct.length ? clip(distinct.join(', '), DETAIL_MOST) : null,
    description: description ? clip(description, DESCRIPTION_MOST) : null,
    fromSteps: stepped.length > 0,
  };
}

// ---------------------------------------------------------------- who brings the materials

export interface FeedSupply {
  by: 'customer' | 'handyman' | 'none';
  note: string;
  /** What the customer supplies for the part, in a word or two each: the post's summary is made of these. */
  customerItems: string[];
}

const RE_CUSTOMER_SUPPLIES =
  /^(?:assumes? )?(?:the )?customer (?:to |will |has |is )?(?:suppl(?:y|ies|ied|ying)|provid(?:e|es|ed|ing)|bought|got|purchased)\s+(.+)$/i;
const RE_SUPPLIED_BY_CUSTOMER =
  /^(?:assumes? )?(.+?)\s+(?:are |is |to be |will be )?(?:supplied|provided|bought) by (?:the )?customer$/i;

/** What an assumption says the customer supplies ("tiles"), or null when it says nothing of the kind. */
export function customerSuppliedIn(assumption: string): string | null {
  const said = assumption.trim().replace(/\.$/, '');
  const found = RE_CUSTOMER_SUPPLIES.exec(said)?.[1] ?? RE_SUPPLIED_BY_CUSTOMER.exec(said)?.[1];
  return found ? itemWords(found) : null;
}

/** A material as a few plain words: no article, no leading capital unless it is an acronym. */
const itemWords = (name: string): string => {
  const said = name
    .trim()
    .replace(/^(?:the|their|all|own|a|an|all the|all of the)\s+/i, '')
    .replace(/\s+/g, ' ');
  return /^[A-Z]{2,}/.test(said) ? said : said.slice(0, 1).toLowerCase() + said.slice(1);
};

const listed = (items: readonly string[], most = 3): string => {
  const shown = items.slice(0, most);
  if (items.length > most) return `${shown.join(', ')} and ${items.length - most} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)!}` : (shown[0] ?? '');
};

/** Items each once: one that says no more than one already held (its words are all there) is left out. */
const distinctItems = (items: readonly string[]): string[] => {
  const out: string[] = [];
  for (const item of items) {
    const words = stemsOf(item);
    const held = out.some((kept) => {
      const has = new Set(stemsOf(kept));
      return (
        kept.toLowerCase() === item.toLowerCase() ||
        (has.size > 0 && [...has].every((w) => words.includes(w)))
      );
    });
    if (!held) out.push(item);
  }
  return out;
};

/**
 * Who brings the materials for a part, and the line that says so. The quote's own materials decide
 * (each is the customer's or the handyman's); the scope's assumptions and what the customer said
 * they supply fill in when the quote carries none. `none` when nothing says the part needs any.
 */
export function feedSupply(
  input: {
    materials: ReadonlyArray<{ name: string; customerSupplies?: boolean }>;
    assumptions: readonly string[];
    /** Materials the customer said they supply that belong to this part ("tiles"). */
    said?: readonly string[];
  },
  names: readonly string[] = [],
): FeedSupply {
  const safe = (items: readonly string[]) =>
    items.map((item) => feedSafe(item, names)).filter((item): item is string => !!item);
  const customerItems = distinctItems(
    safe([
      ...(input.said ?? []).map(itemWords),
      ...input.assumptions.flatMap((assumption) => customerSuppliedIn(assumption) ?? []),
      ...input.materials.filter((m) => m.customerSupplies).map((m) => itemWords(m.name)),
    ]),
  );
  const own = distinctItems(
    safe(input.materials.filter((m) => !m.customerSupplies).map((m) => itemWords(m.name))),
  );
  if (own.length)
    return {
      by: 'handyman',
      note: customerItems.length
        ? `You bring ${listed(own)}; customer supplies ${listed(customerItems)}`
        : `You bring ${listed(own)}`,
      customerItems,
    };
  if (customerItems.length)
    return { by: 'customer', note: `Customer supplies ${listed(customerItems)}`, customerItems };
  return { by: 'none', note: 'No materials on the quote for this part', customerItems: [] };
}

/** The job in one line under its title: "3 parts, customer supplies tiles and door". */
export function feedSummary(parts: ReadonlyArray<Pick<FeedSupply, 'by' | 'customerItems'>>): string {
  const count = `${parts.length} ${parts.length === 1 ? 'part' : 'parts'}`;
  const supplied = distinctItems(parts.flatMap((part) => part.customerItems));
  if (supplied.length) return `${count}, customer supplies ${listed(supplied)}`;
  return parts.some((part) => part.by === 'handyman') ? `${count}, materials to bring` : count;
}

// ---------------------------------------------------------------- a picture's caption

const CAPTION_WORDS = 8;
const CAPTION_MOST = 60;
const RE_CAPTION_LEAD =
  /^(?:(?:a|an|the)\s+)?(?:(?:close[- ]up|wide)\s+)?(?:(?:photo|photograph|picture|image|video|clip|shot|view)\s+(?:of|showing|shows)\s+)?(?:(?:a|an|the)\s+)?/i;
const RE_CAPTION_TAIL =
  /\s+(?:and|with|on|of|the|a|an|in|at|to|for|by|next|from|that|which|is|are|one|two|some)$/i;

/**
 * A picture's caption: the first few words of the description the desk holds for it, less the
 * model's own sections (defects, text it read, what is not shown) and its confidence. Null when the
 * sentence it is cut from could identify anyone, or carries a word that looks like a name (a
 * capital after the first word, other than an acronym): a caption never names a person or a place.
 */
export function feedCaption(description: string, names: readonly string[] = []): string | null {
  const first = description
    .split(/\s*\b(?:Defects|Text seen|Not shown):/)[0]!
    .replace(/\s*\(confidence \w+\)\s*$/i, '')
    .split(/[.;:!?\n]/)[0]!
    .replace(/\s+/g, ' ')
    .trim();
  if (!first || identifying(first, names) || RE_PRICE.test(first)) return null;
  const words = first.split(' ');
  // "Sarah's hallway", or a capitalised word mid-sentence: a name, a brand or a place.
  if (/^\p{Lu}\p{L}*['’]s$/u.test(words[0]!)) return null;
  if (words.slice(1).some((word) => /^\p{Lu}/u.test(word) && !/^\p{Lu}{2,5}s?\b/u.test(word))) return null;
  let caption = clip(
    first.replace(RE_CAPTION_LEAD, '').split(' ').slice(0, CAPTION_WORDS).join(' '),
    CAPTION_MOST,
  );
  caption = caption.replace(/[,\s]+$/, '');
  while (RE_CAPTION_TAIL.test(caption)) caption = caption.replace(RE_CAPTION_TAIL, '');
  return caption ? sentence(caption) : null;
}

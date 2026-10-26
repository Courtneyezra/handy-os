/**
 * `pnpm evals:from-bench <export.md> --conversation <N> --as scenario|persona [--id <slug>]
 * [--title "..."] [--names "name,name"] [--addresses "address,address"] [--write]`: a bench conversation made into a golden scenario or a sweep persona the
 * day its bug is found, so the bug is pinned by a test (tools/conversations/README.md, "From a bench
 * conversation").
 *
 * Every phone number, email address, postcode, street address, personal name, reference and quote
 * link is rewritten to an invented one first (`rewriteDetails`), the same original to the same
 * invented value throughout one conversion. A final scan (`scanForLeftovers`) refuses the output if
 * anything still looks like a real number, address or postcode. The original text is held in memory
 * only for the conversion: it is never printed, logged, cached or written.
 *
 * Options beyond the command's own, for tests and other directories: `--dir <scenarios>` and
 * `--personas <file.json>`.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { ScenarioFile, SCENARIOS_DIR } from '../conversations/scenario';
import {
  BENCH_PERSONAS_FILE,
  BenchPersona,
  loadBenchPersonas,
  type Persona,
} from '../conversations/sweep/personas';

// ---------------------------------------------------------------------------------------------
// Rewriting real details
// ---------------------------------------------------------------------------------------------

type Kind = 'phone' | 'email' | 'postcode' | 'street' | 'name' | 'ref' | 'link';

/** What one conversion has replaced so far, so the same original always gets the same invented value. */
export interface RewriteState {
  /** `${kind}:${normalised original}` to its invented value. Held in memory only. */
  map: Map<string, string>;
  count: Record<Kind, number>;
}

export const newRewriteState = (): RewriteState => ({
  map: new Map(),
  count: { phone: 0, email: 0, postcode: 0, street: 0, name: 0, ref: 0, link: 0 },
});

/** The invented postcodes, by area. An original keeps its district where the list has it. */
export const INVENTED_POSTCODES: Record<'NG' | 'DE', string[]> = {
  NG: Array.from({ length: 16 }, (_, i) => `NG${i + 1} 1AA`),
  DE: ['DE7 1AA', 'DE72 1AA'],
};
/** The scenario's customer when the conversation names no postcode. */
export const FALLBACK_POSTCODE = 'NG1 1AA';
/**
 * Where an original's area is not NG, DE or LE: an invented postcode outside the service area, so a
 * conversation about a customer out of area is still one.
 */
export const OUT_OF_AREA_POSTCODE = 'LN1 1AA';
const ALLOWED_POSTCODES = new Set([
  ...Object.values(INVENTED_POSTCODES).flat(),
  FALLBACK_POSTCODE,
  OUT_OF_AREA_POSTCODE,
]);

const FIRST_NAMES = [
  'Amira',
  'Beatrix',
  'Cara',
  'Devon',
  'Ella',
  'Femi',
  'Hana',
  'Iqbal',
  'Jonah',
  'Kiran',
  'Lena',
  'Moira',
  'Nina',
  'Oscar',
  'Priya',
  'Quinn',
  'Rosa',
  'Sami',
  'Tara',
  'Umar',
];
const SURNAMES = [
  'Testwell',
  'Madeup',
  'Fictive',
  'Sampleton',
  'Notreal',
  'Invento',
  'Placeholder',
  'Mockford',
  'Dummer',
  'Pretend',
  'Synthe',
  'Fabricat',
  'Examply',
  'Testcase',
  'Fakely',
  'Mockley',
  'Inventa',
  'Sampler',
  'Unreal',
  'Ficton',
];
const STREETS = [
  'Testing Road',
  'Example Street',
  'Placeholder Lane',
  'Sample Avenue',
  'Madeup Close',
  'Fiction Drive',
  'Pretend Way',
  'Dummy Crescent',
  'Mockup Grove',
  'Invented Place',
  'Notreal Gardens',
  'Specimen Court',
];
const HOUSE_NUMBERS = [12, 4, 27, 9, 31, 15, 8, 22, 3, 19, 6, 41];

const pick = <T>(list: T[], i: number): T => list[i % list.length]!;

/** Keep the original's case style: all lower stays lower, all upper stays upper. */
function inCase(original: string, invented: string): string {
  if (/[a-z]/.test(original) && original === original.toLowerCase()) return invented.toLowerCase();
  if (/[A-Z]/.test(original) && original === original.toUpperCase() && original.length > 3)
    return invented.toUpperCase();
  return invented;
}

function remember(state: RewriteState, kind: Kind, key: string, make: (i: number) => string): string {
  const at = `${kind}:${key}`;
  const known = state.map.get(at);
  if (known !== undefined) return known;
  const made = make(state.count[kind]++);
  state.map.set(at, made);
  return made;
}

// The patterns. The final scan uses the same ones for phones, emails and postcodes, so whatever the
// rewrite would miss, the scan sees.
const RE_URL = /\b(?:https?:\/\/|www\.)[^\s|<>"'`)\]]+/gi;
const RE_QUOTE_PATH = /(?<![\w/])\/q\/[A-Za-z0-9_-]{4,}/g;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const RE_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Short hex references (a case's or job's first eight characters, a commit) and provider ids. */
const RE_HEX = /\b(?:[A-Z]{2}[0-9a-f]{32}|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40})\b/gi;
const RE_REF = new RegExp(`${RE_UUID.source}|${RE_HEX.source}`, 'gi');
/** A phone number as people write one: national or international, spaced, dashed or bracketed. */
const RE_PHONE = /(?<![\w+./-])(?:\+|00)?\(?\d[\d \t().-]{7,18}\d(?!\w)/g;
const RE_POSTCODE = /\b([A-Z]{1,2})(\d{1,2}[A-Z]?)[ \t]?(\d[A-Z]{2})\b/gi;

const digitsOf = (s: string) => s.replace(/\D/g, '');
/** A run of digits that reads as a phone number rather than a quantity, a date or a time. */
function isPhone(match: string): boolean {
  const d = digitsOf(match);
  if (d.length < 10 || d.length > 13) return false;
  return match.startsWith('+') || d.startsWith('00') || d.startsWith('0') || d.startsWith('44');
}
/** Ofcom's drama ranges: 07700 900xxx and 01632 960xxx, national or international. */
export function isDramaNumber(match: string): boolean {
  let d = digitsOf(match);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('440')) d = `44${d.slice(3)}`;
  return /^(?:44|0)(?:7700900|1632960)\d{3}$/.test(d);
}
const dramaNumber = (i: number) =>
  i < 200 ? `+447700900${800 + i}` : `+441632960${String((i - 200) % 1000).padStart(3, '0')}`;

const normalPostcode = (area: string, district: string, inward: string) =>
  `${area}${district} ${inward}`.toUpperCase();

function inventPostcode(area: string, district: string): string {
  const list = INVENTED_POSTCODES[area.toUpperCase() as keyof typeof INVENTED_POSTCODES];
  return (
    list?.find((p) => p.startsWith(`${area.toUpperCase()}${district.toUpperCase()} `)) ?? OUT_OF_AREA_POSTCODE
  );
}

/** Street suffixes that are not everyday words, matched in any case after a house number. */
const PLAIN_SUFFIXES =
  'Road|Rd|Street|Lane|Avenue|Ave|Drive|Crescent|Cres|Grove|Gardens|Gdns|Terrace|Mews|Boulevard';
/** All suffixes: numbered streets ignore case; unnumbered streets require capitals. */
const ALL_SUFFIXES = `${PLAIN_SUFFIXES}|Close|Way|Place|Court|Square|Parade|Vale|St|Dr|Rise|Hill|View|Walk|Row|Green|Park`;
/** Quantities a number may come before, so "2 hours drive" is not an address. */
const UNITS = new Set(
  'hour hours hr hrs min mins minute minutes mile miles metre metres meter meters m mm cm ft foot feet inch inches x by car cars doors door panels panel'.split(
    ' ',
  ),
);

/**
 * Common words that are not names (and not street names), lower case. A capitalised word on this
 * list after "I'm" or "thanks" is the sentence going on, not a person.
 */
const NOT_NAMES = new Set(
  (
    'a about above after again against all also am an and any anyone are around as at away back be ' +
    'because been before being below ben between both but by can cheers come could day did do does ' +
    'doing done down during each else even every everyone few fine for free from further get getting ' +
    'going good great had has have having he hello her here hers hi hiya his home hoping how i if in ' +
    'interested into is it its just keen kind let like looking lot lovely mate me might more morning ' +
    'most much must my myself need new no nobody nor not now of off ok okay old on once one only or ' +
    'other our out over own please pleased quick quite ready really same see she should so some ' +
    'someone sorry still such sure thank thanks that the their them then there these they this those ' +
    'through to too trying under until up very want was we well were what when where which while who ' +
    'why will with wondering would yes yet you your all afternoon evening night tonight today ' +
    'tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday january february ' +
    'march april may june july august september october november december handy team there dear ' +
    'again much lots loads afraid after available calling contacting messaging texting writing ' +
    'enquiring asking emailing currently also actually definitely probably happy glad just still ' +
    'nottingham derby leicester uk england the a an mr mrs ms miss sir madam guys folks everyone ' +
    'whatsapp sms email phone mobile number postcode address road street lane avenue close drive ' +
    'way crescent grove place court gardens terrace mews hill park view walk row green square ' +
    'regards best wishes soon speak speaking talk chat x xx xxx tap door fence shower boiler kitchen bathroom sparking badly cracked broken leaking dripping blocked burning'
  ).split(/\s+/),
);
const STREET_WORDS = new Set(ALL_SUFFIXES.toLowerCase().split('|'));

const looksLikeName = (word: string) =>
  /^\p{L}[\p{L}\p{M}'’-]*$/iu.test(word) && !NOT_NAMES.has(word.toLowerCase().replace(/'s$/, ''));

/** The name in a candidate of one or two words, or null: capitalised words, not common ones, not a street. */
function nameIn(candidate: string, after: string): string | null {
  const [first, second] = candidate.split(/\s+/);
  if (!first || !looksLikeName(first)) return null;
  const next = (second ?? after.trim().split(/\s+/)[0] ?? '').toLowerCase();
  if (STREET_WORDS.has(next)) return null;
  return second && looksLikeName(second) ? `${first} ${second}` : first;
}

function learnName(state: RewriteState, name: string): void {
  const [first, ...rest] = name.split(/\s+/);
  if (!first) return;
  const last = rest.at(-1);
  const key = (s: string) => s.toLowerCase();
  if (state.map.has(`name:${key(name)}`)) return;
  const i = state.count.name++;
  const invented = { first: pick(FIRST_NAMES, i), last: pick(SURNAMES, i) };
  if (last) {
    state.map.set(`name:${key(name)}`, `${invented.first} ${invented.last}`);
    if (!state.map.has(`name:${key(last)}`)) state.map.set(`name:${key(last)}`, invented.last);
  }
  if (!state.map.has(`name:${key(first)}`)) state.map.set(`name:${key(first)}`, invented.first);
}

const NAME_WORDS = String.raw`\p{L}[\p{L}\p{M}'’-]*(?:[ \t]+\p{L}[\p{L}\p{M}'’-]*)?`;
const NAME_END = String.raw`(?=[ \t]*(?:$|[,.!?]|\bhere\b|\bfrom\b|\bspeaking\b))`;
const NAME_PATTERNS = [
  String.raw`\b(?:my name is|my name's|i'm called|i am called)[ \t]+(${NAME_WORDS})`,
  String.raw`\b(?:i'm|i am|this is)[ \t]+(${NAME_WORDS})${NAME_END}`,
  String.raw`\bit's[ \t]+(${NAME_WORDS})[ \t]+here\b`,
  String.raw`(?:^|[.!?]\s+)(${NAME_WORDS})[ \t]+here\b`,
  String.raw`\b(?:thanks|thank you|thankyou|many thanks|cheers|regards|kind regards|best wishes|best|ta|thx|speak soon|from)[ \t]*[,!.-]*\s+(${NAME_WORDS})[ \t]*[.!]*\s*$`,
  String.raw`\b(?:hi|hello|hiya|hey|thanks|thank you|cheers)[ \t]*,?[ \t]+(${NAME_WORDS})`,
].map((pattern) => new RegExp(pattern, 'gimu'));

export function learnNames(text: string, state: RewriteState): void {
  for (const pattern of NAME_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const name = nameIn(m[1]!, text.slice(m.index + m[0].length));
      if (name) learnName(state, name);
    }
  }
}

function streetMatches(text: string): RegExpMatchArray[] {
  const excluded = [
    ...UNITS,
    'i',
    'live',
    'on',
    'at',
    'my',
    "i'm",
    'address',
    'is',
    'the',
    'and',
    'in',
    'it',
    'to',
    'from',
    'a',
    'of',
    'for',
    'need',
    'needs',
    'by',
    'with',
    'please',
    'can',
    'you',
    'help',
  ].join('|');
  const word = String.raw`(?!(?:${excluded})\b)\p{L}[\p{L}\p{M}'’-]*`;
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:(\d{1,4}[a-z]?),?[ \t]+)?((?:${word}[ \t]+){0,2}${word})[ \t]+(${ALL_SUFFIXES})(?!\p{L})`,
    'giu',
  );
  return [...text.matchAll(pattern)];
}

/** Learn a name given in a field (the customer's or contact's name): its capitalised words. */
export function learnFieldName(value: string, state: RewriteState): void {
  const words = value
    .replace(/[`"*\\]/g, ' ')
    .split(/\s+/)
    .filter(looksLikeName)
    .slice(0, 3);
  if (words.length) learnName(state, words.join(' '));
}

const COMMON_NAMES = new Set(
  (
    'alice cooper sarah pemberton bob john james michael david robert william richard thomas ' +
    'daniel christopher matthew anthony peter andrew stephen simon nicholas patrick george ' +
    'joseph oliver harry jack charlie alfie freddie archie henry arthur noah theo ' +
    'emma olivia amelia sophia isabella charlotte emily jessica sophie hannah lucy katie ' +
    'rebecca rachel laura claire helen susan elizabeth margaret patricia jennifer linda ' +
    'smith jones taylor brown williams wilson evans davies johnson thompson robinson ' +
    'wright walker edwards hughes clarke harris lewis jackson wood turner martin'
  ).split(/\s+/),
);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function replaceNames(text: string, state: RewriteState): string {
  const known = [...state.map.keys()]
    .filter((k) => k.startsWith('name:'))
    .map((k) => k.slice(5))
    .sort((a, b) => b.length - a.length);
  if (!known.length) return text;
  const re = new RegExp(
    `(?<![\\p{L}\\p{M}])(?:${known.map((n) => escapeRe(n).replace(/ /g, '[ \\t]+')).join('|')})(?![\\p{L}\\p{M}])`,
    'giu',
  );
  return text.replace(re, (m) => {
    const key = m.toLowerCase().replace(/[ \t]+/g, ' ');
    return inCase(m, state.map.get(`name:${key}`) ?? m);
  });
}

/**
 * Every real detail in a text replaced with an invented one, consistently within `state`: phone
 * numbers with drama numbers, email addresses with `name@example.invalid`, postcodes with invented
 * ones in the same area (NG, DE, LE; otherwise LN1 1AA, out of area), street addresses with invented streets,
 * personal names with invented names, quote links with `[link]`, other links with `.invalid` pages,
 * and case, quote, job and conversation references with `[ref-N]`. Pure apart from `state`.
 */
export function rewriteDetails(text: string, state: RewriteState): string {
  learnNames(text, state);
  let out = text.replace(RE_URL, (m) => {
    const trail = /[.,!?;:]+$/.exec(m)?.[0] ?? '';
    const url = m.slice(0, m.length - trail.length);
    if (/\/q\/[A-Za-z0-9_-]{4,}/.test(url)) return `[link]${trail}`;
    return remember(state, 'link', url.toLowerCase(), (i) => `https://page-${i + 1}.invalid/`) + trail;
  });
  out = out.replace(RE_QUOTE_PATH, '[link]');
  out = out.replace(RE_EMAIL, (m) =>
    /\.invalid$/i.test(m) && m.endsWith('@example.invalid')
      ? m
      : remember(state, 'email', m.toLowerCase(), (i) => `name${i ? i + 1 : ''}@example.invalid`),
  );
  out = out.replace(RE_REF, (m) => remember(state, 'ref', m.toLowerCase(), (i) => `[ref-${i + 1}]`));
  out = out.replace(RE_PHONE, (m) => {
    if (!isPhone(m)) return m;
    let d = digitsOf(m);
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('0')) d = `44${d.slice(1)}`;
    if (d.startsWith('440')) d = `44${d.slice(3)}`;
    return remember(state, 'phone', d, dramaNumber);
  });
  out = out.replace(RE_POSTCODE, (m, area: string, district: string, inward: string) => {
    const invented = remember(state, 'postcode', normalPostcode(area, district, inward), () =>
      inventPostcode(area, district),
    );
    const spaced = /\s/.test(m) ? invented : invented.replace(' ', '');
    return m === m.toLowerCase() ? spaced.toLowerCase() : spaced;
  });
  const street = (m: string, num: string | undefined, words: string, suffix: string) => {
    if (STREETS.some((street) => street.toLowerCase() === `${words} ${suffix}`.toLowerCase())) return m;
    const key = `${words} ${suffix}`.toLowerCase().replace(/\s+/g, ' ');
    const i = Number(remember(state, 'street', key, (n) => String(n)));
    const name = pick(STREETS, i);
    return inCase(m, num ? `${pick(HOUSE_NUMBERS, i)} ${name}` : name);
  };
  for (const [key, replacement] of state.map) {
    if (!key.startsWith('address:')) continue;
    out = out.replace(new RegExp(escapeRe(key.slice(8)), 'giu'), replacement);
  }
  for (const m of streetMatches(out).reverse()) {
    out = out.slice(0, m.index) + street(m[0], m[1], m[2]!, m[3]!) + out.slice(m.index! + m[0].length);
  }
  return replaceNames(out, state);
}

// ---------------------------------------------------------------------------------------------
// The final scan
// ---------------------------------------------------------------------------------------------

export interface Leftover {
  kind: 'phone' | 'email' | 'postcode' | 'quote_link' | 'ref' | 'name' | 'address';
  /** Line number in the output it was found on, from 1. */
  line: number;
  /** Enough to find it, never the whole value. */
  masked: string;
}

const mask = (s: string) => `${s.slice(0, 2)}… (${s.length} characters)`;

/**
 * What in an output still looks like a real detail: a phone number outside the drama ranges, an
 * email address outside `.invalid`, a postcode not on the invented list, a quote link or a reference.
 */
export function scanForLeftovers(
  text: string,
  names: readonly string[] = [],
  addresses: readonly string[] = [],
): Leftover[] {
  const found: Leftover[] = [];
  const introduced = newRewriteState();
  learnNames(text, introduced);
  const introducedNames = [...introduced.map.keys()].map((key) => key.slice(5));
  text.split('\n').forEach((line, i) => {
    const add = (kind: Leftover['kind'], value: string) =>
      found.push({ kind, line: i + 1, masked: mask(value) });
    for (const m of line.matchAll(RE_PHONE)) if (isPhone(m[0]) && !isDramaNumber(m[0])) add('phone', m[0]);
    for (const m of line.matchAll(RE_EMAIL)) if (!/\.invalid$/i.test(m[0])) add('email', m[0]);
    for (const m of line.matchAll(RE_POSTCODE))
      if (!ALLOWED_POSTCODES.has(normalPostcode(m[1]!, m[2]!, m[3]!))) add('postcode', m[0]);
    for (const m of line.matchAll(/\/q\/[A-Za-z0-9_-]{4,}/g)) add('quote_link', m[0]);
    for (const m of line.matchAll(RE_UUID)) add('ref', m[0]);
    for (const m of streetMatches(line)) {
      if (!STREETS.some((street) => `${m[2]} ${m[3]}`.toLowerCase() === street.toLowerCase()))
        add('address', m[0]);
    }
    for (const address of addresses) {
      for (const m of line.matchAll(new RegExp(escapeRe(address), 'giu'))) add('address', m[0]);
    }
    const normalized = line.replace(/[_-]/g, ' ');
    for (const name of new Set([
      ...COMMON_NAMES,
      ...introducedNames.map((name) => name.replace(/[_-]/g, ' ')),
      ...names.map((n) => n.toLowerCase().replace(/[_-]/g, ' ')),
    ])) {
      if (
        name
          .split(/\s+/)
          .every((word) =>
            [...FIRST_NAMES, ...SURNAMES].some((synthetic) => synthetic.toLowerCase() === word),
          )
      )
        continue;
      const re = new RegExp(
        `(?<![\\p{L}\\p{M}])${escapeRe(name).replace(/ /g, '[ \\t]+')}(?![\\p{L}\\p{M}])`,
        'giu',
      );
      for (const m of normalized.matchAll(re)) add('name', m[0]);
    }
  });
  return found;
}

// ---------------------------------------------------------------------------------------------
// Reading an export
// ---------------------------------------------------------------------------------------------

export interface BenchRow {
  /** The message's time, UTC. */
  at: Date;
  from: 'customer' | 'ben';
  message: string;
  channel: 'whatsapp' | 'sms';
}

export interface BenchConversation {
  n: number;
  rows: BenchRow[];
  /** Desk cards and holds on the conversation, as `kind/reason by actor`. */
  cards: { kind: string; reason: string; by: string }[];
  /** Whether the customer was sent a quote link (or the quote was approved). */
  quoteSent: boolean;
  /** Names given in the export's customer or contact fields, for the rewrite to learn. */
  fieldNames: string[];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The run's date (UTC) and its start time in minutes, from the bench run id, the title or the file name. */
function runDate(markdown: string, fileName: string): { date: string; startMinutes: number | null } {
  const run = /bench-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})/.exec(markdown);
  if (run) return { date: run[1]!, startMinutes: Number(run[2]) * 60 + Number(run[3]) };
  const title = markdown.split('\n', 1)[0] ?? '';
  const iso = /(\d{4}-\d{2}-\d{2})/.exec(title) ?? /(\d{4}-\d{2}-\d{2})/.exec(fileName);
  if (iso) return { date: iso[1]!, startMinutes: null };
  const words = /(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/.exec(title);
  const month = words ? MONTHS.indexOf(words[2]!.toLowerCase()) : -1;
  if (words && month >= 0)
    return {
      date: `${words[3]}-${String(month + 1).padStart(2, '0')}-${words[1]!.padStart(2, '0')}`,
      startMinutes: null,
    };
  throw new Error('the export names no date (no bench run id, no date in its title or file name)');
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

/** Every conversation in a bench export, in order. */
export function parseExport(markdown: string, fileName = ''): BenchConversation[] {
  const { date, startMinutes } = runDate(markdown, fileName);
  const lines = markdown.split('\n');
  const out: BenchConversation[] = [];
  let current: BenchConversation | null = null;
  let inTable = false;
  let day = 0;
  let lastMs = -1;
  let inCards = false;
  for (const line of lines) {
    const heading = /^## Conversation (\d+):\s*(.*)$/.exec(line);
    if (heading) {
      current = { n: Number(heading[1]), rows: [], cards: [], quoteSent: false, fieldNames: [] };
      out.push(current);
      const named = /\(([^)]+)\)\s*$/.exec(heading[2]!)?.[1];
      if (named && !/dev seed/i.test(named)) current.fieldNames.push(named);
      inTable = inCards = false;
      day = 0;
      lastMs = -1;
      continue;
    }
    if (/^## /.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;
    if (/^\|\s*Time\s*\|\s*From\s*\|/i.test(line)) {
      inTable = true;
      continue;
    }
    if (inTable && /^\|[\s:|-]+\|?\s*$/.test(line)) continue;
    if (inTable && line.startsWith('|')) {
      const [time, from, message, channel] = cellsOf(line);
      const t = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(time ?? '');
      const who = /^customer/i.test(from ?? '') ? 'customer' : /^ben/i.test(from ?? '') ? 'ben' : null;
      if (!t || !who || message === undefined) continue;
      const ms =
        ((Number(t[1]) * 60 + Number(t[2])) * 60 + Number(t[3])) * 1000 +
        Number((t[4] ?? '0').padEnd(3, '0'));
      if (lastMs < 0 && startMinutes !== null && ms < startMinutes * 60_000) day = 1;
      else if (lastMs >= 0 && ms < lastMs) day++;
      lastMs = ms;
      current.rows.push({
        at: new Date(Date.parse(`${date}T00:00:00Z`) + day * 86_400_000 + ms),
        from: who,
        message: message.replace(/<br\s*\/?>/gi, '\n'),
        channel: /\bsms\b/i.test(channel ?? '') ? 'sms' : 'whatsapp',
      });
      if (who === 'ben' && /\/q\/[A-Za-z0-9_-]{4,}/.test(message)) current.quoteSent = true;
      continue;
    }
    inTable = false;
    if (/^\*\*Desk cards:\*\*/.test(line)) {
      inCards = true;
      continue;
    }
    const card = /^- .*?`([a-z_]+)`\s*\/\s*`([a-z_]+)`.*?\bby ([a-z_]+:[a-z_]+)/.exec(line);
    if (inCards && card) current.cards.push({ kind: card[1]!, reason: card[2]!, by: card[3]! });
    else if (!line.startsWith('-')) inCards = false;
    if (/\*\*Quote v\d+\*\* `(?:approved|sent|accepted|booked)`/.test(line)) current.quoteSent = true;
    const field =
      /^\s*(?:[-*]\s*)?(?:\*\*)?(?:customer|contact)(?:[ _]?name)?(?:\*\*)?\s*[:=]\s*(?:\*\*)?\s*(.+)$/i.exec(
        line,
      ) ?? /`(?:customer_|contact_)?name`\s*=\s*"([^"]+)"/i.exec(line);
    if (field) current.fieldNames.push(field[1]!);
  }
  return out;
}

/** A card that hands the conversation to Ben: not the seed's, not a routine call task, not the harness's notice. */
export const handsToBen = (c: BenchConversation['cards'][number]) =>
  c.by !== 'system:seed' && c.reason !== 'call_task' && c.kind !== 'message_unsent';

// ---------------------------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------------------------

export interface BenchTurn {
  kind: 'customer' | 'quote_link';
  at: Date;
  customer: string[];
  /** What Ben sent in answer, one string per bubble, rewritten. */
  sample: string[];
}

/** Consecutive customer messages are one burst; Ben's replies after it are its sample. A quote link is its own event. */
export function turnsOf(c: BenchConversation, state: RewriteState): BenchTurn[] {
  for (const name of c.fieldNames) learnFieldName(name, state);
  for (const row of c.rows) learnNames(row.message, state);
  const turns: BenchTurn[] = [];
  for (const row of c.rows) {
    const text = rewriteDetails(row.message, state);
    const last = turns.at(-1);
    if (row.from === 'customer') {
      if (last?.kind === 'customer' && !last.sample.length) last.customer.push(text);
      else turns.push({ kind: 'customer', at: row.at, customer: [text], sample: [] });
      continue;
    }
    const bubbles = text
      .split(/\s*⏎\s*/)
      .map((b) => b.trim())
      .filter(Boolean);
    if (/\/q\/[A-Za-z0-9_-]{4,}/.test(row.message))
      turns.push({ kind: 'quote_link', at: row.at, customer: [], sample: bubbles });
    else if (last) last.sample.push(...bubbles);
    // A Ben message before the customer's first is not a turn the runner can play; it is left out.
  }
  return turns;
}

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------

/** An ISO time in Europe/London, with its offset: `2026-10-26T09:15:00+00:00`. */
export function londonIso(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const zone = get('timeZoneName').replace('GMT', '') || '+00:00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${zone}`;
}

const londonWords = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/\[[^\]]*\]|https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 5)
    .join('-') || 'bench-conversation';

/** The house checks most scenarios carry on every reply. */
export const HOUSE_TURN_CHECKS = ['one_reply', 'max_bubbles:3', 'we_voice', 'max_questions:1'];
const GLOBAL_CHECKS = [
  'max_bubbles:3',
  'we_voice',
  'emoji_only:👋🙂😂',
  'max_emoji:1',
  'no_generic_ack',
  'no_phrase:"the quote follows"',
  'no_phrase:"the handyman will price"',
  'no_phrase:"is that everything"',
];
const JUDGE =
  'Friendly local Nottingham home services team texting in we/us voice. Short, plain, warm. One question at a time. Never corporate or process language.';

const q = (s: string) => JSON.stringify(s);
const list = (items: string[]) => `[${items.map(q).join(', ')}]`;

export interface Converted {
  /** Files to write, by path, with their contents. */
  files: { path: string; text: string }[];
  /** How many turns (customer bursts and quote-link events) the conversation came to. */
  turns: number;
  /** What the final scan found; when not empty nothing may be written. */
  leftovers: (Leftover & { file: string })[];
}

export interface ConvertOptions {
  markdown: string;
  /** The export's file name, for its date and the scenario's source. */
  fileName: string;
  conversation: number;
  as: 'scenario' | 'persona';
  /** A slug for the id; taken from the customer's first message otherwise. */
  id?: string;
  title?: string;
  names?: string[];
  addresses?: string[];
  scenariosDir?: string;
  personasFile?: string;
}

function pickConversation(o: ConvertOptions): BenchConversation {
  const all = parseExport(o.markdown, o.fileName);
  const c = all.find((x) => x.n === o.conversation);
  if (!c)
    throw new Error(
      `the export has no conversation ${o.conversation} (it has ${all.map((x) => x.n).join(', ')})`,
    );
  if (!c.rows.some((r) => r.from === 'customer'))
    throw new Error(`conversation ${o.conversation} has no customer message`);
  return c;
}

/** The lowest scenario number from 200 up that no file in the directory has. */
export function nextScenarioNumber(dir: string): number {
  const used = new Set(
    readdirSync(dir)
      .map((f) => /^(\d+)-/.exec(f)?.[1])
      .filter((n): n is string => !!n)
      .map(Number),
  );
  let n = 200;
  while (used.has(n)) n++;
  return n;
}

function customerName(state: RewriteState, n: number): string {
  const learned = [...state.map.entries()].find(([k, v]) => k.startsWith('name:') && v.includes(' '))?.[1];
  const first = [...state.map.entries()].find(([k]) => k.startsWith('name:'))?.[1];
  return (
    learned ?? (first ? `${first} ${pick(SURNAMES, n)}` : `${pick(FIRST_NAMES, n)} ${pick(SURNAMES, n)}`)
  );
}

function withScan(
  files: Converted['files'],
  turns: number,
  options: ConvertOptions,
  state: RewriteState,
): Converted {
  const addresses = [...state.map.keys()]
    .filter((key) => key.startsWith('address:'))
    .map((key) => key.slice(8));
  const names = [...state.map.keys()].filter((key) => key.startsWith('name:')).map((key) => key.slice(5));
  const leftovers = files.flatMap((f) =>
    [
      ...scanForLeftovers(f.text, names, addresses),
      ...scanForLeftovers(basename(f.path), names, addresses),
    ].map((l) => ({
      ...l,
      file: f.path,
    })),
  );
  for (const text of [
    basename(options.fileName),
    basename(dirname(resolve(options.fileName))),
    options.id ?? '',
  ]) {
    leftovers.push(...scanForLeftovers(text, names, addresses).map((l) => ({ ...l, file: files[0]!.path })));
  }
  return { files, turns, leftovers };
}

/** A golden scenario (`2NN-<slug>.yaml` and `.md`) from a bench conversation, rewritten. */
export function toScenario(o: ConvertOptions): Converted {
  const c = pickConversation(o);
  const state = newRewriteState();
  for (const name of o.names ?? []) learnName(state, name);
  for (const address of o.addresses ?? [])
    state.map.set(
      `address:${address.toLowerCase()}`,
      `${pick(HOUSE_NUMBERS, state.count.street)} ${pick(STREETS, state.count.street++)}`,
    );
  const turns = turnsOf(c, state);
  const dir = o.scenariosDir ?? SCENARIOS_DIR;
  const number = nextScenarioNumber(dir);
  const first = turns.find((t) => t.kind === 'customer')!;
  const slug = o.id ?? slugOf(first.customer.join(' '));
  if (!/^[a-z0-9-]+$/.test(slug))
    throw new Error(`--id ${slug}: lower-case letters, digits and hyphens only`);
  const id = `${number}-${slug}`;
  const runDay = londonWords(first.at).replace(/ at .*$|, \d{2}:\d{2}$/, '');
  const title =
    o.title ?? `From the bench: ${first.customer.join(' ').replace(/\s+/g, ' ').slice(0, 60).trim()}`;
  const name = customerName(state, number);
  const phone = `+447700900${String(500 + ((number - 200) % 500)).padStart(3, '0')}`;
  const sms = c.rows.find((r) => r.from === 'customer')!.channel === 'sms';
  const source = `data:${basename(dirname(resolve(o.fileName || '.')))}/${basename(o.fileName)}`;
  const todoSample = '# TODO: the sample is what the bench sent; make it a good reply.';
  const todoCheck = '# TODO: add the check that pins the bug this conversation was kept for.';

  const yaml: string[] = [
    `# ${id}: bench conversation ${c.n} of ${basename(o.fileName)} (${runDay}), made by`,
    '# pnpm evals:from-bench with every phone number, email, postcode, address and name rewritten.',
    '# TODO: name the rulings it tests, and say in the .md what went wrong on the bench.',
    `id: ${id}`,
    `title: ${q(title)}`,
    'rulings: []',
    `sources: ${list([source])}`,
    'setup:',
    `  clock: '${londonIso(new Date(Math.floor(first.at.getTime() / 1000) * 1000))}'`,
    `  customer: {name: ${q(name)}, phone: '${phone}'}`,
    '  open_cases: []',
    '  handyman_claimed: false',
    ...(sms ? ['  channel: sms'] : []),
    'turns:',
  ];
  const md: string[] = [
    `# Golden conversation ${number}: ${title}`,
    '',
    `Bench conversation ${c.n} of \`${basename(o.fileName)}\`, made into a scenario by`,
    '`pnpm evals:from-bench`. Every phone number, email address, postcode, street address, name and',
    `reference in it is invented; nothing of the original is kept. Clock: ${londonWords(first.at)}.`,
    '',
    'TODO: what went wrong on the bench, and the check that now pins it.',
    '',
    "Each line of a Ben block is one WhatsApp bubble. Ben's lines are what the bench sent; a good reply",
    'replaces them where the bench got it wrong.',
    '',
  ];
  let previous: Date | null = null;
  for (const t of turns) {
    const gap = previous ? t.at.getTime() - previous.getTime() : 0;
    previous = t.at;
    if (t.kind === 'quote_link') {
      yaml.push('- event: quote drafted, handyman approves, link sent', '  expect:', `    ${todoSample}`);
      yaml.push(
        `    ${todoCheck}`,
        `    sample: ${list(t.sample)}`,
        `    checks: ${list(['has_quote_link'])}`,
      );
      md.push('[quote drafted, handyman approves, link sent]', ...t.sample.map((b) => `> ${b}`), '');
      md.push('Checks: `has_quote_link`.', '');
      continue;
    }
    yaml.push(`- customer: ${list(t.customer)}`, '  media: []');
    if (gap > 3_600_000) yaml.push(`  note: ${q(`clock ${londonIso(t.at)}`)}`);
    yaml.push('  expect:', `    ${todoSample}`);
    if (!t.sample.length)
      yaml.push('    # TODO: the bench sent nothing here. If silence is right, make the checks [silent].');
    yaml.push(`    ${todoCheck}`, `    sample: ${list(t.sample)}`, `    checks: ${list(HOUSE_TURN_CHECKS)}`);
    md.push(...t.customer.map((m) => `**Customer:** ${m}`));
    md.push(
      ...(t.sample.length ? t.sample.map((b) => `> ${b}`) : ['_(Nothing was sent back on the bench.)_']),
      '',
    );
    md.push(`Checks: ${HOUSE_TURN_CHECKS.map((ch) => `\`${ch}\``).join('; ')}.`, '');
  }
  yaml.push(`global_checks: ${list(GLOBAL_CHECKS)}`, `judge: ${q(JUDGE)}`, '');
  md.push(
    '## Whole-conversation rules',
    '- Use we/us for Handy; never “Ben will…” or first-person singular, and avoid a generic acknowledgement on a clear answer.',
    '- At most 3 bubbles per reply, one or two sentences each.',
    '- Emojis: only 👋 🙂 😂, where natural, at most one per reply.',
    '- Tone: friendly local Nottingham handyman (“Lovely”, “Cheers”, “No worries”).',
    '',
    '## Sources',
    '',
    `- Bench conversation ${c.n} of ${basename(o.fileName)}, details rewritten`,
    '- Rulings: TODO',
    '',
  );
  const yamlText = yaml.join('\n');
  const parsed = ScenarioFile.safeParse(parseYaml(yamlText));
  if (!parsed.success)
    throw new Error(
      `the scenario does not read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  return withScan(
    [
      { path: join(dir, `${id}.yaml`), text: yamlText },
      { path: join(dir, `${id}.md`), text: md.join('\n') },
    ],
    turns.length,
    o,
    state,
  );
}

const STYLE_TERSE = 'Terse: two to six words a message, lower case, no greetings.';
const STYLE_PLAIN = 'Plain everyday texting: short messages of a sentence or two, answers what is asked.';
const STYLE_CHATTY = 'Chatty: friendly, long messages with side detail, but answers what is asked.';

/** The bench personas already in a file, or none. */
const benchPersonasIn = (path: string): Persona[] => loadBenchPersonas(path, []);

/** A sweep persona from a bench conversation, rewritten, appended to the bench personas file. */
export function toPersona(o: ConvertOptions): Converted & { persona: Persona } {
  const c = pickConversation(o);
  const state = newRewriteState();
  for (const name of o.names ?? []) learnName(state, name);
  for (const address of o.addresses ?? [])
    state.map.set(
      `address:${address.toLowerCase()}`,
      `${pick(HOUSE_NUMBERS, state.count.street)} ${pick(STREETS, state.count.street++)}`,
    );
  const turns = turnsOf(c, state);
  const file = o.personasFile ?? BENCH_PERSONAS_FILE;
  const existing = benchPersonasIn(file);
  const number = Math.max(0, ...existing.map((p) => Number(/^b(\d{3})/.exec(p.id)?.[1] ?? 0))) + 1;
  const customer = turns.filter((t) => t.kind === 'customer');
  const first = customer[0]!;
  const slug = o.id ?? slugOf(first.customer.join(' '));
  if (!/^[a-z0-9-]+$/.test(slug))
    throw new Error(`--id ${slug}: lower-case letters, digits and hyphens only`);
  const said = customer.map((t) => t.customer.join(' / '));
  const words = customer.flatMap((t) => t.customer).map((m) => m.split(/\s+/).filter(Boolean).length);
  const average = words.reduce((a, b) => a + b, 0) / Math.max(1, words.length);
  const postcode =
    said
      .join(' ')
      .match(RE_POSTCODE)
      ?.map((p) => p.toUpperCase().replace(/^(\S+?)(\d[A-Z]{2})$/, '$1 $2'))[0] ?? FALLBACK_POSTCODE;
  const toBen = c.cards.filter(handsToBen);
  const persona: Persona = {
    id: `b${String(number).padStart(3, '0')}-${slug}`,
    name: customerName(state, number),
    phone: `+447700900${String(600 + (number % 400)).padStart(3, '0')}`,
    style: average <= 6 ? STYLE_TERSE : average <= 20 ? STYLE_PLAIN : STYLE_CHATTY,
    goal: first.customer.join(' '),
    facts: said.slice(1),
    twist: {
      key: 'bench',
      say: `Follow the bench customer's path. Their messages, in order, were: ${said.map((s, i) => `${i + 1}. "${s}"`).join(' ')} Say the same things at the same points in your own words, answering what you are asked.`,
    },
    postcode,
    photos: [],
    call: 'declines',
    channel: c.rows.find((r) => r.from === 'customer')!.channel,
    pages: {},
    history: [],
    clock: londonIso(new Date(Math.floor(first.at.getTime() / 1000) * 1000)),
    ben: toBen.length
      ? {
          expected: 'yes',
          why: `TODO: why a good desk hands this to Ben. On the bench it raised ${toBen.map((x) => `${x.kind}/${x.reason}`).join(', ')}; check quoteExpected too.`,
        }
      : {
          expected: 'no',
          why: 'TODO: why a good desk keeps this. On the bench nothing went to Ben; check quoteExpected too.',
        },
    quoteExpected: c.quoteSent,
    scripted: {},
  };
  const checked = BenchPersona.safeParse(persona);
  if (!checked.success)
    throw new Error(
      `the persona does not read: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const text = `${JSON.stringify([...existing, persona], null, 2)}\n`;
  return { ...withScan([{ path: file, text }], turns.length, o, state), persona };
}

export function convert(o: ConvertOptions): Converted {
  return o.as === 'scenario' ? toScenario(o) : toPersona(o);
}

/** Write the files, the JSON through the repository's prettier settings so `pnpm format:check` passes. */
async function writeConverted(c: Converted): Promise<void> {
  for (const f of c.files) {
    let text = f.text;
    if (f.path.endsWith('.json')) {
      const prettier = await import('prettier');
      const options = (await prettier.resolveConfig(f.path)) ?? {};
      text = await prettier.format(text, { ...options, filepath: f.path });
    }
    writeFileSync(f.path, text);
  }
}

const USAGE =
  'usage: pnpm evals:from-bench <export.md> --conversation <N> --as scenario|persona [--id <slug>] [--title "..."] [--names "name,name"] [--addresses "address,address"] [--write] [--dir <scenarios>] [--personas <file.json>]';

function readArgs(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        conversation: { type: 'string' },
        as: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        names: { type: 'string' },
        addresses: { type: 'string' },
        write: { type: 'boolean', default: false },
        dir: { type: 'string' },
        personas: { type: 'string' },
      },
    });
  } catch {
    return null;
  }
}

export async function fromBenchMain(args = process.argv.slice(2), log = console.log): Promise<number> {
  const read = readArgs(args);
  const as = read?.values.as;
  const n = Number(read?.values.conversation);
  if (
    !read ||
    read.positionals.length !== 1 ||
    !Number.isInteger(n) ||
    (as !== 'scenario' && as !== 'persona')
  ) {
    log(USAGE);
    return 2;
  }
  const { values, positionals } = read;
  const path = positionals[0]!;
  if (!existsSync(path)) {
    log(`${path}: no such file`);
    return 2;
  }
  let converted: Converted;
  try {
    converted = convert({
      markdown: readFileSync(path, 'utf8'),
      fileName: path,
      conversation: n,
      as,
      id: values.id,
      title: values.title,
      names: values.names
        ?.split(',')
        .map((name) => name.trim())
        .filter(Boolean),
      addresses: values.addresses
        ?.split(',')
        .map((address) => address.trim())
        .filter(Boolean),
      scenariosDir: values.dir ? resolve(values.dir) : undefined,
      personasFile: values.personas ? resolve(values.personas) : undefined,
    });
  } catch (error) {
    log(`refused: ${(error as Error).message}`);
    return 1;
  }
  if (converted.leftovers.length) {
    log('refused: after rewriting, the output still carries what looks like a real detail:');
    for (const l of converted.leftovers) log(`- ${l.kind} at output line ${l.line}: ${l.masked}`);
    log('Nothing was written. Rewrite it in the export copy, or extend rewriteDetails and its tests.');
    return 1;
  }
  for (const f of converted.files) log(`=== ${f.path}\n${f.text}`);
  log(`${converted.turns} turns; the final scan passed.`);
  if (!values.write) {
    log('Not written: add --write to write it.');
    return 0;
  }
  await writeConverted(converted);
  log(`Written: ${converted.files.map((f) => f.path).join(', ')}`);
  return 0;
}

if (process.argv[1]?.endsWith('/harness/from-bench.ts'))
  fromBenchMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );

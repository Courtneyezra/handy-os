import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { ScenarioFile, SCENARIOS_DIR } from '../conversations/scenario';
import {
  BENCH_PERSONAS_FILE,
  BenchPersona,
  readBenchPersonaRecords,
  type BenchPersonaRecord,
} from '../conversations/sweep/bench-personas';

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
 * Where an original's district has no invented counterpart above: an out-of-area postcode, so an
 * unsupported location stays out of area (including LE districts).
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

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const decodeBreaks = (value: string) => value.replace(/<br\s*\/?>/gi, '\n');
const normalDetail = (value: string) => decodeBreaks(value).trim().replace(/\s+/g, ' ').toLowerCase();
const detailPattern = (value: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])${escapeRe(normalDetail(value)).replace(/ /g, '\\s+')}(?![\\p{L}\\p{M}\\p{N}_])`,
    'giu',
  );

function declareName(state: RewriteState, name: string): void {
  const key = normalDetail(name);
  if (!key) return;
  remember(state, 'name', key, (i) => `${pick(FIRST_NAMES, i)} ${pick(SURNAMES, i)}`);
}

function declaredState(o: ConvertOptions, c: BenchConversation): RewriteState {
  const names = [...(o.names ?? []), ...c.fieldNames.map((name) => name.replace(/^[\s`"*]+|[\s`"*]+$/g, ''))]
    .map((name) => name.trim())
    .filter(Boolean);
  const addresses = (o.addresses ?? []).map((address) => address.trim()).filter(Boolean);
  if (!o.noneDeclared && !names.length && !addresses.length)
    throw new Error(
      'declare names and street addresses with --names / --addresses, or explicitly use --none-declared',
    );
  const state = newRewriteState();
  for (const name of names) declareName(state, name);
  for (const address of addresses) {
    const key = `address:${normalDetail(address)}`;
    if (!state.map.has(key)) {
      const i = state.count.street++;
      state.map.set(key, `${pick(HOUSE_NUMBERS, i)} ${pick(STREETS, i)}`);
    }
  }
  return state;
}

function replaceDeclared(text: string, state: RewriteState): string {
  const details = [...state.map.entries()]
    .filter(([key]) => key.startsWith('name:') || key.startsWith('address:'))
    .map(([key, value]) => [key.slice(key.indexOf(':') + 1), value] as const)
    .sort(([a], [b]) => b.length - a.length);
  if (!details.length) return text;
  const replacements = new Map(details);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?:${details.map(([key]) => escapeRe(key).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{M}\\p{N}_])`,
    'giu',
  );
  return text.replace(pattern, (match) => inCase(match, replacements.get(normalDetail(match))!));
}

export function rewriteDetails(text: string, state: RewriteState): string {
  let out = decodeBreaks(text).replace(RE_URL, (m) => {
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
  return replaceDeclared(out, state);
}

// ---------------------------------------------------------------------------------------------
// The final scan
// ---------------------------------------------------------------------------------------------

export interface Leftover {
  kind: 'phone' | 'email' | 'postcode' | 'quote_link' | 'link' | 'ref' | 'name' | 'address';
  /** Line number in the output it was found on, from 1. */
  line: number;
  /** Enough to find it, never the whole value. */
  masked: string;
}

/**
 * The folder an export sits in, named only when the file name carries one: a bare name resolves against
 * the working directory, whose name (a checkout folder, often a hex id) says nothing about the export.
 */
const exportFolder = (fileName: string) =>
  dirname(fileName || '.') === '.' ? '' : basename(dirname(resolve(fileName)));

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
  text.split('\n').forEach((line, i) => {
    const add = (kind: Leftover['kind'], value: string) =>
      found.push({ kind, line: i + 1, masked: mask(value) });
    for (const m of line.matchAll(RE_PHONE)) if (isPhone(m[0]) && !isDramaNumber(m[0])) add('phone', m[0]);
    for (const m of line.matchAll(RE_EMAIL)) if (!/\.invalid$/i.test(m[0])) add('email', m[0]);
    for (const m of line.matchAll(RE_POSTCODE))
      if (!ALLOWED_POSTCODES.has(normalPostcode(m[1]!, m[2]!, m[3]!))) add('postcode', m[0]);
    for (const m of line.matchAll(/\/q\/[A-Za-z0-9_-]{4,}/g)) add('quote_link', m[0]);
    for (const m of line.matchAll(RE_REF)) add('ref', m[0]);
    for (const m of line.matchAll(RE_URL)) {
      let synthetic: boolean;
      try {
        synthetic = new URL(m[0].replace(/^www\./i, 'https://www.')).hostname.endsWith('.invalid');
      } catch {
        synthetic = false;
      }
      if (!synthetic) add('link', m[0]);
    }
  });
  const decoded = decodeBreaks(text).replace(/[_-]/g, ' ');
  for (const [kind, values] of [
    ['name', names],
    ['address', addresses],
  ] as const) {
    for (const value of values) {
      for (const match of decoded.matchAll(detailPattern(value.replace(/[_-]/g, ' ')))) {
        found.push({ kind, line: decoded.slice(0, match.index).split('\n').length, masked: mask(match[0]) });
      }
    }
  }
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
        message: decodeBreaks(message),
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

export const slugOf = (text: string) =>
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
  noneDeclared?: boolean;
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
  return (
    [...state.map.entries()].find(([key]) => key.startsWith('name:'))?.[1] ??
    `${pick(FIRST_NAMES, n)} ${pick(SURNAMES, n)}`
  );
}

export function decodedOutput(file: Converted['files'][number]): string {
  if (!/\.(?:json|ya?ml)$/.test(file.path)) return file.text;
  const value: unknown = file.path.endsWith('.json') ? JSON.parse(file.text) : parseYaml(file.text);
  const strings: string[] = [];
  const collect = (part: unknown): void => {
    if (typeof part === 'string') strings.push(part);
    else if (Array.isArray(part)) part.forEach(collect);
    else if (part && typeof part === 'object')
      Object.entries(part).forEach(([key, entry]) => {
        strings.push(key);
        collect(entry);
      });
  };
  collect(value);
  return [file.text, ...strings].join('\n');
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
      ...scanForLeftovers(decodedOutput(f), names, addresses),
      ...scanForLeftovers(basename(f.path), names, addresses),
    ].map((l) => ({
      ...l,
      file: f.path,
    })),
  );
  for (const text of [basename(options.fileName), exportFolder(options.fileName), options.id ?? '']) {
    leftovers.push(...scanForLeftovers(text, names, addresses).map((l) => ({ ...l, file: files[0]!.path })));
  }
  return { files, turns, leftovers };
}

/** A golden scenario (`2NN-<slug>.yaml` and `.md`) from a bench conversation, rewritten. */
export function toScenario(o: ConvertOptions): Converted {
  const c = pickConversation(o);
  const state = declaredState(o, c);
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
  const folder = exportFolder(o.fileName);
  const source = `data:${folder ? `${folder}/` : ''}${basename(o.fileName)}`;
  const todoSample = '# TODO: the sample is what the bench sent; make it a good reply.';
  const todoCheck = '# TODO: add the check that pins the bug this conversation was kept for.';

  const yaml: string[] = [
    '# DRAFT: review before committing',
    `# ${id}: bench conversation ${c.n} of ${basename(o.fileName)} (${runDay}), made by`,
    '# pnpm evals:from-bench with reliable patterns and declared names and addresses rewritten.',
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
    '# DRAFT: review before committing',
    '',
    `# Golden conversation ${number}: ${title}`,
    '',
    `Bench conversation ${c.n} of \`${basename(o.fileName)}\`, made into a scenario by`,
    '`pnpm evals:from-bench`. Reliable patterns and declared names and addresses were rewritten.',
    `Review all words for identifying details before committing. Clock: ${londonWords(first.at)}.`,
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
    '- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.',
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

/** A sweep persona from a bench conversation, rewritten, appended to the bench personas file. */
export function toPersona(o: ConvertOptions): Converted & { persona: BenchPersonaRecord } {
  const c = pickConversation(o);
  const state = declaredState(o, c);
  const turns = turnsOf(c, state);
  const file = o.personasFile ?? BENCH_PERSONAS_FILE;
  const existing = readBenchPersonaRecords(file, []);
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
  const persona: BenchPersonaRecord = {
    reviewed: false,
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
  'usage: pnpm evals:from-bench <export.md> --conversation <N> --as scenario|persona [--id <slug>] [--title "..."] [--names "name,name"] [--addresses "address,address"] [--none-declared] [--write] [--dir <scenarios>] [--personas <file.json>]';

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
        'none-declared': { type: 'boolean', default: false },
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
      noneDeclared: values['none-declared'],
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
    log('Nothing was written. Check the declarations and identifying details in the export and metadata.');
    return 1;
  }
  log('DRAFT: review every word for identifying details before committing.');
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

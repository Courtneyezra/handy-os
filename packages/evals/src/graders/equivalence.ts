/**
 * Whether two short texts say the same thing, for the quote bench's matchers: a draft line against the
 * handyman's line, an open question against the expected one, an unlisted part against the labelled one.
 *
 * Character bigrams alone (`similarity`) read "Strip and reseal bath" and "Remove old sealant and reseal
 * bath" as different lines, and "Are there working isolation valves under the sink?" as a different
 * question from "Is there an isolation valve under the sink?": the live as-built baseline marked both
 * omitted (HAO-1991). So a pair matches on bigrams as before, or on the things it names once trade
 * synonyms, plurals, filler and the job's verbs are folded away.
 *
 * Pure functions with a fixed vocabulary: no model, no file, the same answer every run.
 */
import { normalise, sameQuestion, similarity } from './text';

/** The bigram route's threshold: Dice over character bigrams, the only route before the term route. */
export const LINE_MATCH_THRESHOLD = 0.8;

/**
 * The term route for questions: Dice over the two questions' terms. Held high because a redraft must
 * not count "Does the isolation valve shut off fully?" as the answered "Is there an isolation valve?".
 */
export const QUESTION_TERM_THRESHOLD = 0.75;

/** One spelling for words a handyman uses for the same thing. */
const SYNONYMS: Readonly<Record<string, string>> = {
  television: 'tv',
  telly: 'tv',
  rear: 'back',
  drywall: 'plasterboard',
  silicone: 'sealant',
  mastic: 'sealant',
  caulk: 'sealant',
  wc: 'toilet',
  loo: 'toilet',
  basin: 'sink',
  washbasin: 'sink',
  lightbulb: 'bulb',
};

/** Plurals the suffix rule below would get wrong. */
const IRREGULAR: Readonly<Record<string, string>> = {
  shelves: 'shelf',
  halves: 'half',
  leaves: 'leaf',
};

/**
 * Words that say what is done, not what it is done to. Dropped from a line's terms, so "Strip and reseal
 * bath", "Bath reseal" and "Reseal the bath" all name the bath. Nouns that share a spelling with a verb
 * ("painting", "tile", "seal", "building") are left out on purpose: they can be the thing itself.
 */
const ACTIONS: ReadonlySet<string> = new Set([
  'fit',
  'fitted',
  'fitting',
  'refit',
  'install',
  'installed',
  'installing',
  'installation',
  'mount',
  'mounted',
  'mounting',
  'hang',
  'hung',
  'hanging',
  'rehang',
  'put',
  'replace',
  'replaced',
  'replacing',
  'replacement',
  'swap',
  'swapped',
  'swapping',
  'change',
  'changing',
  'renew',
  'supply',
  'supplying',
  'provide',
  'remove',
  'removing',
  'removal',
  'strip',
  'stripping',
  'rake',
  'repair',
  'repairing',
  'fix',
  'fixing',
  'mend',
  'patch',
  'patched',
  'patching',
  'skim',
  'skimming',
  'fill',
  'filling',
  'reseal',
  'resealed',
  'resealing',
  'assemble',
  'assembling',
  'assembly',
  'build',
  'built',
  'erect',
  'lay',
  'laying',
  'paint',
  'repaint',
  'adjust',
  'adjusting',
  'ease',
  'easing',
  'secure',
  'securing',
  'tighten',
  'tightening',
  'service',
  'servicing',
  'clean',
  'cleaning',
  'clear',
  'clearing',
  'unblock',
  'unblocking',
  'bleed',
  'connect',
  'reconnect',
  'disconnect',
  'upgrade',
]);

/** Filler: articles, conjunctions, who supplies it, its age, counts, and a question's frame. */
const STOP: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'old',
  'new',
  'existing',
  'customer',
  'supplied',
  'provided',
  'own',
  'up',
  'off',
  'out',
  'down',
  'each',
  'per',
  'all',
  'both',
  'any',
  'some',
  'approx',
  'approximately',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'single',
  'pair',
  'x',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'there',
  'it',
  'its',
  'they',
  'them',
  'this',
  'that',
  'these',
  'those',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'can',
  'could',
  'will',
  'would',
  'should',
  'shall',
  'you',
  'your',
  'we',
  'our',
  'their',
  'his',
  'her',
  'i',
  'my',
  'what',
  'which',
  'who',
  'whose',
  'how',
  'when',
  'where',
  'why',
  'much',
  'many',
  'not',
  'no',
  'yes',
  'if',
  'so',
  'just',
  'also',
  'still',
  'please',
]);

/**
 * Words after which a line says where or with what, not what: "Mount TV on solid wall" and "Mount TV
 * on bracket" both mount the TV.
 */
const PREPOSITIONS: ReadonlySet<string> = new Set([
  'on',
  'onto',
  'in',
  'into',
  'inside',
  'with',
  'without',
  'to',
  'under',
  'underneath',
  'at',
  'for',
  'from',
  'around',
  'round',
  'behind',
  'above',
  'below',
  'over',
  'between',
  'across',
  'near',
  'using',
  'including',
  'via',
  'by',
  'against',
  'beside',
  'along',
  'through',
  'within',
]);

/** A word in its singular, folded spelling. */
function fold(word: string): string {
  const irregular = IRREGULAR[word];
  if (irregular) return SYNONYMS[irregular] ?? irregular;
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (/(?:ss|x|ch|sh|z)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  return SYNONYMS[w] ?? w;
}

/** The words of a text, lower case, brackets and their contents dropped ("Ring doorbell (battery)"). */
function words(text: string): string[] {
  return normalise(text.replace(/\([^)]*\)/g, ' ').replace(/['’]s\b/g, ''))
    .split(' ')
    .filter(Boolean);
}

/** A word that carries meaning: not filler, not a figure or a size such as 92mm. */
const meaningful = (word: string) => !STOP.has(word) && !/\d/.test(word) && word !== '£';

/** Every meaningful term of a text, folded, in order: what a question is about. */
export function termsOf(text: string): string[] {
  return words(text)
    .filter((w) => !PREPOSITIONS.has(w))
    .filter(meaningful)
    .map(fold);
}

/** Every meaningful term of a text but the job's verbs: everything the text names. */
function thingsOf(text: string): string[] {
  return termsOf(text).filter((t) => !ACTIONS.has(t));
}

/**
 * What a line or a part is, in order, its head last: the terms of its first clause before its first
 * preposition, less the job's verbs. A comma starts a qualifier, as brackets do ("Ring Video Doorbell,
 * battery powered"). When that leaves nothing ("Fit on landing"), everything the text names.
 */
export function workTermsOf(text: string): string[] {
  const clause = text.split(/[,;]/)[0] ?? text;
  const ws = words(clause);
  const cut = ws.findIndex((w) => PREPOSITIONS.has(w));
  const before = (cut < 0 ? ws : ws.slice(0, cut))
    .filter(meaningful)
    .map(fold)
    .filter((t) => !ACTIONS.has(t));
  return before.length ? before : thingsOf(text);
}

/** Shared terms over the smaller set: 1 when one side names nothing the other does not. */
function overlap(a: readonly string[], b: readonly string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  if (!sa.size || !sb.size) return 0;
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  return shared / Math.min(sa.size, sb.size);
}

/** Dice over two term sets, 0 to 1. */
function dice(a: readonly string[], b: readonly string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  if (!sa.size || !sb.size) return 0;
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  return (2 * shared) / (sa.size + sb.size);
}

/**
 * The same piece of work, or the same part: near-identical text; the same head (the thing the work is
 * on, "tap", "handle", "doorbell") with more than half the smaller side's terms shared; or the same
 * things named, wherever each text puts them ("Replace sealant around bath", "Remove old sealant and
 * reseal bath"). "Replace two fence panels" and "Replace one concrete fence post" differ in their head;
 * "kitchen mixer tap" and "bathroom basin tap" share a head but only one of three terms.
 */
export function sameWork(a: string, b: string): boolean {
  if (similarity(a, b) >= LINE_MATCH_THRESHOLD) return true;
  const ta = workTermsOf(a);
  const tb = workTermsOf(b);
  if (ta.length && tb.length && ta[ta.length - 1] === tb[tb.length - 1] && overlap(ta, tb) > 0.5) return true;
  return sameSet(thingsOf(a), thingsOf(b));
}

/** Two term lists naming the same things, and at least one. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size > 0 && sa.size === sb.size && [...sa].every((t) => sb.has(t));
}

/**
 * How closely two lines or parts say the same thing, 0 to 1, for choosing among several that match: the
 * mean of their term overlap and their bigram similarity.
 */
export function workAffinity(a: string, b: string): number {
  return (overlap(workTermsOf(a), workTermsOf(b)) + similarity(a, b)) / 2;
}

/**
 * The same question: `sameQuestion`'s near-identical text, or the same terms at Dice
 * `QUESTION_TERM_THRESHOLD` or above once the question's frame is folded away.
 */
export function sameAsk(a: string, b: string): boolean {
  if (sameQuestion(a, b)) return true;
  return dice(termsOf(a), termsOf(b)) >= QUESTION_TERM_THRESHOLD;
}

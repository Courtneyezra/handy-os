/**
 * Every job the customer described is a line of the quote, or it is named as still missing (the
 * captain, 3 Oct 2026: jobs explained in the thread were dropping off the quote). The intake model
 * turns the thread into lines in one structured call. A job named in passing, in a photo's caption
 * or early in a long thread can fall out of that call with nothing noticing: the chain prices
 * whatever lines it is handed.
 *
 * The belt is the desk's own job list, read against the lines. Scoping records the job as
 * `job_type` facts, listing several jobs in one value, so the facts are a second reading of the
 * same thread. `jobsNamed` splits those facts; `uncoveredJobs` says which of them no line names by
 * a content word that is not only a room or place. The quoting specialist asks the intake model
 * once more, naming them, keeps any first-pass line the second answer dropped (`lostLines`), and a
 * job still uncovered becomes a line in the customer's own words, flagged for the assigned
 * handyman. Nothing here says a sentence to the customer.
 *
 * Deliberately loose on the matching side: one shared stem covers the job ("grout" meets
 * "regrout"). A false "uncovered" costs one model call and, at worst, a line the handyman deletes.
 * A false "covered" is the silent drop this exists to end, so words that name no work (`GENERIC`)
 * never count, and a room or place word (`WEAK`) counts only for a job that names nothing else.
 *
 * Lifted from handyservices-app `server/comms-v2/quoting/job-coverage.ts`.
 */
import { contentWords, type CaseFile } from '@handy-os/desk';
import { JOB_REJECTED_FACT } from './scoping-tools';

/** Words that name no particular work. A phrase made only of these is not a job, and sharing one proves nothing. */
const GENERIC = new Set([
  'job',
  'jobs',
  'work',
  'works',
  'repair',
  'repairs',
  'repairing',
  'fix',
  'fixing',
  'fixed',
  'sort',
  'sorting',
  'sorted',
  'replace',
  'replacing',
  'replacement',
  'install',
  'installing',
  'installation',
  'fit',
  'fitting',
  'fitted',
  'need',
  'needs',
  'needed',
  'home',
  'house',
  'flat',
  'property',
  'place',
  'room',
  'couple',
  'few',
  'bits',
  'various',
  'odd',
  'general',
  'handyman',
  'quote',
  'quotes',
  'price',
  'look',
  'doing',
  'done',
  'small',
  'big',
  'little',
  'issue',
  'issues',
  'problem',
  'problems',
  'broken',
  'damaged',
  'faulty',
  'leaking',
  'leak',
  'leaks',
  'old',
  'new',
  'customer',
  'supplies',
  'supply',
  'supplied',
  'adjust',
  'adjusting',
  'adjustment',
  'service',
  'maintenance',
  'check',
  'checking',
  'bottom',
  'top',
  'side',
  'front',
  'rear',
  'rows',
  'row',
  'three',
  'two',
  'one',
]);

/** Rooms and places. Two jobs in one room are two jobs, so a match on one of these alone covers nothing. */
const WEAK = new Set([
  'kitchen',
  'bathroom',
  'showerroom',
  'bedroom',
  'lounge',
  'hallway',
  'hall',
  'garden',
  'upstairs',
  'downstairs',
  'back',
]);

/** Room names written as two words, joined before the words are read so neither half is taken for work. */
const ROOM_PHRASES = /\bshower\s+room\b/gi;

/** The generic words as the lexicon stems them, so "replaced" meets "replace" on both sides. */
const GENERIC_STEMS: ReadonlySet<string> = contentWords(Array.from(GENERIC).join(' '));
const WEAK_STEMS: ReadonlySet<string> = contentWords(Array.from(WEAK).join(' '));
const isWeak = (w: string): boolean => WEAK.has(w) || WEAK_STEMS.has(w);

/** The words of a phrase that name work, as stems. */
export function jobWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of Array.from(contentWords(text.replace(ROOM_PHRASES, 'showerroom'))))
    if (!GENERIC.has(w) && !GENERIC_STEMS.has(w) && !/^\d+$/.test(w)) out.add(w);
  return out;
}

/** One stem names the other: equal, a prefix of four letters or more, or held inside it ("grout" in "regrout"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && long.startsWith(short)) return true;
  return short.length >= 5 && long.includes(short);
}

/** The phrases one `job_type` value names: parenthesised detail dropped, then split on the separators Scoping uses. */
export function jobPhrasesOf(value: string): string[] {
  return value
    .replace(/\([^)]*\)/g, ' ')
    .split(/;|,|\n|\s+(?:and|&|plus|also|then)\s+/i)
    .map((p) =>
      p
        .replace(/^\s*(?:a|an|the|to|some)\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((p) => p && jobWords(p).size > 0);
}

/** Every word of `words` is named by one of `by`. */
function namedBy(words: ReadonlySet<string>, by: ReadonlySet<string>): boolean {
  return Array.from(words).every((w) => Array.from(by).some((x) => sameWord(w, x)));
}

/**
 * Every job the file's `job_type` facts name, oldest first, each phrase once, less any the customer
 * said was not their job. A rejection reaches back only: it drops a phrase recorded before it, never
 * one recorded after it (the customer restating the job they do want). A phrase whose work another
 * phrase already names is kept out, so "leaking kitchen tap" and "replace the kitchen tap" are one job.
 */
export function jobsNamed(file: CaseFile): string[] {
  const out: Array<{ phrase: string; words: Set<string> }> = [];
  file.facts.forEach((f, i) => {
    if (f.key !== 'job_type') return;
    const rejectedLater = file.facts
      .slice(i + 1)
      .filter((r) => r.key === JOB_REJECTED_FACT)
      .flatMap((r) => jobPhrasesOf(r.value))
      .map(jobWords);
    for (const phrase of jobPhrasesOf(f.value)) {
      const words = jobWords(phrase);
      if (rejectedLater.some((r) => namedBy(words, r))) continue;
      if (out.some((o) => namedBy(words, o.words) || namedBy(o.words, words))) continue;
      out.push({ phrase, words });
    }
  });
  return out.map((o) => o.phrase);
}

export interface LineWords {
  title: string;
  detail: string | null;
}

/**
 * True when the line's title or detail names the job by one of its words. A room or place word
 * counts only for a job that names nothing else.
 */
export function lineCovers(line: LineWords, job: string): boolean {
  const have = Array.from(jobWords(`${line.title} ${line.detail ?? ''}`));
  const words = Array.from(jobWords(job));
  const strong = words.filter((w) => !isWeak(w));
  return (strong.length ? strong : words).some((w) => have.some((x) => sameWord(w, x)));
}

/** The jobs no line covers, in the order they were named. */
export function uncoveredJobs(jobs: readonly string[], lines: readonly LineWords[]): string[] {
  return jobs.filter((job) => !lines.some((l) => lineCovers(l, job)));
}

/**
 * The first-pass lines no line of the second answer covers, so a second look can add lines but
 * never lose one. A line naming no work at all ("General repairs") is never lost, and one whose
 * title the second answer already carries is never brought back beside it.
 */
export function lostLines<L extends LineWords>(
  first: readonly L[],
  second: readonly LineWords[],
  covers: (line: LineWords, job: string) => boolean = lineCovers,
): L[] {
  const titles = new Set(second.map((s) => normalTitle(s.title)));
  return first.filter((l) => {
    const job = jobWords(l.title).size ? l.title : `${l.title} ${l.detail ?? ''}`;
    if (!jobWords(job).size || titles.has(normalTitle(l.title))) return false;
    return !second.some((s) => covers(s, job));
  });
}

const normalTitle = (t: string): string => t.trim().replace(/\s+/g, ' ').toLowerCase();

/** A line's title for a job the intake left out twice: the customer's own words, capitalised. */
export function lineTitleFor(job: string): string {
  const t = job.trim().replace(/\s+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

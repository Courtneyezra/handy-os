/**
 * The rulings record (docs/rulings.md): the captain's own answers on what the desk should do, by
 * number. It is the oracle the journeys cite, so a copy that has fallen behind must say so rather
 * than be read as current.
 *
 * The record states its own size on a line of its own ("AS AT <date>, this record holds <n> answers,
 * the highest being <m>"). A copy is sound when what it states is what it holds, and stale when the
 * live record states something else.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RULINGS_FILE = fileURLToPath(new URL('../../../docs/rulings.md', import.meta.url));

export interface RulingsRecord {
  /** What the record says of itself. */
  stated: { asAt: string; count: number; highest: number } | null;
  /** The answer numbers it actually holds, in the order written. */
  answers: number[];
}

const STATED =
  /^AS AT (\d{1,2} [A-Z][a-z]{2} \d{4}), this record holds (\d+) answers, the highest being (\d+)\./m;
const ANSWER = /^\*\*(\d+)\. /gm;

export function parseRulings(text: string): RulingsRecord {
  const m = STATED.exec(text);
  return {
    stated: m ? { asAt: m[1]!, count: Number(m[2]), highest: Number(m[3]) } : null,
    answers: [...text.matchAll(ANSWER)].map((a) => Number(a[1])),
  };
}

export const readRulings = (file: string = RULINGS_FILE): RulingsRecord =>
  parseRulings(fs.readFileSync(file, 'utf8'));

/** Every way a record disagrees with itself, in words; an empty list is a sound record. */
export function rulingsProblems(record: RulingsRecord): string[] {
  const problems: string[] = [];
  const { stated, answers } = record;
  if (!stated)
    return [
      'the record does not state its size ("AS AT <date>, this record holds <n> answers, the highest being <m>.")',
    ];
  const seen = new Set<number>();
  for (const n of answers) {
    if (seen.has(n)) problems.push(`answer ${n} is written twice`);
    seen.add(n);
  }
  if (seen.size !== stated.count)
    problems.push(`the record states ${stated.count} answers and holds ${seen.size}`);
  const highest = Math.max(0, ...answers);
  if (highest !== stated.highest)
    problems.push(`the record states its highest answer is ${stated.highest} and it is ${highest}`);
  for (let n = 1; n <= highest; n++) if (!seen.has(n)) problems.push(`answer ${n} is missing`);
  return problems;
}

/** Why a copy is behind the live record, in words; null when the two state the same thing. */
export function staleness(copy: RulingsRecord, live: RulingsRecord): string | null {
  if (!copy.stated || !live.stated)
    return 'one of the two records does not state its size, so they cannot be compared';
  const say = (s: NonNullable<RulingsRecord['stated']>) =>
    `${s.count} answers, highest ${s.highest}, as at ${s.asAt}`;
  if (say(copy.stated) === say(live.stated)) return null;
  return `STALE: the copy states ${say(copy.stated)}; the live record states ${say(live.stated)}`;
}

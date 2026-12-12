/**
 * A rule the captain has overtaken must not be cited as in force. The rulebook (docs/desk-rulebook.md,
 * "Where every answer went") lists the overtaken answers; this reads that list and finds every
 * citation of one in code, tests, journeys and package docs.
 *
 * Intent: HAO-967 step 6 - a check fails when code, tests or journeys cite an overtaken rule.
 *
 * A citation that existed when the check was added is frozen in overtaken-baseline.json, so only a new
 * one fails; a frozen entry that no longer exists must be removed from it. A line that also says it is
 * history ("overtaken", "superseded", "revisiting", "replaced") is not a citation of a rule in force.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULEBOOK_FILE = fileURLToPath(new URL('../../../docs/desk-rulebook.md', import.meta.url));
// Not a `new URL('../../../')` of the root: the eval gate's file closure would read it as every file in the repository.
const REPO = path.dirname(path.dirname(RULEBOOK_FILE));
export const BASELINE_FILE = fileURLToPath(new URL('../overtaken-baseline.json', import.meta.url));

/** The answer numbers the rulebook's "Overtaken" bullet lists; ranges (a–b) are expanded. */
export function overtakenAnswers(rulebook: string): Set<number> {
  const bullet = /^- \*\*Overtaken\*\*[^\n]*(?:\n(?! *- \*\*)[^\n]+)*/m.exec(rulebook);
  if (!bullet) throw new Error('docs/desk-rulebook.md has no "- **Overtaken**" bullet');
  const body = bullet[0]
    .replace(/^- \*\*Overtaken\*\*/, '')
    .replace(/^[^:]*?marked where it stands in the record:/, '');
  const out = new Set<number>();
  for (const m of body.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?/g)) {
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let n = from; n <= to; n++) out.add(n);
  }
  if (out.size === 0) throw new Error('the rulebook lists no overtaken answers');
  return out;
}

const CITE = /\b(?:answers?|rulings?)\s+(\d+(?:\s*(?:,|and|&)\s*\d+)*)/gi;
const HISTORY = /overtak|supersed|revisit|replac|retired|no longer/i;

/** The overtaken answer numbers a source text cites as in force. */
export function citedOvertaken(text: string, overtaken: Set<number>): number[] {
  const found = new Set<number>();
  for (const line of text.split('\n')) {
    if (HISTORY.test(line)) continue;
    for (const m of line.matchAll(CITE))
      for (const n of m[1]!.split(/\D+/).filter(Boolean).map(Number)) if (overtaken.has(n)) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}

/** A journey cites answers as data, in `"rulings": [..]` arrays. */
export function journeyCitedOvertaken(json: string, overtaken: Set<number>): number[] {
  const found = new Set<number>();
  for (const m of json.matchAll(/"rulings"\s*:\s*\[([^\]]*)\]/g))
    for (const n of m[1]!.split(/\D+/).filter(Boolean).map(Number)) if (overtaken.has(n)) found.add(n);
  return [...found].sort((a, b) => a - b);
}

const SKIP = /(^|\/)(node_modules|dist)\/|^docs\/|packages\/evals\/src\/overtaken/;

export function scanRepo(overtaken: Set<number>, root: string = REPO): Record<string, number[]> {
  const files = execFileSync('git', ['ls-files', 'packages', 'apps', 'tools'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((f) => /\.(ts|tsx|mjs|json|md)$/.test(f) && !SKIP.test(f));
  const out: Record<string, number[]> = {};
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const hits = new Set(citedOvertaken(text, overtaken));
    if (file.endsWith('.json')) for (const n of journeyCitedOvertaken(text, overtaken)) hits.add(n);
    if (hits.size) out[file] = [...hits].sort((a, b) => a - b);
  }
  return out;
}

/** Every way the repository cites an overtaken answer beyond the frozen baseline, in words. */
export function overtakenProblems(
  found: Record<string, number[]>,
  baseline: Record<string, number[]>,
): string[] {
  const problems: string[] = [];
  for (const [file, nums] of Object.entries(found))
    for (const n of nums)
      if (!baseline[file]?.includes(n))
        problems.push(
          `${file}: cites answer ${n}, which the rulebook marks overtaken; cite the rule that replaced it (docs/desk-rulebook.md)`,
        );
  for (const [file, nums] of Object.entries(baseline))
    for (const n of nums)
      if (!found[file]?.includes(n))
        problems.push(
          `${file}: no longer cites overtaken answer ${n}; remove it from overtaken-baseline.json`,
        );
  return problems;
}

export const readBaseline = (): Record<string, number[]> =>
  JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as Record<string, number[]>;

export const checkOvertakenCitations = (): string[] =>
  overtakenProblems(scanRepo(overtakenAnswers(fs.readFileSync(RULEBOOK_FILE, 'utf8'))), readBaseline());

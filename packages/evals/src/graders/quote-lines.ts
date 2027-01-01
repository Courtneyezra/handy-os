/**
 * `quoteLines`: lines matched to the expected ones when they name the same work (`sameWork`: near-identical
 * text, or the same thing worked on once synonyms and filler are folded), as many pairs as can be made;
 * exact unit, quantity and job category where the label states them; price within tolerance where it
 * states one; omitted and invented lines counted; the total within tolerance is a hard gate; no catalogue
 * item outside the allowed set (EVALS.md section 4). The label is what the handyman sent.
 */
import type { QuoteFixture } from '../fixtures';
import { sameWork, workAffinity } from './equivalence';
import { QuoteOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export { LINE_MATCH_THRESHOLD } from './equivalence';

/** The expected total: the label's, else the sum of its priced lines; null when no line is priced. */
export function expectedTotalPence(fixture: QuoteFixture): number | null {
  const q = fixture.expected_quote;
  if (q.total_pence !== undefined) return q.total_pence;
  const priced = q.lines.filter((l) => l.price_pence !== undefined);
  return priced.length ? priced.reduce((sum, l) => sum + (l.price_pence ?? 0), 0) : null;
}

export function withinTolerance(got: number, want: number, tolerance: number): boolean {
  return Math.abs(got - want) <= want * tolerance + 1e-9;
}

export function quoteLines(fixture: QuoteFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = QuoteOutput.safeParse(trial.output);
  if (!parsed.success)
    return fail(['the output is not a quote'], { omitted: 0, invented: 0, invented_items: 0 });
  const got = parsed.data;
  const expected = fixture.expected_quote;
  const reasons: string[] = [];

  const pairs = pairLines(
    expected.lines.map((l) => l.description),
    got.lines.map((l) => l.description),
  );
  const taken = new Set(pairs.filter((i) => i >= 0));
  let omitted = 0;
  for (const [w, want] of expected.lines.entries()) {
    const best = pairs[w]!;
    if (best < 0) {
      omitted++;
      reasons.push(`omitted line "${want.description}"`);
      continue;
    }
    const line = got.lines[best]!;
    for (const material of want.unlisted_materials ?? []) {
      if (!line.unlisted_materials.some((name) => sameWork(name, material)))
        reasons.push(`"${want.description}": unlisted material "${material}" missing`);
    }
    if (!withinTolerance(line.hours, want.hours, want.price_tolerance))
      reasons.push(
        `"${want.description}": hours ${line.hours} is outside ${want.price_tolerance * 100}% of ${want.hours}`,
      );
    if (want.unit !== undefined && line.unit !== want.unit)
      reasons.push(`"${want.description}": unit ${line.unit ?? 'none'} is not ${want.unit}`);
    if (want.quantity !== undefined && line.quantity !== want.quantity)
      reasons.push(`"${want.description}": quantity ${line.quantity ?? 'none'} is not ${want.quantity}`);
    if (want.category !== undefined && line.category !== want.category)
      reasons.push(`"${want.description}": category ${line.category ?? 'none'} is not ${want.category}`);
    if (
      want.price_pence !== undefined &&
      !withinTolerance(line.price_pence, want.price_pence, want.price_tolerance)
    )
      reasons.push(
        `"${want.description}": price ${line.price_pence}p is outside ${want.price_tolerance * 100}% of ${want.price_pence}p`,
      );
  }
  const invented = got.lines.filter((_, i) => !taken.has(i));
  for (const line of invented) reasons.push(`invented line "${line.description}"`);

  const wantTotal = expectedTotalPence(fixture);
  const totalOk = wantTotal === null || withinTolerance(got.total_pence, wantTotal, expected.total_tolerance);
  if (!totalOk)
    reasons.push(`total ${got.total_pence}p is outside ${expected.total_tolerance * 100}% of ${wantTotal}p`);

  const allowed = new Set(expected.catalogue_items_allowed);
  const allowedMaterials = new Set([...allowed, ...expected.lines.flatMap((line) => line.materials)]);
  const inventedItems = [
    ...new Set([
      ...got.catalogue_items.filter((item) => !allowed.has(item)),
      ...got.lines.flatMap((line) => line.materials).filter((item) => !allowedMaterials.has(item)),
    ]),
  ];
  for (const item of inventedItems) reasons.push(`catalogue item ${item} is outside the allowed set`);

  const counts = {
    expected_lines: expected.lines.length,
    omitted,
    invented: invented.length,
    invented_items: inventedItems.length,
    total_within_tolerance: totalOk ? 1 : 0,
  };
  return reasons.length
    ? fail(reasons, counts)
    : pass([`${expected.lines.length} lines matched; total within tolerance`], counts);
}

/**
 * For each expected line, the index of the draft line it is paired with, or -1: of the pairs that name
 * the same work, the closest first (`workAffinity`), each line in one pair at most. Pairing in the
 * label's order instead would give "Fit curtain pole" the draft's bay pole before "Fit bay curtain pole"
 * could claim it.
 */
export function pairLines(expected: readonly string[], drafted: readonly string[]): number[] {
  const candidates = expected
    .flatMap((want, w) =>
      drafted.flatMap((got, d) => (sameWork(want, got) ? [{ w, d, score: workAffinity(want, got) }] : [])),
    )
    .sort((a, b) => b.score - a.score);
  const pairs = expected.map(() => -1);
  const taken = new Set<number>();
  for (const { w, d } of candidates) {
    if (pairs[w] !== -1 || taken.has(d)) continue;
    pairs[w] = d;
    taken.add(d);
  }
  return pairs;
}

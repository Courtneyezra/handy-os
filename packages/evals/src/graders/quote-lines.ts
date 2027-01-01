/**
 * `quoteLines`: lines matched to the expected ones by description similarity (threshold 0.8);
 * exact unit, quantity and job category where the label states them; price within tolerance where it states one;
 * omitted and invented lines counted; the total within tolerance is a hard gate; no catalogue item
 * outside the allowed set (EVALS.md section 4). The label is what the handyman sent.
 */
import type { QuoteFixture } from '../fixtures';
import { similarity } from './text';
import { QuoteOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export const LINE_MATCH_THRESHOLD = 0.8;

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

  // Match each expected line to the most similar unmatched draft line.
  const taken = new Set<number>();
  let omitted = 0;
  for (const want of expected.lines) {
    let best = -1;
    let bestScore = 0;
    got.lines.forEach((line, i) => {
      if (taken.has(i)) return;
      const s = similarity(line.description, want.description);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    });
    if (best < 0 || bestScore < LINE_MATCH_THRESHOLD) {
      omitted++;
      reasons.push(`omitted line "${want.description}"`);
      continue;
    }
    taken.add(best);
    const line = got.lines[best]!;
    for (const material of want.unlisted_materials ?? []) {
      if (!line.unlisted_materials.some((name) => similarity(name, material) >= LINE_MATCH_THRESHOLD))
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

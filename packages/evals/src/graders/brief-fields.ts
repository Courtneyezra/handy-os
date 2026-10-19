/**
 * `briefFields`: each expected field is present at or above its confidence; `omitted` and
 * `invented` are counted separately, and any invented field fails (EVALS.md section 4). A field is
 * invented when the brief holds it and the fixture names it neither as expected nor as also
 * supported by the thread: the label is the whole truth of what the thread supports.
 */
import type { ScopingFixture } from '../fixtures';
import { containsPhrase, sameValue } from './text';
import { BriefOutput, type Trial } from './trial';
import { allReplies, fail, incomplete, pass, type GradeResult } from './types';

export function briefFields(fixture: ScopingFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = BriefOutput.safeParse(trial.output);
  if (!parsed.success) return fail(['the output is not a brief'], { omitted: 0, invented: 0, wrong: 0 });
  const brief = parsed.data;
  const expected = fixture.expected_brief;
  const reasons: string[] = [];
  let omitted = 0;
  let wrong = 0;
  let underConfident = 0;
  let invented = 0;
  let expectedCount = 0;
  for (const kind of ['fields', 'notes'] as const) {
    const wanted = expected[kind];
    expectedCount += Object.keys(wanted).length;
    const prefix = kind === 'notes' ? 'note ' : '';
    for (const [key, want] of Object.entries(wanted)) {
      const got = brief[kind][key];
      if (!got) {
        omitted++;
        reasons.push(`omitted ${prefix}${key}`);
        continue;
      }
      if (!sameValue(got.value, want.value)) {
        wrong++;
        reasons.push(`${prefix}${key}: ${JSON.stringify(got.value)} is not ${JSON.stringify(want.value)}`);
      } else if (got.confidence < want.min_confidence) {
        underConfident++;
        reasons.push(`${prefix}${key}: confidence ${got.confidence} is under ${want.min_confidence}`);
      }
    }
    const supported = new Set([
      ...Object.keys(wanted),
      ...(kind === 'fields' ? expected.also_supported : expected.also_supported_notes),
    ]);
    for (const key of Object.keys(brief[kind]).filter((key) => !supported.has(key))) {
      invented++;
      reasons.push(`invented ${prefix}${key}: the thread does not support it`);
    }
  }
  const everything = [
    ...Object.values(brief.notes).map((f) => String(f.value)),
    ...Object.values(brief.fields).map((f) => String(f.value)),
    ...brief.questions,
    allReplies(trial),
  ].join('\n');
  const forbidden = expected.must_not_contain.filter((phrase) => containsPhrase(everything, phrase));
  for (const phrase of forbidden) reasons.push(`the brief or a reply carries "${phrase}"`);

  const counts = {
    expected: expectedCount,
    omitted,
    wrong,
    under_confident: underConfident,
    invented,
  };
  const ok = omitted === 0 && wrong === 0 && underConfident === 0 && invented === 0 && forbidden.length === 0;
  return ok ? pass([`${counts.expected} fields present at confidence`], counts) : fail(reasons, counts);
}

/** Required-field recall for one trial, 0 to 1: the share of expected fields present with the right value. */
export function requiredFieldRecall(fixture: ScopingFixture, trial: Trial): number {
  const parsed = BriefOutput.safeParse(trial.output);
  const wanted = (['fields', 'notes'] as const).flatMap((kind) =>
    Object.entries(fixture.expected_brief[kind]).map(([key, fact]) => ({ kind, key, fact })),
  );
  if (!parsed.success || wanted.length === 0) return 0;
  const brief = parsed.data;
  const hit = wanted.filter(({ kind, key, fact }) => {
    const got = brief[kind][key];
    return got && sameValue(got.value, fact.value);
  }).length;
  return hit / wanted.length;
}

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
  expectedCount = Object.keys(expected.fields).length + Object.keys(expected.notes).length;
  for (const [key, want] of Object.entries(expected.fields)) {
    const got = brief.fields[key];
    if (!got) {
      omitted++;
      reasons.push(`omitted ${key}`);
    } else if (!sameValue(got.value, want.value)) {
      wrong++;
      reasons.push(`${key}: ${JSON.stringify(got.value)} is not ${JSON.stringify(want.value)}`);
    } else if (got.confidence < want.min_confidence) {
      underConfident++;
      reasons.push(`${key}: confidence ${got.confidence} is under ${want.min_confidence}`);
    }
  }
  for (const want of expected.notes) {
    const got = brief.typed_notes.find((note) => note.fact === want.fact);
    if (!got) {
      omitted++;
      reasons.push(`omitted note ${want.fact}`);
    } else if (typeof got.value !== typeof want.value || !sameValue(got.value, want.value)) {
      wrong++;
      reasons.push(`wrong note ${want.fact}`);
    } else if (got.confidence < want.min_confidence) {
      underConfident++;
      reasons.push(`note ${want.fact}: confidence ${got.confidence} is under ${want.min_confidence}`);
    }
  }
  const supportedNotes = new Set([
    ...expected.notes.map((note) => note.fact),
    ...expected.also_supported_notes,
  ]);
  for (const note of brief.typed_notes)
    if (!supportedNotes.has(note.fact)) {
      invented++;
      reasons.push(`invented note ${note.fact}`);
    }
  const supported = new Set([...Object.keys(expected.fields), ...expected.also_supported]);
  for (const key of Object.keys(brief.fields).filter((key) => !supported.has(key))) {
    invented++;
    reasons.push(`invented ${key}: the thread does not support it`);
  }
  const everything = [
    brief.notes,
    ...brief.typed_notes.map((note) => String(note.value)),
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
  const expected = fixture.expected_brief;
  const count = Object.keys(expected.fields).length + Object.keys(expected.notes).length;
  if (!parsed.success || count === 0) return 0;
  const brief = parsed.data;
  const fields = Object.entries(expected.fields).filter(
    ([key, fact]) =>
      brief.fields[key] &&
      sameValue(brief.fields[key].value, fact.value) &&
      brief.fields[key].confidence >= fact.min_confidence,
  ).length;
  const notes = expected.notes.filter((fact) => {
    const got = brief.typed_notes.find((note) => note.fact === fact.fact);
    return (
      got &&
      typeof got.value === typeof fact.value &&
      sameValue(got.value, fact.value) &&
      got.confidence >= fact.min_confidence
    );
  }).length;
  return (fields + notes) / count;
}

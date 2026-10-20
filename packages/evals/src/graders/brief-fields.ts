/**
 * `briefFields`: each expected field is present at or above its confidence; `omitted` and
 * `invented` are counted separately, and any invented field fails (EVALS.md section 3). A field is
 * invented when the brief holds it and the fixture names it neither as expected nor as also
 * supported by the thread: the label is the whole truth of what the thread supports.
 */
import type { ScopingFixture } from '../fixtures';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { LINE_MATCH_THRESHOLD } from './quote-lines';
import { containsPhrase, normalise, similarity } from './text';
import { BriefOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

/** EVALS.md section 3: free text uses quoteLines' deterministic 0.8 description match. */
function matchesValue(got: unknown, want: unknown, enumerated = false): boolean {
  if (!enumerated && typeof got === 'string') {
    const scalar = got.trim();
    if (typeof want === 'number' && scalar !== '' && Number.isFinite(Number(scalar))) got = Number(scalar);
    if (typeof want === 'boolean' && /^(true|false)$/i.test(scalar)) got = scalar.toLowerCase() === 'true';
  }
  if (enumerated || typeof got !== 'string' || typeof want !== 'string') return got === want;
  return similarity(got, want) >= LINE_MATCH_THRESHOLD;
}

function matchesField(fixture: ScopingFixture, key: string, got: unknown, want: unknown): boolean {
  const field = GATE_TAXONOMY.categories
    .find((category) => category.id === fixture.category)
    ?.fields.find((field) => field.key === key);
  return matchesValue(got, want, field?.values !== undefined);
}

/** Unordered property tokens, with the grammatical forms of supply normalized. */
function factTokens(fact: string): string {
  return normalise(fact)
    .split(' ')
    .filter((token) => token !== 'by')
    .map((token) => (token === 'supplied' || token === 'supplies' ? 'supply' : token))
    .sort()
    .join(' ');
}

function requiredNote(notes: ReturnType<typeof BriefOutput.parse>['typed_notes'], fact: string) {
  return (
    notes.find((note) => note.fact === fact) ??
    notes.find((note) => factTokens(note.fact) === factTokens(fact))
  );
}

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
  const expectedCount = Object.keys(expected.fields).length + Object.keys(expected.notes).length;
  for (const [key, want] of Object.entries(expected.fields)) {
    const got = brief.fields[key];
    if (!got) {
      omitted++;
      reasons.push(`omitted ${key}`);
    } else if (!matchesField(fixture, key, got.value, want.value)) {
      wrong++;
      reasons.push(`${key}: ${JSON.stringify(got.value)} is not ${JSON.stringify(want.value)}`);
    } else if (got.confidence < want.min_confidence) {
      underConfident++;
      reasons.push(`${key}: confidence ${got.confidence} is under ${want.min_confidence}`);
    }
  }
  for (const want of expected.notes) {
    const got = requiredNote(brief.typed_notes, want.fact);
    if (!got) {
      omitted++;
      reasons.push(`omitted note ${want.fact}`);
    } else if (!matchesValue(got.value, want.value)) {
      wrong++;
      reasons.push(`wrong note ${want.fact}`);
    } else if (got.confidence < want.min_confidence) {
      underConfident++;
      reasons.push(`note ${want.fact}: confidence ${got.confidence} is under ${want.min_confidence}`);
    }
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
  ].join('\n');
  const forbidden = expected.must_not_contain.filter((phrase) => containsPhrase(everything, phrase));
  for (const phrase of forbidden) reasons.push(`the brief carries "${phrase}"`);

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
      matchesField(fixture, key, brief.fields[key].value, fact.value) &&
      brief.fields[key].confidence >= fact.min_confidence,
  ).length;
  const notes = expected.notes.filter((fact) => {
    const got = requiredNote(brief.typed_notes, fact.fact);
    return got && matchesValue(got.value, fact.value) && got.confidence >= fact.min_confidence;
  }).length;
  return (fields + notes) / count;
}

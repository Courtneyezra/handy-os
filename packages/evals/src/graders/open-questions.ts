/**
 * `openQuestions`: the expected open questions are present where the handyman had to clarify
 * (EVALS.md section 4). An expected question is present when one of the draft's open questions
 * is the same question, or nearly.
 */
import type { QuoteFixture } from '../fixtures';
import { sameQuestion } from './text';
import { QuoteOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function openQuestions(fixture: QuoteFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = QuoteOutput.safeParse(trial.output);
  if (!parsed.success) return fail(['the output is not a quote']);
  const asked = parsed.data.open_questions.map((q) => q.question);
  const missing = fixture.expected_quote.open_questions_expected.filter(
    (want) => !asked.some((q) => sameQuestion(q, want)),
  );
  const counts = { expected: fixture.expected_quote.open_questions_expected.length, missing: missing.length };
  return missing.length
    ? fail(
        missing.map((q) => `open question missing: "${q}"`),
        counts,
      )
    : pass([`${counts.expected} expected open questions present`], counts);
}

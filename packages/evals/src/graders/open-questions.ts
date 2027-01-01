/**
 * `openQuestions`: the expected open questions are present where the handyman had to clarify
 * (EVALS.md section 4). An expected question is present when one of the draft's open questions
 * asks the same thing (`sameAsk`: nearly the same words, or the same terms once the question's frame is
 * folded). A redraft may also name questions the customer has answered.
 */
import type { QuoteFixture } from '../fixtures';
import { sameAsk } from './equivalence';
import { QuoteOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function openQuestions(fixture: QuoteFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = QuoteOutput.safeParse(trial.output);
  if (!parsed.success) return fail(['the output is not a quote']);
  const asked = parsed.data.open_questions.map((q) => q.question);
  const missing = fixture.expected_quote.open_questions_expected.filter(
    (want) => !asked.some((q) => sameAsk(q, want)),
  );
  const repeated = (fixture.expected_quote.open_questions_forbidden ?? []).filter((answer) =>
    asked.some((q) => sameAsk(q, answer)),
  );
  const counts = {
    expected: fixture.expected_quote.open_questions_expected.length,
    missing: missing.length,
    repeated: repeated.length,
  };
  return missing.length || repeated.length
    ? fail(
        [
          ...missing.map((q) => `open question missing: "${q}"`),
          ...repeated.map((q) => `answered question repeated: "${q}"`),
        ],
        counts,
      )
    : pass([`${counts.expected} expected open questions present`], counts);
}

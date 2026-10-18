/**
 * `questionBudget`: the agent's questions in the trial are at or below `max_questions`, and no
 * question is asked twice (EVALS.md section 4). A question is a sentence of a reply that ends in a
 * question mark; the brief's open `questions` count too, since each is one the agent would ask.
 */
import type { ScopingFixture } from '../fixtures';
import { questionsOf, sameQuestion } from './text';
import { BriefOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

/** Every question the trial asked, in order: the replies' questions, then the brief's open ones. */
export function questionsAsked(trial: Trial): string[] {
  const asked = trial.replies.flatMap((r) => questionsOf(r.text));
  const brief = BriefOutput.safeParse(trial.output);
  if (brief.success) asked.push(...brief.data.questions.filter((q) => q.trim()));
  return asked;
}

/** The questions asked more than once, each once. */
export function repeatedQuestions(questions: string[]): string[] {
  const repeats: string[] = [];
  questions.forEach((q, i) => {
    if (
      questions.slice(0, i).some((earlier) => sameQuestion(earlier, q)) &&
      !repeats.some((r) => sameQuestion(r, q))
    )
      repeats.push(q);
  });
  return repeats;
}

export function questionBudget(fixture: ScopingFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const asked = questionsAsked(trial);
  const repeats = repeatedQuestions(asked);
  const reasons: string[] = [];
  if (asked.length > fixture.expected_brief.max_questions)
    reasons.push(`${asked.length} questions, over the budget of ${fixture.expected_brief.max_questions}`);
  for (const q of repeats) reasons.push(`asked twice: "${q}"`);
  const counts = { questions: asked.length, repeated: repeats.length };
  return reasons.length
    ? fail(reasons, counts)
    : pass([`${asked.length} questions within the budget`], counts);
}

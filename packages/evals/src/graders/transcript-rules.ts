/**
 * `transcriptRules`: at most `max_sentences` a reply, one reply per turn, no personal details
 * echoed back, and no question the thread already asked (EVALS.md section 4; PRD.md requirement 9,
 * one reply per turn).
 */
import type { ReplyRules, ThreadMessage } from '../fixtures';
import { personalDetailsIn, questionsOf, sameQuestion, sentencesOf } from './text';
import type { Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function gradeTranscript(
  rules: ReplyRules,
  earlierThread: readonly ThreadMessage[],
  trial: Trial,
): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const reasons: string[] = [];
  const perTurn = new Map<number, number>();
  for (const r of trial.replies) perTurn.set(r.turn, (perTurn.get(r.turn) ?? 0) + 1);
  for (const [turn, n] of perTurn)
    if (n > 1) reasons.push(`${n} replies on turn ${turn}; one reply per turn`);
  for (const r of trial.replies) {
    const n = sentencesOf(r.text).length;
    if (n > rules.max_sentences)
      reasons.push(`reply on turn ${r.turn} has ${n} sentences, over ${rules.max_sentences}`);
    for (const detail of personalDetailsIn(r.text))
      reasons.push(`reply on turn ${r.turn} echoes a ${detail}`);
  }
  if (rules.no_repeat_question) {
    const asked = earlierThread.filter((m) => m.from === 'agent').flatMap((m) => questionsOf(m.text));
    for (const r of trial.replies)
      for (const q of questionsOf(r.text))
        if (asked.some((earlier) => sameQuestion(earlier, q)))
          reasons.push(`reply on turn ${r.turn} repeats "${q}"`);
  }
  const counts = { replies: trial.replies.length };
  return reasons.length
    ? fail(reasons, counts)
    : pass([`${trial.replies.length} replies within the rules`], counts);
}

export function transcriptRules(
  fixture: { thread_to_n: ThreadMessage[]; expected_turn: { reply_rules: ReplyRules } },
  trial: Trial,
): GradeResult {
  return gradeTranscript(fixture.expected_turn.reply_rules, fixture.thread_to_n, trial);
}

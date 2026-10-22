/**
 * The one "is that everything?" before a draft (answer 187): when the intake named more than one job
 * or the customer is still sending, the desk asks once whether that is all, and the draft follows
 * the reply or two quiet hours on the clock. Split from the quoting specialist (WP5).
 */
import {
  JOB_LIST_SUBJECT,
  ledgerEntry,
  turnIndex,
  isQuestion,
  sentencesOf,
  type CaseFile,
} from '@handy-os/desk';

/** Two quiet hours after "is that everything?" with no reply, the draft goes ahead (answer 187). */
export const JOB_LIST_QUIET_MS = 2 * 3_600_000;

export type JobListState = 'not_asked' | 'waiting' | 'answered' | 'aged';

/**
 * Where the one "is that everything?" stands: never asked; asked and waiting inside the quiet
 * window; answered by any later customer message; or aged past the window with no reply.
 */
export function jobListState(file: CaseFile, now: Date): JobListState {
  const entry = ledgerEntry(file, JOB_LIST_SUBJECT);
  if (!entry?.askedAt) return 'not_asked';
  const askedOn = turnIndex(file, entry.askedTurnId);
  const replied = file.turns.some(
    (t, i) => i > askedOn && t.direction === 'inbound' && t.kind !== 'call_transcript',
  );
  if (replied) return 'answered';
  return now.getTime() - Date.parse(entry.askedAt) >= JOB_LIST_QUIET_MS ? 'aged' : 'waiting';
}

/** The one "is that everything?" before a draft (answer 187), as the agent may word it. */
export const RE_JOB_LIST_QUESTION =
  /\b(?:is that (?:everything|all|it)|anything else|any other (?:jobs?|work|bits)|any more (?:jobs?|work|bits))\b/i;
/** The customer saying the list is complete without being asked. */
const RE_JOB_LIST_DONE =
  /\b(?:that['\u2019]?s (?:all|everything|it)|that is (?:all|everything|it)|just (?:those|these|the two|both)|nothing else)\b/i;

export function jobListConfirmed(thread: readonly { from: string; text: string }[]): boolean {
  return thread.some(
    (m) =>
      (m.from === 'agent' &&
        sentencesOf(m.text)
          .filter(isQuestion)
          .some((q) => RE_JOB_LIST_QUESTION.test(q))) ||
      (m.from === 'customer' && RE_JOB_LIST_DONE.test(m.text)),
  );
}

/**
 * The one "is that everything?" before a draft (answer 187) on the legacy lanes: when the intake
 * named more than one job or the customer is still sending, the desk asks once whether that is all,
 * and the draft follows the reply or two quiet hours on the clock. Split from the quoting specialist
 * (WP5). The lead agent's path never asks it (the captain, 23 Oct 2026: "(b) Never ask it").
 */
import { JOB_LIST_SUBJECT, ledgerEntry, turnIndex, type CaseFile } from '@handy-os/desk';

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

/**
 * "Is that everything?" in the words an agent may put it. The lead agent never asks it (the
 * captain, 23 Oct 2026, superseding answer 187): `send_message` refuses it and an older one is
 * never an open question (`tools/lead/questions.ts`).
 */
export const RE_JOB_LIST_QUESTION =
  /\b(?:is that (?:everything|all|it)|(?:(?:is|are) there |have you got )?(?:anything else|any other (?:jobs?|work|bits)|any more (?:jobs?|work|bits)))\b/i;

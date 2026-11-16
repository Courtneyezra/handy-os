/**
 * A turn the model could not answer is run again by itself.
 *
 * When the lead agent's turn fails because the model could not be reached (a gateway 500, a time-out),
 * the turn is held and a `model_failure` card goes on Ben's desk. Before this, only a person resolving
 * that card ran the turn again, so a customer waited on someone noticing. Now the hold also schedules
 * `case.model_retry`: a few minutes later the item is released by rule and the turn runs again through
 * the same path a person's release takes (`case.released`, the desk's `released`). Released, the item's
 * card is cleared with it (`raiseConversationHolds`).
 *
 * The retries are bounded: after `MODEL_RETRY_LIMIT` failed runs of the same turn, nothing more is
 * scheduled and the card stays for Ben. Nothing is said to the customer here: a held turn is silent
 * (the 18 Sep 2026 ruling that removed the held acknowledgement).
 */
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, type BusinessScope } from '@handy-os/db';
import type { ApproverSlot, HoldRelease } from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';

/**
 * How the lead agent's turn loop opens the hold it leaves when a pass of the turn failed at the model
 * (agents' desk-turn.ts): the first pass, or the pass asking the quoter's questions.
 * Only that item is run again by itself: another item held on the same turn (a low-confidence reading,
 * a complaint, a refused reply) is Ben's, even when a model call on that turn failed too.
 */
export const LEAD_TURN_FAILED_HOLD = "the lead agent's turn failed ";

/** How many failed runs of one turn are retried by themselves before the card is left for Ben. */
export const MODEL_RETRY_LIMIT = 3;

/** The wait before each automatic run: a little longer each time the model fails the same turn. */
export const MODEL_RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000] as const;

/** The rule that releases the item, recorded as the release's approver so it never reads as Ben's. */
const RULE_ID = 'model-retry';

/**
 * Queue the automatic run for a held item whose turn the model failed. `failedRuns` is how many runs of
 * that turn have failed so far; past the limit nothing is queued. Once per item.
 */
export async function scheduleModelRetry(
  scope: BusinessScope,
  input: { caseFileId: string; itemId: string; failedRuns: number; at: Date },
): Promise<boolean> {
  if (input.failedRuns < 1 || input.failedRuns > MODEL_RETRY_LIMIT) return false;
  const delay = MODEL_RETRY_DELAYS_MS[input.failedRuns - 1] ?? MODEL_RETRY_DELAYS_MS.at(-1)!;
  await enqueueJob(
    scope,
    {
      type: 'case.model_retry',
      payload: { caseFileId: input.caseFileId, itemId: input.itemId },
      dedupeKey: `case.model_retry:${input.itemId}`,
      runAt: new Date(input.at.getTime() + delay),
    },
    input.at,
  );
  return true;
}

/**
 * Release a held item by rule so its turn can run again. Refuses (returns false) when the item is no
 * longer held for another reason: a person answered it, or the customer's next message moved the case on.
 */
export async function releaseForModelRetry(
  scope: BusinessScope,
  input: { caseFileId: string; itemId: string; at: Date },
): Promise<boolean> {
  const stored = await loadCaseFile(scope, input.caseFileId);
  if (!stored) return false;
  const { file } = stored;
  const item = file.held.find((i) => i.id === input.itemId);
  // Released by this rule already: the queue is running the job again after the run itself failed.
  if (!item)
    return file.releases.some(
      (r) => r.itemId === input.itemId && r.approver.kind === 'rules' && r.approver.id === RULE_ID,
    );
  const human = item.approver.kind === 'human' ? item.approver : item.approver.then;
  const approver: ApproverSlot = { kind: 'rules', id: RULE_ID, then: human };
  const release: HoldRelease = {
    itemId: item.id,
    approver,
    words: 'Run again by itself after the model could not answer',
    at: input.at.toISOString(),
    reason: item.reason,
    asked: item.asked,
    turnsBefore: file.turns.length,
    asksBefore: Object.fromEntries(file.ledger.map((l) => [l.subject, l.askCount])),
  };
  file.releases.push(release);
  file.held = file.held.filter((i) => i.id !== item.id);
  await saveCaseFile(scope, stored, { by: systemActor(RULE_ID), now: input.at });
  return true;
}

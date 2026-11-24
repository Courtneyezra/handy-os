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
 * The retries are bounded a customer's turn: after `MODEL_RETRY_LIMIT` automatic runs of the same
 * turn, nothing more is scheduled and the card stays for Ben. The count is of the TURN, never of the
 * held item: each run that fails holds a new item under a new id, so a limit counted an item was
 * never reached (24 Nov 2026: eight conversations run again some 3,150 times in 17 hours while the
 * gateway was out of credit). It is read from what the file already keeps, the rule's own releases
 * of the turn, so a file that looped before this stops at its next run with no repair to its data.
 *
 * A refusal that running again cannot cure is not run again at all (`modelFailureIsTransient`): out
 * of credit, a bad key, a request the provider will not take. The turn is held once, the customer
 * has the holding line, Ben has the card, and the business has its one alert that the desk cannot
 * answer (exceptions.ts `raiseDeskModelUnavailable`).
 */
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, type BusinessScope } from '@handy-os/db';
import type { ApproverSlot, CaseFile, HoldRelease } from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';

/**
 * How the lead agent's turn loop opens the hold it leaves when a pass of the turn failed at the model
 * (agents' desk-turn.ts): the first pass, or the pass asking the quoter's questions.
 * Only that item is run again by itself: another item held on the same turn (a low-confidence reading,
 * a complaint, a refused reply) is Ben's, even when a model call on that turn failed too.
 */
export const LEAD_TURN_FAILED_HOLD = "the lead agent's turn failed ";

/** How many times one customer turn is run again by itself before the card is left for Ben. */
export const MODEL_RETRY_LIMIT = 3;

/** The wait before each automatic run: a little longer each time the model fails the same turn. */
export const MODEL_RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000] as const;

/** The rule that releases the item, recorded as the release's approver so it never reads as Ben's. */
const RULE_ID = 'model-retry';

/**
 * Whether a model failure with this HTTP status may pass if the turn is run again. No status (a
 * time-out, a dropped connection), 408, 425, 429 and every 5xx may. Any other 4xx is the provider
 * refusing the account or the request itself: 402 out of credit, 401 and 403 a bad key, 400, 404,
 * 413 and 422 a request it will not take, and the same call a few minutes later is refused the same.
 * Decided on the number alone, never on the error's words.
 */
export function modelFailureIsTransient(status: number | null | undefined): boolean {
  if (status == null) return true;
  if (status === 408 || status === 425 || status === 429) return true;
  return status < 400 || status >= 500;
}

const byRule = (release: HoldRelease): boolean =>
  release.approver.kind === 'rules' && release.approver.id === RULE_ID;

/** Each rule's release with the turn it ran again: kept on the release, or read from the flag its item was raised with. */
function ruleReleases(
  file: Pick<CaseFile, 'releases' | 'flags'>,
): { release: HoldRelease; turnId: string | null }[] {
  const turnOfItem = new Map<string, string | null>();
  for (const flag of file.flags)
    if (flag.itemId && !turnOfItem.has(flag.itemId)) turnOfItem.set(flag.itemId, flag.turnId);
  return file.releases.filter(byRule).map((release) => ({
    release,
    turnId:
      release.turnId !== undefined
        ? release.turnId
        : ((release.itemId ? turnOfItem.get(release.itemId) : null) ?? null),
  }));
}

/**
 * How many times each customer turn on the file has been run again by this rule, by turn id: the
 * rule's releases, each counted against the turn its item was held on. Read from the file's own
 * history, so it holds whatever id the held item has now.
 */
export function modelRetriesOf(file: Pick<CaseFile, 'releases' | 'flags'>): Map<string, number> {
  const runs = new Map<string, number>();
  for (const { turnId } of ruleReleases(file)) if (turnId) runs.set(turnId, (runs.get(turnId) ?? 0) + 1);
  return runs;
}

/**
 * Queue the automatic run for a held item whose turn the model failed. `retries` is how many times
 * the rule has already run that turn again; at the limit nothing is queued. Once per turn and run:
 * the key is the turn's and the run's number, so no new held item can queue one more.
 */
export async function scheduleModelRetry(
  scope: BusinessScope,
  input: { caseFileId: string; itemId: string; turnId: string; retries: number; at: Date },
): Promise<boolean> {
  if (input.retries < 0 || input.retries >= MODEL_RETRY_LIMIT) return false;
  const delay = MODEL_RETRY_DELAYS_MS[input.retries] ?? MODEL_RETRY_DELAYS_MS.at(-1)!;
  await enqueueJob(
    scope,
    {
      type: 'case.model_retry',
      payload: { caseFileId: input.caseFileId, itemId: input.itemId },
      dedupeKey: `case.model_retry:${input.turnId}:${input.retries + 1}`,
      runAt: new Date(input.at.getTime() + delay),
    },
    input.at,
  );
  return true;
}

/**
 * Drop the rule's releases of one turn beyond the newest `MODEL_RETRY_LIMIT`. A turn is released by
 * the rule at most that many times, so there is something to drop only on a file that looped before
 * the limit was counted a turn: hundreds of entries, read again on every save. What stays still says
 * the turn's runs are spent. No person's release is ever dropped.
 */
function capRuleReleases(file: CaseFile, turnId: string): void {
  const ofTurn = ruleReleases(file)
    .filter((r) => r.turnId === turnId)
    .map((r) => r.release);
  if (ofTurn.length <= MODEL_RETRY_LIMIT) return;
  const dropped = new Set(ofTurn.slice(0, ofTurn.length - MODEL_RETRY_LIMIT));
  file.releases = file.releases.filter((release) => !dropped.has(release));
}

/**
 * Release a held item by rule so its turn can run again. Refuses (returns false) when the item is no
 * longer held for another reason: a person answered it, or the customer's next message moved the case on.
 *
 * Refuses too when the turn's runs are already spent, which only a job queued before the limit was
 * counted a turn can find: the item stays held, the rule's surplus releases are dropped, and the
 * file is saved once, which leaves Ben the card (`raiseConversationHolds`). No model is called.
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
  if (!item) return file.releases.some((r) => r.itemId === input.itemId && byRule(r));
  if (item.turnId && (modelRetriesOf(file).get(item.turnId) ?? 0) >= MODEL_RETRY_LIMIT) {
    capRuleReleases(file, item.turnId);
    await saveCaseFile(scope, stored, { by: systemActor(RULE_ID), now: input.at });
    return false;
  }
  const human = item.approver.kind === 'human' ? item.approver : item.approver.then;
  const approver: ApproverSlot = { kind: 'rules', id: RULE_ID, then: human };
  const release: HoldRelease = {
    itemId: item.id,
    turnId: item.turnId,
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

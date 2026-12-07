/**
 * A turn the model could not answer is run again by itself.
 *
 * When the lead agent's turn fails because the model could not be reached (a gateway 500, a time-out),
 * the turn is held and a `model_failure` card goes on Ben's desk. Before this, only a person resolving
 * that card ran the turn again, so a customer waited on someone noticing. Now the hold also schedules
 * `case.model_retry`: a few minutes later the item is released by rule and the turn runs again through
 * the same path a person's release takes (`case.released`, the desk's `released`). Released, the item's
 * card is cleared with it (`raiseConversationHolds`). No person answered anything, so the desk runs it
 * as the customer's own turn, where a person's release answers the one question held.
 *
 * A turn the customer has written past, and been answered on, is not run again (`newerMessageAnswered`):
 * that reply was written with the failed message in the thread, so running it again would send a second
 * reply to a message the conversation has moved past. The questions the case router read in it go to Ben
 * instead, on a card that holds nothing (the desk's `released`).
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
 *
 * A ready case whose price draft did not start is run again the same way (`case.draft_retry`), with
 * its own count, except that only the draft is run again: the customer's turn was read and recorded.
 * Her next message, or a quote on the case, ends it: the card goes to Ben instead
 * (`draftSuperseded`).
 */
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, type BusinessScope } from '@handy-os/db';
import {
  coveredByReply,
  type ApproverSlot,
  type CaseFile,
  type HeldItem,
  type HoldRelease,
} from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';
import { heldKindOf, type HeldKind } from './hold-reasons';

/**
 * How the lead agent's turn loop opens the hold it leaves when a pass of the turn failed at the model
 * (agents' desk-turn.ts): the first pass, or the pass asking the quoter's questions.
 * Only that item is run again by itself: another item held on the same turn (a low-confidence reading,
 * a complaint, a refused reply) is Ben's, even when a model call on that turn failed too.
 */
export const LEAD_TURN_FAILED_HOLD = "the lead agent's turn failed ";

/** How the turn loop opens the hold it leaves when a ready case's price draft did not start. */
export const DRAFT_START_HOLD = 'the case is ready to quote and the draft did not start ';

/** How many times one customer turn is run again by itself before the card is left for Ben. */
export const MODEL_RETRY_LIMIT = 3;

/** The wait before each automatic run: a little longer each time the model fails the same turn. */
export const MODEL_RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000] as const;

/**
 * The rule that releases an item, recorded as the release's approver so it never reads as Ben's.
 * Each rule counts its own runs of a turn.
 */
const RULES = {
  turn: {
    id: 'model-retry',
    job: 'case.model_retry',
    words: 'Run again by itself after the model could not answer',
  },
  draft: {
    id: 'draft-retry',
    job: 'case.draft_retry',
    words: 'Draft run again by itself after the model could not write it',
  },
} as const;
type Rule = (typeof RULES)[keyof typeof RULES];

/** The rule that releases a failed turn's item once a later reply has gone; it runs nothing again. */
const LATER_REPLY = {
  id: 'later-reply',
  words: 'Released by itself: a later message in the conversation has been answered',
} as const;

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

const byRule = (release: HoldRelease, rule: Rule): boolean =>
  release.approver.kind === 'rules' && release.approver.id === rule.id;

/** Whether a release asks for the draft alone to be run again, with no turn to answer. */
export const isDraftRetry = (release: HoldRelease): boolean => byRule(release, RULES.draft);

/** Whether a release asks for the customer's turn to be run again, with nobody's answer in it. */
export const isModelRetry = (release: HoldRelease): boolean => byRule(release, RULES.turn);

/** Each rule's release with the turn it ran again: kept on the release, or read from the flag its item was raised with. */
function ruleReleases(
  file: Pick<CaseFile, 'releases' | 'flags'>,
  rule: Rule,
): { release: HoldRelease; turnId: string | null }[] {
  const turnOfItem = new Map<string, string | null>();
  for (const flag of file.flags)
    if (flag.itemId && !turnOfItem.has(flag.itemId)) turnOfItem.set(flag.itemId, flag.turnId);
  return file.releases
    .filter((release) => byRule(release, rule))
    .map((release) => ({
      release,
      turnId:
        release.turnId !== undefined
          ? release.turnId
          : ((release.itemId ? turnOfItem.get(release.itemId) : null) ?? null),
    }));
}

/**
 * How many times each customer turn on the file has been run again by a rule, by turn id: the
 * rule's releases, each counted against the turn its item was held on. Read from the file's own
 * history, so it holds whatever id the held item has now.
 */
function runsOf(file: Pick<CaseFile, 'releases' | 'flags'>, rule: Rule): Map<string, number> {
  const runs = new Map<string, number>();
  for (const { turnId } of ruleReleases(file, rule))
    if (turnId) runs.set(turnId, (runs.get(turnId) ?? 0) + 1);
  return runs;
}

export const modelRetriesOf = (file: Pick<CaseFile, 'releases' | 'flags'>) => runsOf(file, RULES.turn);
export const draftRetriesOf = (file: Pick<CaseFile, 'releases' | 'flags'>) => runsOf(file, RULES.draft);

/**
 * Whether the customer has written since a turn and a reply has answered that newer message: the
 * desk's reply to it, or a person's own words after it. A reply to the turn itself does not count, so a
 * turn whose reply went before a later pass of it failed is still run again.
 */
export function newerMessageAnswered(file: CaseFile, turnId: string): boolean {
  const at = file.turns.findIndex((turn) => turn.id === turnId);
  if (at < 0) return false;
  const { partyId } = file.turns[at]!;
  return file.turns
    .slice(at + 1)
    .some((turn) => turn.direction === 'inbound' && turn.partyId === partyId && coveredByReply(file, turn));
}

/**
 * Whether the draft owed to a turn is no longer the desk's to run again by itself: the case has a
 * quote, or the customer has written since, and that message is read on its own.
 */
export function draftSuperseded(file: Pick<CaseFile, 'job' | 'turns'>, turnId: string): boolean {
  if (file.job.quoteRef) return true;
  const at = file.turns.findIndex((turn) => turn.id === turnId);
  return file.turns.slice(at + 1).some((turn) => turn.direction === 'inbound');
}

/** How the turn loop says a turn ended with nothing said once its quote promise was taken out. */
export const QUOTE_PROMISE_REMOVED_HOLD = 'the quote promise was removed';

/** The kinds of held item that say only that a reply to a turn did not go. */
const UNSENT_REPLY_KINDS: ReadonlySet<HeldKind> = new Set([
  'composer_failed',
  'guards_refused',
  'reply_not_rendered',
  'send_refused',
]);

function replyFailed(item: HeldItem): boolean {
  // An item carrying a named matter (a complaint, a refund) is held for the matter, not the failure.
  if (item.exception) return false;
  const kind = heldKindOf(item);
  if (kind === 'lead_turn_failed')
    return [LEAD_TURN_FAILED_HOLD, QUOTE_PROMISE_REMOVED_HOLD].some((opening) =>
      item.reason.startsWith(opening),
    );
  return !!kind && UNSENT_REPLY_KINDS.has(kind);
}

/** A model failure the rule still has a run for: that run releases it, and reads what it asked first. */
const retryOwed = (file: CaseFile, item: HeldItem): boolean =>
  !!item.modelFailure &&
  modelFailureIsTransient(item.modelFailure.status) &&
  item.reason.startsWith(LEAD_TURN_FAILED_HOLD) &&
  !!item.turnId &&
  (runsOf(file, RULES.turn).get(item.turnId) ?? 0) < MODEL_RETRY_LIMIT;

/**
 * Release each failed turn's item once a later message in the conversation has been answered: that
 * reply was written with the failed message in the thread, so there is nothing left for anyone to do.
 * Run on every save, before the file is written, so the item's card is cleared with it.
 */
export function releaseOvertakenFailures(file: CaseFile, at: Date): void {
  for (const item of overtakenFailures(file)) recordRuleRelease(file, item, LATER_REPLY, at);
}

/** The failed turns' items a later answered message has passed. */
export const overtakenFailures = (file: CaseFile): HeldItem[] =>
  file.held.filter(
    (item) =>
      !!item.turnId && replyFailed(item) && !retryOwed(file, item) && newerMessageAnswered(file, item.turnId),
  );

interface RetryInput {
  caseFileId: string;
  itemId: string;
  turnId: string;
  /** How many times the rule has already run this turn again. */
  retries: number;
  at: Date;
}

/**
 * Queue a rule's next run of a held item; at the limit nothing is queued. Once per turn and run: the
 * key is the turn's and the run's number, so no new held item can queue one more.
 */
async function scheduleRetry(scope: BusinessScope, rule: Rule, input: RetryInput): Promise<boolean> {
  if (input.retries < 0 || input.retries >= MODEL_RETRY_LIMIT) return false;
  const delay = MODEL_RETRY_DELAYS_MS[input.retries] ?? MODEL_RETRY_DELAYS_MS.at(-1)!;
  await enqueueJob(
    scope,
    {
      type: rule.job,
      payload: { caseFileId: input.caseFileId, itemId: input.itemId },
      dedupeKey: `${rule.job}:${input.turnId}:${input.retries + 1}`,
      runAt: new Date(input.at.getTime() + delay),
    },
    input.at,
  );
  return true;
}

/** Queue the automatic run of a turn the model failed. */
export const scheduleModelRetry = (scope: BusinessScope, input: RetryInput) =>
  scheduleRetry(scope, RULES.turn, input);

/** Queue the automatic run of a draft the model did not write. */
export const scheduleDraftRetry = (scope: BusinessScope, input: RetryInput) =>
  scheduleRetry(scope, RULES.draft, input);

/**
 * Drop a rule's releases of one turn beyond the newest `MODEL_RETRY_LIMIT`. A turn is released by
 * a rule at most that many times, so there is something to drop only on a file that looped before
 * the limit was counted a turn: hundreds of entries, read again on every save. What stays still says
 * the turn's runs are spent. No person's release is ever dropped.
 */
function capRuleReleases(file: CaseFile, rule: Rule, turnId: string): void {
  const ofTurn = ruleReleases(file, rule)
    .filter((r) => r.turnId === turnId)
    .map((r) => r.release);
  if (ofTurn.length <= MODEL_RETRY_LIMIT) return;
  const dropped = new Set(ofTurn.slice(0, ofTurn.length - MODEL_RETRY_LIMIT));
  file.releases = file.releases.filter((release) => !dropped.has(release));
}

export function recordRuleRelease(
  file: CaseFile,
  item: HeldItem,
  rule: { id: string; words: string },
  at: Date,
  asksNothing = false,
): void {
  const human = item.approver.kind === 'human' ? item.approver : item.approver.then;
  const approver: ApproverSlot = { kind: 'rules', id: rule.id, then: human };
  const release: HoldRelease = {
    itemId: item.id,
    turnId: item.turnId,
    ...(asksNothing ? { asksNothing: true } : {}),
    approver,
    words: rule.words,
    at: at.toISOString(),
    reason: item.reason,
    asked: item.asked,
    turnsBefore: file.turns.length,
    asksBefore: Object.fromEntries(file.ledger.map((l) => [l.subject, l.askCount])),
  };
  file.releases.push(release);
  file.held = file.held.filter((i) => i.id !== item.id);
}

/**
 * Release a held item by rule so it can be run again. Refuses (returns false) when the item is no
 * longer held: a person answered it. Whether the customer's newer message has overtaken the turn is the
 * desk's to read as it runs (`newerMessageAnswered`), since the customer may write while the run waits.
 *
 * Refuses too when the turn's runs are already spent, which only a job queued before the limit was
 * counted a turn can find, and when a draft is superseded: the item stays held, any surplus releases
 * are dropped, and the file is saved once, which leaves Ben the card (`raiseConversationHolds`). No
 * model is called.
 */
async function releaseByRule(
  scope: BusinessScope,
  rule: Rule,
  input: { caseFileId: string; itemId: string; at: Date },
): Promise<boolean> {
  const stored = await loadCaseFile(scope, input.caseFileId);
  if (!stored) return false;
  const { file } = stored;
  const item = file.held.find((i) => i.id === input.itemId);
  // Released by this rule already: the queue is running the job again after the run itself failed.
  if (!item) return file.releases.some((r) => r.itemId === input.itemId && byRule(r, rule));
  const spent = !!item.turnId && (runsOf(file, rule).get(item.turnId) ?? 0) >= MODEL_RETRY_LIMIT;
  const overtaken = rule === RULES.draft && !!item.turnId && draftSuperseded(file, item.turnId);
  if (spent || overtaken) {
    if (spent) capRuleReleases(file, rule, item.turnId!);
    await saveCaseFile(scope, stored, { by: systemActor(rule.id), now: input.at });
    return false;
  }
  recordRuleRelease(file, item, rule, input.at, rule === RULES.turn && !!item.modelFailure?.asksNothing);
  await saveCaseFile(scope, stored, { by: systemActor(rule.id), now: input.at });
  return true;
}

export const releaseForModelRetry = (
  scope: BusinessScope,
  input: { caseFileId: string; itemId: string; at: Date },
) => releaseByRule(scope, RULES.turn, input);

export const releaseForDraftRetry = (
  scope: BusinessScope,
  input: { caseFileId: string; itemId: string; at: Date },
) => releaseByRule(scope, RULES.draft, input);

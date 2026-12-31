/**
 * A chat a staff message took goes back to the AI (HAO-952 part 4; the captain's rule "Staff keep the
 * chat; the AI returns if a customer waits 10 minutes").
 *
 * A staff message in the desk's reply box takes the thread (`human.took_thread`, `via: staff_message`).
 * While they hold it the lead agent only drafts: its reply waits on Ben's desk as a proposed send
 * marked with the hold (`staff-suggestion.ts`) and nothing goes to the customer. The chat returns in
 * one of two ways, and both end in `returnToDesk`, which puts the waiting customer messages back on
 * the desk's own inbound queue so they are read again by the normal intake, with its safety checks
 * and its routing to a handyman:
 *
 *   - the customer's wait runs out: `case.staff_return` is queued when their message reaches a held
 *     chat, due `desk.staff_handback_minutes` working minutes after the oldest unanswered message
 *     (SOCIABLE_HOURS, the desk's clock for its own follow-ups). Set to 0, the chat stays with staff
 *     until they release it. A thread someone took with Take over is never handed back by the clock.
 *   - a person presses Release: `queueStaffReturnNow` queues the same job at once.
 *
 * A job is bound to the hold it was queued under (`holdId`, the take event) and to the customer
 * message it waits on; both are checked under the thread's lock, so an old or retried job cannot
 * release a newer takeover or answer another message.
 */
import { DESK_INBOUND_TOPIC, systemActor } from '@handy-os/contracts';
import { LIVE_JOB_STAGES } from '@handy-os/comms';
import {
  appendEvent,
  enqueueJob,
  jobContactPartyId,
  schema,
  writeSetting,
  type BusinessScope,
} from '@handy-os/db';
import { and, asc, desc, eq, gt, gte, inArray, isNull, like } from 'drizzle-orm';
import { isMediaReceipt, type CaseFile, type Turn } from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';
import { closeHoldSuggestions, closeStaffSuggestions } from './staff-suggestion';
import {
  handBackThread,
  lastReleaseWasRollback,
  latestTake,
  lockedHold,
  threadHold,
  undoStaffTake,
} from './thread-hold';

export const STAFF_HANDBACK_SETTING = 'desk.staff_handback_minutes';
/** The captain's rule: a customer waits ten working minutes on a chat staff hold. */
export const DEFAULT_STAFF_HANDBACK_MINUTES = 10;
export const MAX_STAFF_HANDBACK_MINUTES = 240;

const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_STAFF_HANDBACK_MINUTES;

export async function readStaffHandbackMinutes(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, STAFF_HANDBACK_SETTING)),
    );
  return valid(row?.value) ? row.value : DEFAULT_STAFF_HANDBACK_MINUTES;
}

export class StaffHandbackError extends Error {
  constructor(value: unknown) {
    super(
      `the wait before the AI returns is a whole number of minutes from 0 (the chat stays with staff until they release it) to ${MAX_STAFF_HANDBACK_MINUTES}, not ${JSON.stringify(value)}`,
    );
    this.name = 'StaffHandbackError';
  }
}

/** Set how many working minutes a customer waits before the AI returns to a chat staff hold. */
export async function setStaffHandbackMinutes(
  scope: BusinessScope,
  input: { minutes: number; by: Parameters<typeof writeSetting>[1]['by']; reason?: string | null },
): Promise<{ changed: boolean }> {
  if (!valid(input.minutes)) throw new StaffHandbackError(input.minutes);
  const { changed } = await writeSetting(scope, {
    key: STAFF_HANDBACK_SETTING,
    value: input.minutes,
    by: input.by,
    reason: input.reason,
  });
  return { changed };
}

/**
 * When a customer who wrote at `turnAt` has waited `minutes` working minutes. The caller owns the
 * clock (the worker counts inside the desk's sociable hours with @handy-os/scheduling, which this
 * package cannot import without a cycle).
 */
export type StaffReturnDue = (turnAt: Date, minutes: number) => Date;

const jobKey = (turnId: string, holdId: string, due: Date) =>
  `case.staff_return:${holdId}:${turnId}:${due.toISOString()}`;

/** The conversation's outbound turns whose send failed for good. */
async function failedSendIds(scope: BusinessScope, conversationId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'outbound'),
        eq(schema.turns.status, 'failed'),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * Queue the return for a customer message that reached a chat a staff message holds. Nothing when no
 * staff message holds it, or the setting is 0 (staff keep the chat until they release it).
 */
export async function scheduleStaffReturn(
  scope: BusinessScope,
  input: {
    /** The case the message is on, when the router has placed it on one. */
    caseFileId?: string;
    conversationId: string;
    turnId: string;
    turnAt: Date;
    at: Date;
    dueAt: StaffReturnDue;
  },
): Promise<Date | null> {
  // Only under the hold a staff message made: after a Release an old take decides nothing.
  const take = await latestTake(scope, input.conversationId);
  if (!take?.staff || !(await threadHold(scope, input.conversationId)).held) return null;
  const minutes = await readStaffHandbackMinutes(scope);
  if (minutes === 0) return null;
  const due = input.dueAt(input.turnAt, minutes);
  await enqueueJob(
    scope,
    {
      type: 'case.staff_return',
      payload: {
        ...(input.caseFileId ? { caseFileId: input.caseFileId } : {}),
        conversationId: input.conversationId,
        turnId: input.turnId,
        holdId: take.id,
      },
      dedupeKey: jobKey(input.turnId, take.id, due),
      runAt: due,
    },
    input.at,
  );
  return due;
}

/** What a restart of the quote follow-ups needs: the job and the last send confirmed to the customer about it. */
export interface FollowUpAnchor {
  jobId: string;
  anchorTurnId: string;
}

/** The intake reasons for which the AI deliberately does not answer a customer message. */
const NOT_ANSWERED_REASONS: ReadonlySet<string> = new Set([
  'spam_tagged',
  'router_unattached',
  'acknowledgement',
  'not_a_customer',
  'no_party',
  'not_an_inbound_turn',
  'call',
  'prefiltered',
  'masked_relay',
  'week_confirmed',
]);

/**
 * Whether the desk owes this customer message an answer: not when its intake settled as one the AI
 * leaves alone (spam, unattached, a bare acknowledgement). A return must not release staff for it.
 */
async function owedAnAnswer(scope: BusinessScope, turnId: string): Promise<boolean> {
  const [settled] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, turnId),
        eq(schema.events.type, 'turn.intake_settled'),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  const payload = settled?.payload as { outcome?: string; reason?: string } | undefined;
  return !(payload?.outcome === 'skipped' && payload.reason && NOT_ANSWERED_REASONS.has(payload.reason));
}

/** A customer message of the chat: what a return owes an answer, read from the turn record. */
interface Receipt {
  id: string;
  at: Date;
  jobId: string | null;
  /** A reply that may cover it is still going or of unknown outcome. */
  pending?: boolean;
}

/** Which of these messages the desk's own inbound queue holds: a landlord's join message, for one, has no entry there. */
async function deskReceiptIds(scope: BusinessScope, turnIds: string[]): Promise<Set<string>> {
  if (!turnIds.length) return new Set();
  const rows = await scope.tx
    .select({ id: schema.events.subjectId })
    .from(schema.events)
    .innerJoin(
      schema.eventOutbox,
      and(
        eq(schema.eventOutbox.businessId, schema.events.businessId),
        eq(schema.eventOutbox.eventId, schema.events.id),
        eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.recorded'),
        inArray(schema.events.subjectId, turnIds),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The chat's open cases, with each turn they hold by id. */
async function openCases(scope: BusinessScope, conversationId: string) {
  const rows = await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(
      and(
        eq(schema.caseFiles.businessId, scope.businessId),
        eq(schema.caseFiles.conversationId, conversationId),
        eq(schema.caseFiles.isOpen, true),
      ),
    )
    .orderBy(desc(schema.caseFiles.openedAt));
  const cases: NonNullable<Awaited<ReturnType<typeof loadCaseFile>>>[] = [];
  for (const { id } of rows) {
    const stored = await loadCaseFile(scope, id);
    if (stored) cases.push(stored);
  }
  return cases;
}

/**
 * The customer messages written since `since` that the desk still owes an answer, oldest first. One
 * rule serves the clock, a Release and the recovery of a failed send: a message is owed when it was
 * written under the hold, intake did not settle it as one the AI leaves alone, the case that holds it
 * (if any) does not route or skip it, and no person's reply covers it on the send record (`replyAfter`).
 * `pending` is set while a reply that may cover one is still going: the wait stays, the send is never repeated.
 */
async function waitingReceipts(
  scope: BusinessScope,
  conversationId: string,
  since: Date,
  cases: Awaited<ReturnType<typeof openCases>>,
): Promise<{ owed: Receipt[] }> {
  const written = await scope.tx
    .select({ id: schema.turns.id, at: schema.turns.occurredAt, jobId: schema.turns.jobId })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'inbound'),
        gte(schema.turns.occurredAt, since),
      ),
    )
    .orderBy(asc(schema.turns.occurredAt));
  const onDesk = await deskReceiptIds(
    scope,
    written.map((turn) => turn.id),
  );
  const onCase = new Map<string, Turn>();
  for (const stored of cases) for (const turn of stored.file.turns) onCase.set(turn.id, turn);
  const owed: Receipt[] = [];
  for (const turn of written) {
    if (!onDesk.has(turn.id)) continue;
    const copy = onCase.get(turn.id);
    if (copy && (copy.handledBy?.startsWith('routed:') || isMediaReceipt(copy))) continue;
    if (!(await owedAnAnswer(scope, turn.id))) continue;
    const reply = await replyAfter(scope, conversationId, turn.at, { jobId: turn.jobId });
    if (reply === 'answered') continue;
    owed.push(reply === 'pending' ? { ...turn, pending: true } : turn);
  }
  return { owed };
}

/** The case that holds a customer message, if the router has landed it on one. */
const caseOf = (cases: Awaited<ReturnType<typeof openCases>>, turnId: string) =>
  cases.find((stored) => stored.file.turns.some((turn) => turn.id === turnId));

/**
 * A person handed the chat back: queue the return now for the customers left waiting, one job for the
 * whole chat. With nobody waiting, nothing is queued, and the anchors say where the quote follow-ups
 * restart from.
 */
export async function queueStaffReturnNow(
  scope: BusinessScope,
  input: { conversationId: string; at: Date },
): Promise<{ queued: number; followUps: FollowUpAnchor[] }> {
  const take = await latestTake(scope, input.conversationId);
  const cases = await openCases(scope, input.conversationId);
  const { owed } = take
    ? await waitingReceipts(scope, input.conversationId, take.at, cases)
    : { owed: [] as Receipt[] };
  const first = owed[0];
  // The hold has ended: its drafts are obsolete on every case, whether or not anything is replayed.
  if (take)
    for (const stored of cases)
      if (closeHoldSuggestions(stored.file, input.at, take.id))
        await saveCaseFile(scope, stored, { by: systemActor('staff_return'), now: input.at });
  // A reminder restarts only for the job of an open case that holds no waiting message, from the last send
  // to the customer about that job that the provider took; a staff reply that names no job, or one
  // still pending or failed, is no anchor. No other job on the chat is read, so a Release never reaches
  // the reminders of a job it has no case for. A landlord's tenant repair is never timed: its reminders are the
  // plan's own and a restart would queue the auto-booking.
  const followUps: FollowUpAnchor[] = [];
  for (const stored of cases) {
    if (first && owed.some((r) => stored.file.turns.some((t) => t.id === r.id))) continue;
    const jobId = stored.jobId ?? stored.file.contactJobId;
    if (!jobId || followUps.some((anchor) => anchor.jobId === jobId)) continue;
    const [job] = await scope.tx
      .select({ tenantPartyId: schema.jobs.tenantPartyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
      .limit(1);
    if (!job || job.tenantPartyId) continue;
    const [last] = await scope.tx
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, input.conversationId),
          eq(schema.turns.direction, 'outbound'),
          eq(schema.turns.jobId, jobId),
          inArray(schema.turns.status, ['sent', 'delivered']),
        ),
      )
      .orderBy(desc(schema.turns.occurredAt))
      .limit(1);
    if (last) followUps.push({ jobId, anchorTurnId: last.id });
  }
  if (take && first) {
    await enqueueJob(
      scope,
      {
        type: 'case.staff_return',
        payload: {
          ...(caseOf(cases, first.id) ? { caseFileId: caseOf(cases, first.id)!.file.id } : {}),
          conversationId: input.conversationId,
          turnId: first.id,
          holdId: take.id,
          released: true,
          releasedAt: input.at.toISOString(),
          turnIds: owed.map((r) => r.id),
        },
        dedupeKey: `case.staff_return:${take.id}:${first.id}:handed_back:${input.at.toISOString()}`,
        runAt: input.at,
      },
      input.at,
    );
  }
  return { queued: first ? 1 : 0, followUps };
}

/**
 * A staff message's send failed for good: its take goes back (`undoStaffTake`), and the customer it
 * left waiting is waited for again. A chat that returned to a displaced holder keeps that holder's
 * own hold and timer, which this checks at once; a chat the AI has again reads the message as new.
 */
export async function staffSendFailed(
  scope: BusinessScope,
  input: { conversationId: string; turnId: string; at: Date },
): Promise<void> {
  const { changed } = await undoStaffTake(scope, input);
  const take = await latestTake(scope, input.conversationId);
  if (!take?.staff) return;
  if (!(await threadHold(scope, input.conversationId)).held) {
    if (changed) await queueStaffReturnNow(scope, { conversationId: input.conversationId, at: input.at });
    return;
  }
  const cases = await openCases(scope, input.conversationId);
  const [first] = (await waitingReceipts(scope, input.conversationId, take.at, cases)).owed;
  // Checked now: the job works out whether the wait has run out, or queues itself for when it will.
  if (first)
    await enqueueJob(
      scope,
      {
        type: 'case.staff_return',
        payload: {
          ...(caseOf(cases, first.id) ? { caseFileId: caseOf(cases, first.id)!.file.id } : {}),
          conversationId: input.conversationId,
          turnId: first.id,
          holdId: take.id,
        },
        dedupeKey: `case.staff_return:${take.id}:${first.id}:send_failed:${input.turnId}`,
        runAt: input.at,
      },
      input.at,
    );
}

/**
 * When the chat went back to the AI, if `replyTurnId` (a reply sent on `file`) is the first the AI wrote
 * for a message that return put back on the desk: the return reply, from which the quote follow-ups
 * restart, dated from the handback and not from the reply. `sources` are the messages the reply was
 * drafted for when its own record does not name them (an approved draft); otherwise the messages it
 * answers. Null for any other reply: a later ordinary reply, a failed Send's rollback pickup, or a
 * reply whose source nobody returned. No model's reading of the reply takes part.
 */
export async function returnedBefore(
  scope: BusinessScope,
  file: CaseFile,
  replyTurnId: string,
  sources?: string[],
): Promise<Date | null> {
  const reply = file.turns.find((t) => t.id === replyTurnId && t.direction === 'outbound');
  const source = sources?.length ? sources : reply?.answers;
  if (!reply || !source?.length) return null;
  const marks = await scope.tx
    .select({ at: schema.events.occurredAt, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.returned_to_desk'),
        inArray(schema.events.subjectId, source),
      ),
    )
    .orderBy(desc(schema.events.seq));
  const returned = marks.find((mark) => !(mark.payload as { rollback?: true }).rollback);
  if (!returned || returned.at.getTime() > Date.parse(reply.at)) return null;
  // Only the first reply after the return answers it: a later one that names the same message is ordinary.
  const earlier = file.turns.some(
    (t) =>
      t.id !== reply.id &&
      t.direction === 'outbound' &&
      !t.approver?.startsWith('party:') &&
      Date.parse(t.at) >= returned.at.getTime() &&
      Date.parse(t.at) < Date.parse(reply.at) &&
      t.answers?.some((id) => source.includes(id)),
  );
  return earlier ? null : returned.at;
}

/** The working minutes the AI's return waits, when a staff message holds the thread; null otherwise. */
export async function staffReturnMinutes(
  scope: BusinessScope,
  conversationId: string,
): Promise<number | null> {
  const [row] = await scope.tx
    .select({ held: schema.conversations.humanHoldsThread })
    .from(schema.conversations)
    .where(
      and(eq(schema.conversations.businessId, scope.businessId), eq(schema.conversations.id, conversationId)),
    );
  if (!row?.held || !(await latestTake(scope, conversationId))?.staff) return null;
  return readStaffHandbackMinutes(scope);
}

export type StaffReturnOutcome =
  { outcome: 'run'; followUp: null } | { outcome: 'nothing_waits' | 'stale' | 'not_due' | 'kept' };

/**
 * Hand the chat back to the AI for the customers who wait, when it is time, and put their messages
 * back on the desk's inbound queue for the normal intake. Everything is decided under the thread's
 * lock, from the turn and send records, against the hold and message the job was queued for.
 *
 *   `stale`          the job's hold is no longer the latest take, or its message is gone.
 *   `nothing_waits`  every customer message has a covering reply: staff answered.
 *   `kept`           Take over, or a setting of 0: only a person's release hands it back.
 *   `not_due`        the wait has not run out (the setting changed since the job was queued), or a
 *                    reply that may cover it is still going; the job is queued again for later.
 */
export async function returnToDesk(
  scope: BusinessScope,
  input: {
    caseFileId?: string;
    /** The chat, when the message was queued before any case held it. */
    conversationId?: string;
    turnId: string;
    holdId: string;
    /** A person's Release queued it (not the clock). */
    released?: true;
    /** When that Release happened; the return is dated from it. */
    releasedAt?: string;
    /** The messages the Release owed an answer; a later look is confined to these. */
    turnIds?: string[];
    at: Date;
    dueAt: StaffReturnDue;
  },
): Promise<StaffReturnOutcome> {
  const probe = input.caseFileId ? await loadCaseFile(scope, input.caseFileId) : null;
  const conversationId = probe?.conversationId ?? input.conversationId;
  if (!conversationId) return { outcome: 'stale' };
  const hold = await lockedHold(scope, conversationId);
  const take = await latestTake(scope, conversationId);
  if (!take || take.id !== input.holdId) return { outcome: 'stale' };
  // The clock hands back only a chat staff still hold; a release only a chat they let go. An old timer
  // after a Release decides nothing, and a Release with the chat held again is another take's.
  if (input.released ? hold.held : !hold.held) return { outcome: 'stale' };
  const cases = await openCases(scope, conversationId);
  let { owed } = await waitingReceipts(scope, conversationId, take.at, cases);
  if (input.turnIds) {
    // A later look at one handback: only its own messages, and not one a pickup already resumed.
    const spent = await returnedUnder(scope, input.turnIds, input.holdId);
    owed = owed.filter((r) => input.turnIds!.includes(r.id) && !spent.has(r.id));
  }
  const handbackAt = input.releasedAt ? new Date(input.releasedAt) : input.at;
  // A manual Release answers whoever waits, whichever message queued it; a timer answers its own message.
  const target = input.released ? owed[0] : owed.find((turn) => turn.id === input.turnId);
  if (!target) {
    // Answered, skipped or gone: whatever drafts waited on it are obsolete.
    const answered = caseOf(cases, input.turnId);
    if (answered && closeStaffSuggestions(answered.file, input.at, input.turnId))
      await saveCaseFile(scope, answered, { by: systemActor('staff_return'), now: input.at });
    return { outcome: owed.length ? 'stale' : 'nothing_waits' };
  }
  const handbackIds = input.turnIds ?? owed.map((r) => r.id);
  const again = (turnId: string, runAt: Date, key: string, released = input.released) =>
    enqueueJob(
      scope,
      {
        type: 'case.staff_return',
        payload: {
          ...(caseOf(cases, turnId) ? { caseFileId: caseOf(cases, turnId)!.file.id } : {}),
          conversationId,
          turnId,
          holdId: input.holdId,
          ...(released
            ? { released: true as const, releasedAt: handbackAt.toISOString(), turnIds: handbackIds }
            : {}),
        },
        dedupeKey: key,
        runAt,
      },
      input.at,
    );
  // A staff message still going may yet fail: a message it may cover waits and is looked at again soon,
  // while the others go on. The send is never repeated.
  const ready = owed.filter((turn) => !turn.pending);
  const waits = owed.find((turn) => turn.pending);
  const readyIds = new Set(ready.map((turn) => turn.id));
  // Drafts written under the hold that has ended are obsolete on every case, replayed or not.
  const closeEnded = async () => {
    for (const stored of cases) {
      if (closeHoldSuggestions(stored.file, input.at, input.holdId))
        await saveCaseFile(scope, stored, { by: systemActor('staff_return'), now: input.at });
    }
  };
  if (!ready.length) {
    if (!hold.held) await closeEnded();
    await again(
      waits!.id,
      new Date(input.at.getTime() + 2 * 60_000),
      `${jobKey(waits!.id, input.holdId, input.at)}:pending`,
    );
    return { outcome: 'not_due' };
  }
  if (hold.held) {
    const minutes = await readStaffHandbackMinutes(scope);
    if (!take.staff || minutes === 0) return { outcome: 'kept' };
    const due = input.dueAt(ready[0]!.at, minutes);
    if (input.at.getTime() < due.getTime()) {
      await again(ready[0]!.id, due, jobKey(ready[0]!.id, input.holdId, due));
      return { outcome: 'not_due' };
    }
    await handBackThread(scope, {
      conversationId,
      by: systemActor('staff_return'),
      at: input.at,
      idempotencyKey: `staff_return:${input.holdId}`,
    });
  }
  // The chat is now the AI's: a message still waiting on a reply goes on being looked at, under a job that
  // needs no hold.
  if (waits)
    await again(
      waits.id,
      new Date(input.at.getTime() + 2 * 60_000),
      `${jobKey(waits.id, input.holdId, input.at)}:pending`,
      true,
    );
  // A reply that never reached her is no part of the thread the desk reads her message in again (its
  // run id stays in `sentRunIds`, so the send is not repeated).
  const failed = await failedSendIds(scope, conversationId);
  const placed = new Set(cases.flatMap((stored) => stored.file.turns.map((turn) => turn.id)));
  const ids = readyIds;
  // Only the cases that hold a resumed message: what staff said about another case stays there.
  const resumed = cases.filter((c) => c.file.turns.some((turn) => ids.has(turn.id)));
  // A staff message that names no job is no evidence for any case: one already copied onto it is dropped.
  const jobless = await joblessStaffSends(scope, conversationId);
  for (const stored of resumed) {
    const file = stored.file;
    file.turns = file.turns.filter((turn) => !jobless.has(turn.id));
    await landStaffHistory(scope, file, conversationId, placed, take.at);
    file.turns = file.turns.filter((turn) => !failed.has(turn.id));
    file.sends = file.sends.filter((send) => !send.turnId || !failed.has(send.turnId));
    closeStaffSuggestions(file, input.at);
    for (const turn of file.turns) if (ids.has(turn.id)) delete turn.handledBy;
    await saveCaseFile(scope, stored, { by: systemActor('staff_return'), now: input.at });
  }
  await closeEnded();
  await requeueInbound(scope, conversationId, [...ids], input.holdId, input.at, handbackAt);
  return { outcome: 'run', followUp: null };
}

/**
 * The chat just came back: put what staff sent to this customer on the case the desk reads, wherever
 * it opened (a message the router could not place at the return has its case only now). It reads the
 * hold the pickup of `returned` ended, not the chat's latest take, and a message naming no job is
 * admitted only when every message that pickup returned is on this case.
 */
export async function landStaffHistoryOnReturn(
  scope: BusinessScope,
  file: CaseFile,
  partyId: string,
  returned: string[],
): Promise<void> {
  const marks = await scope.tx
    .select({ id: schema.events.subjectId, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.returned_to_desk'),
        inArray(schema.events.subjectId, returned),
      ),
    )
    .orderBy(desc(schema.events.seq));
  const holdId = (marks[0]?.payload as { holdId?: string } | undefined)?.holdId;
  if (!holdId) return;
  const [conversation] = await scope.tx
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(
      and(eq(schema.conversations.businessId, scope.businessId), eq(schema.conversations.partyId, partyId)),
    )
    .orderBy(desc(schema.conversations.createdAt), desc(schema.conversations.id))
    .limit(1);
  if (!conversation) return;
  const [taken] = await scope.tx
    .select({ at: schema.events.occurredAt })
    .from(schema.events)
    .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.id, holdId)));
  if (!taken) return;
  // What another case of the chat already holds is not copied again.
  const others = (await openCases(scope, conversation.id)).filter((stored) => stored.file.id !== file.id);
  const placed = new Set([
    ...file.turns.map((turn) => turn.id),
    ...others.flatMap((stored) => stored.file.turns.map((turn) => turn.id)),
  ]);
  await landStaffHistory(scope, file, conversation.id, placed, taken.at);
}

/**
 * What staff wrote before this case existed is on the send record, not on the case: a message sent to
 * a customer with no open case lands nowhere. On the return it is put on the case in its place in time,
 * so the AI reads it as theirs and can save the promise in it. Only what the holder sent and the
 * provider took: a failed message never reached the customer.
 */
async function landStaffHistory(
  scope: BusinessScope,
  file: CaseFile,
  conversationId: string,
  placed: ReadonlySet<string>,
  /** When the hold the return ends began: only what staff sent under it is theirs to hand back. */
  since: Date,
): Promise<void> {
  const party = file.parties[0];
  if (!party) return;
  const sent = await scope.tx
    .select({
      id: schema.turns.id,
      at: schema.turns.occurredAt,
      channel: schema.turns.channel,
      body: schema.turns.body,
      runId: schema.turns.runId,
      redactedAt: schema.turns.redactedAt,
      approver: schema.turns.approver,
      jobId: schema.turns.jobId,
    })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'outbound'),
        like(schema.turns.approver, 'party:%'),
        inArray(schema.turns.status, ['sent', 'delivered']),
        gte(schema.turns.occurredAt, since),
      ),
    )
    .orderBy(schema.turns.occurredAt);
  for (const row of sent) {
    // A message about another job is that job's, not this case's.
    // A message naming no job is never staff evidence for a case.
    if (row.redactedAt || placed.has(row.id) || !row.jobId || row.jobId !== file.contactJobId) continue;
    const at = row.at.toISOString();
    const index = file.turns.findIndex((turn) => Date.parse(turn.at) > row.at.getTime());
    const turn: Turn = {
      id: row.id,
      at,
      channel: row.channel,
      direction: 'outbound',
      partyId: party.personId,
      kind: 'text',
      body: row.body,
      media: [],
      runId: row.runId ?? row.id,
      approver: row.approver as Turn['approver'],
    };
    file.turns.splice(index < 0 ? file.turns.length : index, 0, turn);
  }
}

/** The turns staff sent on the chat that name no job: their words are about no case in particular. */
async function joblessStaffSends(scope: BusinessScope, conversationId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'outbound'),
        like(schema.turns.approver, 'party:%'),
        isNull(schema.turns.jobId),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * A staff message that names no job is no evidence for any case, wherever its copy sits: the case the
 * desk reads drops every such copy, whether it landed there before this rule or by any other path.
 */
export async function dropJoblessStaffCopies(scope: BusinessScope, file: CaseFile): Promise<void> {
  const ids = file.turns.filter((turn) => turn.direction === 'outbound').map((turn) => turn.id);
  if (!ids.length) return;
  const rows = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        inArray(schema.turns.id, ids),
        like(schema.turns.approver, 'party:%'),
        isNull(schema.turns.jobId),
      ),
    );
  if (!rows.length) return;
  const jobless = new Set(rows.map((row) => row.id));
  file.turns = file.turns.filter((turn) => !jobless.has(turn.id));
}

/** The job a recorded turn is about, if any. */
export async function turnJob(scope: BusinessScope, turnId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ jobId: schema.turns.jobId })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
  return row?.jobId ?? null;
}

/**
 * What the send record says of a person's reply to the chat after `since`: `answered` once one that
 * covers the waiting message is confirmed, `pending` while one is still going or its outcome is not
 * known (the gate never repeats it, so the wait stays until it settles), else `none`. A failed send is
 * none: it never reached the customer, and the failure rearms the wait (`staffSendFailed`). Only a
 * person's message counts, and one about another job, or about a job when the waiting message names none, covers nothing waiting on it. `except` is
 * a send that is itself being made, such as the suggestion an approval is sending.
 */
export async function replyAfter(
  scope: BusinessScope,
  conversationId: string,
  since: Date,
  waiting: { jobId?: string | null; except?: string } = {},
): Promise<'answered' | 'pending' | 'none'> {
  const rows = await scope.tx
    .select({ id: schema.turns.id, status: schema.turns.status, jobId: schema.turns.jobId })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'outbound'),
        like(schema.turns.approver, 'party:%'),
        gt(schema.turns.occurredAt, since),
      ),
    );
  // Two named jobs must be the same. A send that names a job never covers a message that names none: the
  // record cannot tell new work from the known job, so that message keeps its wait. A send naming no job
  // covers a message naming none, or the one open job's (a quoted enquiry with no lead counts as open work).
  const [conversation] = await scope.tx
    .select({ partyId: schema.conversations.partyId })
    .from(schema.conversations)
    .where(
      and(eq(schema.conversations.businessId, scope.businessId), eq(schema.conversations.id, conversationId)),
    );
  const open = conversation
    ? await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.businessId, scope.businessId),
            eq(jobContactPartyId, conversation.partyId),
            inArray(schema.jobs.stage, [...LIVE_JOB_STAGES]),
          ),
        )
    : [];
  const only = open.length <= 1 ? (open[0]?.id ?? null) : undefined;
  const covers = (sent: string | null, waits: string | null) => {
    if (sent && waits) return sent === waits;
    if (sent || only === undefined) return false;
    return !waits || only === null || only === waits;
  };
  const covering = rows.filter(
    (row) => row.id !== waiting.except && covers(row.jobId, waiting.jobId ?? null),
  );
  if (covering.some((r) => r.status === 'sent' || r.status === 'delivered')) return 'answered';
  return covering.some((r) => r.status === 'pending' || r.status === 'unknown') ? 'pending' : 'none';
}

/** Which of these messages a pickup under this hold has already put back on the desk. */
async function returnedUnder(scope: BusinessScope, turnIds: string[], holdId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ id: schema.events.subjectId, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.returned_to_desk'),
        inArray(schema.events.subjectId, turnIds),
      ),
    );
  return new Set(
    rows.filter((row) => (row.payload as { holdId?: string }).holdId === holdId).map((row) => row.id),
  );
}

/** Put customer messages the desk already read back on its inbound queue, due now, to be read again as new. */
async function requeueInbound(
  scope: BusinessScope,
  conversationId: string,
  turnIds: string[],
  holdId: string,
  at: Date,
  /** When the handback happened: the marker is dated from it, not from the job that ran later. */
  markedAt: Date = at,
): Promise<void> {
  const onDesk = [...(await deskReceiptIds(scope, turnIds))];
  if (!onDesk.length) return;
  // The marker is written after a rollback too, so a later look never picks the message up twice; it is
  // flagged there because staff said nothing to save and no reminder restarts from it.
  const rollback = await lastReleaseWasRollback(scope, conversationId);
  for (const turnId of onDesk)
    await appendEvent(scope, {
      type: 'turn.returned_to_desk',
      actor: systemActor('staff_return'),
      subjectId: turnId,
      payload: { holdId, ...(rollback ? { rollback: true as const } : {}) },
      idempotencyKey: `turn.returned_to_desk:${holdId}:${turnId}`,
      occurredAt: markedAt,
    });
  const recorded = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.recorded'),
        inArray(schema.events.subjectId, onDesk),
      ),
    );
  await scope.tx
    .update(schema.eventOutbox)
    .set({
      status: 'pending',
      attempts: 0,
      availableAt: at,
      claimToken: null,
      claimStartedAt: null,
      deliveredAt: null,
      lastError: null,
    })
    .where(
      and(
        eq(schema.eventOutbox.businessId, scope.businessId),
        eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
        inArray(
          schema.eventOutbox.eventId,
          recorded.map((row) => row.id),
        ),
      ),
    );
}

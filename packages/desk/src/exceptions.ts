/**
 * THE ONE EXCEPTIONS QUEUE. Every lane that needs a person raises into here, and Ben's screen reads
 * what this leaves open. Resolving and reassigning close or move a row; they do not decide the
 * underlying quote or place a handyman. Those stay with the lane that owns them.
 *
 * Callers are trusted: the HTTP layer asks `can`. A pricing agent and the offer chain resolve a row
 * they raised without being a person at the desk.
 *
 * The checkout lane raises `unallocated_payment`, `paid_without_date`, and a `held` row when a
 * later quote replaces the version the customer paid for. Quote approval raises a receipt to check.
 * A saved conversation raises a complaint or a refund. The call bridge and the outbound gate raise
 * the call and the undelivered message. Extra work refused below what was paid raises `below_paid`.
 * Those helpers are the only way in.
 *
 * A card is about a job or, before there is one, about the customer's conversation: an enquiry's
 * message that did not arrive, or its call that failed, still reaches the queue.
 */
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  RETIRED_CARDS_ACTOR,
  ESCALATION_RANK,
  ESCALATION_URGENCY,
  EXCEPTION_CONTEXT,
  EXCEPTION_REASON,
  REFUND_ATTEMPT,
  REFUND_CLAIM,
  REFUND_REASONS,
  ESCALATIONS,
  EXCEPTION_URGENCY,
  HANDYMAN_NOT_ON_WHATSAPP,
  HANDYMAN_NOTICE_REFUSAL,
  NOTE_HOLD_REASONS,
  exceptionKey,
  refundAssignee,
  systemActor,
  type Actor,
  type CommunicationRecovery,
  type EnvelopeBreachKind,
  type ExceptionAssignee,
  type ExceptionContext,
  type ExceptionKind,
  type ExceptionResolution,
  type AnomalyCheck,
  type FailedPaymentStage,
  type RefundAttempt,
  type RefundClaim,
  type RefundReason,
  type Escalation,
  type UnassignedReason,
  quoteLinkSendKeys,
  EARLIER_REFUND_HANDLED,
  EARLIER_REFUND_OUTSTANDING,
  REFUND_PARTIAL,
  REFUND_PENDING,
} from '@handy-os/contracts';
import { ensureConversation, sendStatusesByKey } from '@handy-os/comms';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  not,
  notExists,
  sql,
} from 'drizzle-orm';
import { closeFile, OPT_OUT_HOLD, releaseItem, SCOPE_CHANGED_HOLD, type CaseFile } from './case-file';
import { missingFor } from './hold-reasons';
import { transitionJobStage } from './transition';
import { loadCaseFile, saveCaseFile } from './database-store';
import {
  DRAFT_START_HOLD,
  LEAD_TURN_FAILED_HOLD,
  modelFailureIsTransient,
  scheduleDraftRetry,
  scheduleModelRetry,
} from './model-retry';
import { BEN } from './guards';
import { readRefundLimit } from './refund-limit';

const { effectIntents, events, exceptions, ledgerPostings, quoteVersions, turns } = schema;

/** The completion check's own card. */
const COMPLETION_CARD = 'completion_validation_failed';

/** The ledger key a customer refund is posted under (`refundCustomer`, @handy-os/money). */
export const customerRefundEntryKey = (key: string) => `customer_refund:${key}`;

/**
 * A refund entry that gave back one held payment (rule H14): posted for a refund card carrying
 * `heldPaymentKey`. That money was held unallocated and paid for nothing, so it never reverses what a
 * payment on the job's invoice paid.
 */
const heldReturn = sql`exists (select 1 from ${exceptions} where ${exceptions.businessId} = ${events.businessId}
  and ${exceptions.kind} = 'refund' and ${exceptions.context}->>'heldPaymentKey' is not null
  and ${events.idempotencyKey} = ${`ledger.entry_posted:${customerRefundEntryKey('')}`} || ${exceptions.id}::text)`;

async function refundedSum(
  scope: BusinessScope,
  jobId: string,
  { before, ofReceipts = false }: { before?: Date; ofReceipts?: boolean },
): Promise<number> {
  const [row] = await scope.tx
    .select({ total: sql<string>`coalesce(sum(${ledgerPostings.amountPence}), 0)` })
    .from(ledgerPostings)
    .innerJoin(
      events,
      and(
        eq(events.businessId, ledgerPostings.businessId),
        eq(events.subjectId, ledgerPostings.entryId),
        eq(events.type, 'ledger.entry_posted'),
        sql`starts_with(${events.idempotencyKey}, ${`ledger.entry_posted:${customerRefundEntryKey('')}`})`,
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        eq(ledgerPostings.jobId, jobId),
        eq(ledgerPostings.account, 'provider_clearing'),
        eq(ledgerPostings.direction, 'credit'),
        before ? lt(events.occurredAt, before) : undefined,
        ofReceipts ? not(heldReturn) : undefined,
      ),
    );
  return Number(row?.total ?? 0);
}

/**
 * What refunds have already given back to the customer on this job, in pence: the cash that went
 * back, and what Ben's £250 is measured against. A read of the ledger, which only @handy-os/money
 * writes.
 */
export async function refundedOnJob(scope: BusinessScope, jobId: string, before?: Date): Promise<number> {
  return refundedSum(scope, jobId, before ? { before } : {});
}

/**
 * What refunds have given back of what the customer paid on the job's invoice, in pence: every refund
 * but a held payment's (rule H14), which bought nothing. What the job's paid and refunded figures, and
 * its payout checks, read, so the sale another payment made stands.
 */
export async function receiptsRefundedOnJob(scope: BusinessScope, jobId: string): Promise<number> {
  return refundedSum(scope, jobId, { ofReceipts: true });
}

/**
 * Each refund on these jobs of what the customer paid on its invoice, as the ledger holds it: a held
 * payment's refund (rule H14) bought nothing, so it is not one.
 */
export async function refundsOfJobs(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<{ jobId: string; amountPence: number; at: Date }[]> {
  if (!jobIds.length) return [];
  const rows = await scope.tx
    .select({ jobId: ledgerPostings.jobId, amountPence: ledgerPostings.amountPence, at: events.occurredAt })
    .from(ledgerPostings)
    .innerJoin(
      events,
      and(
        eq(events.businessId, ledgerPostings.businessId),
        eq(events.subjectId, ledgerPostings.entryId),
        eq(events.type, 'ledger.entry_posted'),
        sql`starts_with(${events.idempotencyKey}, ${`ledger.entry_posted:${customerRefundEntryKey('')}`})`,
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        inArray(ledgerPostings.jobId, [...jobIds]),
        eq(ledgerPostings.account, 'provider_clearing'),
        eq(ledgerPostings.direction, 'credit'),
        not(heldReturn),
      ),
    );
  return rows.map((row) => ({ jobId: row.jobId!, amountPence: Number(row.amountPence), at: row.at }));
}

interface OpenExceptionOf<K extends ExceptionKind> {
  id: string;
  /** Null before there is a job: then `conversationId` says what it is about. */
  jobId: string | null;
  conversationId: string | null;
  homeVisitId: string | null;
  kind: K;
  reason: string;
  urgency: number;
  assignee: ExceptionAssignee;
  /** The public id (`unassigned:<job id>`): what the screen and the routes use. */
  key: string;
  raisedAt: Date;
  context: ExceptionContext<K>;
}

/** One open exception. The kind discriminates `context`, so a switch on `kind` narrows it. */
export type OpenException<K extends ExceptionKind = ExceptionKind> = K extends unknown
  ? OpenExceptionOf<K>
  : never;

/** What a card is about: its job, before there is one the customer's conversation, or a home visit. */
export interface ExceptionAbout {
  jobId?: string | null;
  conversationId?: string | null;
  homeVisitId?: string | null;
}

export interface RaiseExceptionInput<K extends ExceptionKind = ExceptionKind> extends ExceptionAbout {
  kind: K;
  /** A word (`offers_ran_out`), never a sentence. */
  reason: string;
  /** Defaults to the kind's rank. Clamped to 0–100. */
  urgency?: number;
  context: ExceptionContext<K>;
  /** The public id. One open row per key. */
  key: string;
  by: Actor;
  assignee?: ExceptionAssignee;
  /** When it started needing someone, if that is not now. */
  at?: Date;
}

const urgencyOf = (kind: ExceptionKind, given: number | undefined): number => {
  const raw = given ?? EXCEPTION_URGENCY[kind];
  if (!Number.isFinite(raw)) throw new TypeError(`urgency must be a number, not ${String(given)}`);
  return Math.min(100, Math.max(0, Math.trunc(raw)));
};

async function findOpen(scope: BusinessScope, key: string, lock = false) {
  const query = scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, key),
        isNull(exceptions.resolvedAt),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  return row ?? null;
}

const toOpen = <K extends ExceptionKind>(row: {
  id: string;
  jobId: string | null;
  conversationId: string | null;
  homeVisitId: string | null;
  kind: K;
  reason: string;
  urgency: number;
  assignee: ExceptionAssignee;
  publicKey: string;
  raisedAt: Date;
  context: unknown;
}): OpenException<K> =>
  ({
    id: row.id,
    jobId: row.jobId,
    conversationId: row.conversationId,
    homeVisitId: row.homeVisitId,
    kind: row.kind,
    reason: row.reason,
    urgency: row.urgency,
    assignee: row.assignee,
    key: row.publicKey,
    raisedAt: row.raisedAt,
    context: EXCEPTION_CONTEXT[row.kind].parse(row.context) as ExceptionContext<K>,
  }) as OpenException<K>;

/**
 * The refund attempts recorded on a refund or complaint card, newest first: `refundAttempt` in its
 * context, which a release from before the claim reads and writes, then its claim, with the payments
 * it asks from. Both releases write the context copy on every attempt and that release writes nothing
 * else, so the claim is never the newer; it is the one record on a card whose context holds none.
 */
const recordedAttempts = (row: {
  refundClaim: unknown;
  context: unknown;
}): (RefundAttempt & Partial<Pick<RefundClaim, 'paymentReferences'>>)[] => {
  const inContext = (row.context as { refundAttempt?: unknown } | null)?.refundAttempt;
  return [
    ...(inContext == null ? [] : [REFUND_ATTEMPT.parse(inContext)]),
    ...(row.refundClaim == null ? [] : [REFUND_CLAIM.parse(row.refundClaim)]),
  ];
};

/**
 * Raise an exception. An open row with the same key is returned as it stands: a retried command
 * does not reset the clock. After it has been resolved, the same key may be raised again.
 */
export async function raiseException<K extends ExceptionKind>(
  scope: BusinessScope,
  input: RaiseExceptionInput<K>,
): Promise<OpenException<K>> {
  if (!EXCEPTION_REASON.test(input.reason))
    throw new TypeError(`an exception reason is a word, not ${JSON.stringify(input.reason)}`);
  if (!input.key.trim()) throw new TypeError('an exception needs a key');
  const jobId = input.jobId ?? null;
  const conversationId = input.conversationId ?? null;
  const homeVisitId = input.homeVisitId ?? null;
  if (!jobId && !conversationId && !homeVisitId)
    throw new TypeError('an exception is about a job, a conversation or a home visit');
  const context = EXCEPTION_CONTEXT[input.kind].parse(input.context) as ExceptionContext<K>;
  const urgency = urgencyOf(input.kind, input.urgency);
  const assignee = input.assignee ?? 'desk';
  const open = await findOpen(scope, input.key);
  if (open) {
    if (
      // Why a job is unassigned moves on: held for a handyman's days, then nobody to offer it to.
      (input.kind === 'unassigned' && open.reason !== input.reason) ||
      // Gas or asbestos read in a find after its card went up is what the operator must see on it.
      (input.kind === 'found_work' &&
        (input.reason === 'gas' || input.reason === 'asbestos') &&
        open.reason !== input.reason) ||
      ((input.kind === 'payout_failed' || input.kind === 'anomaly') &&
        (open.reason !== input.reason || !isDeepStrictEqual(open.context, context))) ||
      (input.kind === 'held' &&
        (input.reason === 'quote_economics' || input.reason === 'quote_not_sent') &&
        (open.reason !== input.reason || !isDeepStrictEqual(open.context, context))) ||
      // How many conversations wait on a desk that cannot answer, and on what refusal, moves on.
      (input.kind === 'held' &&
        input.reason === DESK_MODEL_UNAVAILABLE &&
        open.reason === input.reason &&
        !isDeepStrictEqual(open.context, context)) ||
      (input.kind === 'held' &&
        input.reason === 'call_on_handyman_job' &&
        open.reason === input.reason &&
        open.jobId !== jobId)
    ) {
      const updatedJobId =
        input.kind === 'held' && input.reason !== DESK_MODEL_UNAVAILABLE ? jobId : open.jobId;
      const [changes] = await scope.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.subjectId, open.id),
            eq(events.type, 'exception.context_changed'),
          ),
        );
      await scope.tx
        .update(exceptions)
        .set({ reason: input.reason, context, jobId: updatedJobId })
        .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
      await appendEvent(scope, {
        type: 'exception.context_changed',
        actor: input.by,
        subjectId: open.id,
        payload: {},
        idempotencyKey: `exception.context_changed:${open.id}:${changes?.n ?? 0}`,
        occurredAt: input.at ?? new Date(),
        ...(open.jobId ? { jobId: open.jobId } : {}),
      });
      return toOpen({
        ...open,
        kind: input.kind,
        reason: input.reason,
        context,
        jobId: updatedJobId,
        assignee: open.assignee,
      });
    }
    return toOpen({ ...open, kind: input.kind, assignee: open.assignee });
  }

  const [prior] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, input.key)));
  const raisedBefore = prior?.n ?? 0;
  const id = randomUUID();
  const at = input.at ?? new Date();
  const inserted = await scope.tx
    .insert(exceptions)
    .values({
      id,
      businessId: scope.businessId,
      jobId,
      conversationId,
      homeVisitId,
      kind: input.kind,
      reason: input.reason,
      urgency,
      context,
      publicKey: input.key,
      raisedAt: at,
      raisedBy: input.by,
      assignee,
    })
    .onConflictDoNothing({
      target: [exceptions.businessId, exceptions.publicKey],
      where: isNull(exceptions.resolvedAt),
    })
    .returning({ id: exceptions.id });
  if (inserted.length === 0) {
    const won = await findOpen(scope, input.key);
    if (!won) throw new Error(`exception ${input.key} was raised and closed while this raise ran`);
    return toOpen({ ...won, kind: input.kind, assignee: won.assignee });
  }
  await appendEvent(scope, {
    type: 'exception.raised',
    actor: input.by,
    subjectId: id,
    payload: {
      ...(jobId ? { jobId } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(homeVisitId ? { homeVisitId } : {}),
      kind: input.kind,
      reason: input.reason,
      ...(input.kind === 'escalation'
        ? { escalations: (context as ExceptionContext<'escalation'>).escalations }
        : {}),
      urgency,
      assignee,
    },
    idempotencyKey:
      raisedBefore === 0 ? `exception.raised:${input.key}` : `exception.raised:${input.key}:${raisedBefore}`,
    occurredAt: at,
    ...(jobId ? { jobId } : {}),
  });
  return {
    id,
    jobId,
    conversationId,
    homeVisitId,
    kind: input.kind,
    reason: input.reason,
    urgency,
    assignee,
    key: input.key,
    raisedAt: at,
    context,
  } as OpenException<K>;
}

/**
 * Close the open exception with this key. Missing is a no-op: a job that was never raised, or was
 * already resolved, does not fail the command that moved on.
 */
export async function resolveException(
  scope: BusinessScope,
  input: {
    key: string;
    resolution: ExceptionResolution;
    communicationDecision?: 'confirm_opt_out' | 'decline_opt_out';
    by: Actor;
    at?: Date;
    note?: string;
    approvalItemId?: string;
    /** Why a refund was given. A refund card raised with a reason word carries it when none is given. */
    refundReason?: RefundReason;
    /**
     * Closing a held question or an escalation: the note is Ben's answer and the lead turn runs again
     * to reply with it. Without it the item is released silently and nothing is sent: closing a card
     * as handled never messages the customer (17 Nov 2026, three customers messaged when Ben closed
     * their cards; ruling 38's "release or answer" are two actions).
     */
    reply?: boolean;
    /**
     * Another card carries the same held item from here (a generic held message re-read as an
     * escalation): this one is closed and the case file's item is left held, with no approver asked.
     */
    keepHold?: boolean;
    /**
     * The row the caller read: once that card has closed and another opened under its key, nothing
     * closes, so a late answer about one refund never closes the next card.
     */
    id?: string;
  },
): Promise<OpenException | null> {
  const open = await findOpen(scope, input.key, true);
  if (!open || (input.id !== undefined && open.id !== input.id)) return null;
  const claim =
    open.kind === 'held'
      ? (toOpen(open) as OpenException<'held'>).context.recovery?.approvalInProgress
      : undefined;
  if (claim && (input.resolution !== 'approved' || input.approvalItemId !== claim)) return null;
  if (input.reply && (input.resolution !== 'cleared' || !input.note?.trim()))
    throw new TypeError('a reply needs the answer to send, on a card closed as cleared');
  const at = input.at ?? new Date();
  let replied = false;
  const refundReason =
    input.resolution !== 'refunded'
      ? undefined
      : ((open.kind === 'complaint' || open.kind === 'refund'
          ? recordedAttempts(open)[0]?.reason
          : undefined) ??
        input.refundReason ??
        (isRefundReason(open.reason) ? open.reason : undefined));
  await scope.tx
    .update(exceptions)
    .set({
      resolvedAt: at,
      resolvedBy: input.by,
      resolution: input.resolution,
      resolutionNote: input.note ?? null,
    })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.resolved',
    actor: input.by,
    subjectId: open.id,
    payload: {
      resolution: input.resolution,
      ...(input.communicationDecision ? { communicationDecision: input.communicationDecision } : {}),
      ...(refundReason ? { refundReason } : {}),
    },
    idempotencyKey: `exception.resolved:${open.id}`,
    occurredAt: at,
    ...(open.jobId ? { jobId: open.jobId } : {}),
  });
  const link =
    open.kind === 'escalation'
      ? (toOpen(open) as OpenException<'escalation'>).context
      : open.kind === 'held'
        ? ((toOpen(open) as OpenException<'held'>).context.recovery ??
          (toOpen(open) as OpenException<'held'>).context.treeHold)
        : undefined;
  if (link?.caseFileId && link.itemId && !input.keepHold) {
    const stored = await loadCaseFile(scope, link.caseFileId);
    const item = stored?.file.held.find((held) => held.id === link.itemId);
    const closure =
      item?.missing.kind === 'rule' && item.missing.name === missingFor('not_serviceable_proposed').name;
    if (
      stored &&
      item &&
      (open.kind === 'escalation' ||
        closure ||
        (open.kind === 'held' && !!(toOpen(open) as OpenException<'held'>).context.treeHold) ||
        (open.kind === 'held' &&
          (toOpen(open) as OpenException<'held'>).context.recovery?.failureKind === 'unresolved_hold' &&
          !(toOpen(open) as OpenException<'held'>).context.recovery?.communicationReview &&
          !item.proposal))
    ) {
      if (
        !input.by.startsWith('party:') ||
        item.approver.kind !== 'human' ||
        (item.approver.id !== BEN.id &&
          item.approver.id.replace(/^party:/, '') !== input.by.slice('party:'.length))
      )
        throw new TypeError('the held item still needs its named approver');
      // Ben's close ends the tree hold only once a price has gone out through the quote card: until then
      // the card is the only task that holds the job for him.
      if (toOpen(open).kind === 'held' && (toOpen(open) as OpenException<'held'>).context.treeHold) {
        if (!(await treePriceSent(scope, open.jobId ?? stored.jobId)))
          throw new TypeError(
            'price the tree job on the quote card first: nothing has been sent to the customer',
          );
      }
      if (closure && input.resolution === 'approved') {
        if (!stored.jobId) throw new TypeError('a closure proposal needs a job');
        await transitionJobStage(scope, {
          jobId: stored.jobId,
          to: 'not_serviceable',
          by: input.by,
          evidence: `exception:${open.id}`,
          at,
          columns: { closedAt: at },
        });
        const closed = closeFile(
          stored.file,
          'done',
          {
            why: 'Ben approved closing unsupported work',
            approver: `human:${input.by.slice('party:'.length)}`,
            words: input.note,
          },
          { now: () => at },
        );
        if (!closed.ok) throw new TypeError(closed.reason);
      }
      // A person's close of the frozen-quote card settles every change it stands for, as it says:
      // the quote opens again as it stands. Otherwise saving the file would put the next one up.
      const alongside =
        open.reason === QUOTE_FROZEN.reason && open.jobId
          ? await changesFrozenWith(scope, open.jobId, item.id)
          : [];
      const words = input.note?.trim() || 'Done';
      const release = (file: CaseFile, itemId: string) => {
        const released = releaseItem(file, itemId, item.approver, words, { now: () => at });
        if (!released.ok) throw new TypeError(released.reason);
      };
      release(stored.file, item.id);
      for (const other of alongside)
        if (other.caseFileId === link.caseFileId) release(stored.file, other.itemId);
      await saveCaseFile(scope, stored, { by: input.by, now: at });
      for (const caseFileId of new Set(alongside.map((other) => other.caseFileId))) {
        if (caseFileId === link.caseFileId) continue;
        const another = await loadCaseFile(scope, caseFileId);
        if (!another) continue;
        for (const other of alongside)
          if (other.caseFileId === caseFileId) release(another.file, other.itemId);
        await saveCaseFile(scope, another, { by: input.by, now: at });
      }
      if (!closure && !item.proposal && input.reply) {
        await enqueueJob(
          scope,
          {
            type: 'case.released',
            payload: { caseFileId: stored.file.id, itemId: item.id },
            dedupeKey: `case.released:${item.id}`,
          },
          at,
        );
        replied = true;
      }
    }
  }
  // Asked to reply where there is no held question to answer: refused, so the card never reads as answered.
  if (input.reply && !replied) throw new TypeError('this card has no held question to answer');
  if (open.jobId && open.reason !== COMPLETION_CARD)
    await recheckCompletionOnceClear(scope, open.jobId, open.id, at);
  return toOpen(open);
}

/**
 * Whether the customer has been sent the price that stands for the job: the newest approved version's
 * link went through the outbound gate and was accepted. An older version's send does not count while
 * its replacement is queued or refused, and nothing counts for a version only drafted or revised.
 */
async function treePriceSent(scope: BusinessScope, jobId: string | null | undefined): Promise<boolean> {
  if (!jobId) return false;
  const [standing] = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quotes.businessId, scope.businessId),
        eq(schema.quotes.jobId, jobId),
        inArray(schema.quoteVersions.status, ['approved', 'offered']),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  if (!standing) return false;
  const wentOut = async (versionIds: string[]) =>
    [...(await sendStatusesByKey(scope, versionIds.flatMap(quoteLinkSendKeys))).values()].some(
      (status) => status === 'sent' || status === 'delivered',
    );
  if (await wentOut([standing.id])) return true;
  // Ben's "Save without resending" puts the new price under the link the customer already holds and
  // queues no send of its own: only the record he left says the price stands there.
  const [saved] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.version_saved_under_link'),
        eq(events.subjectId, standing.id),
      ),
    )
    .limit(1);
  return Boolean(saved);
}

/** Queue the completion check again once nothing else holds a job whose check is still on a card. */
async function recheckCompletionOnceClear(scope: BusinessScope, jobId: string, clearedId: string, at: Date) {
  if (!(await findOpen(scope, exceptionKey.completionValidation(jobId)))) return;
  if (await holdingExceptions(scope, jobId)) return;
  await enqueueJob(
    scope,
    {
      type: 'invoice.present',
      payload: { jobId },
      dedupeKey: `invoice.present:completion_recheck:${clearedId}`,
    },
    at,
  );
}

/**
 * Move an open exception between the desk and the founder. Missing is a no-op, answered as null.
 * The same assignee again changes nothing.
 */
export async function reassignException(
  scope: BusinessScope,
  input: { key: string; to: ExceptionAssignee; by: Actor; at?: Date },
): Promise<OpenException | null> {
  const open = await findOpen(scope, input.key);
  if (!open) return null;
  if (open.assignee === input.to) return toOpen(open);
  const at = input.at ?? new Date();
  const [moves] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, open.id),
        eq(events.type, 'exception.reassigned'),
      ),
    );
  await scope.tx
    .update(exceptions)
    .set({ assignee: input.to })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.reassigned',
    actor: input.by,
    subjectId: open.id,
    payload: { from: open.assignee, to: input.to },
    idempotencyKey: `exception.reassigned:${open.id}:${moves?.n ?? 0}`,
    occurredAt: at,
    ...(open.jobId ? { jobId: open.jobId } : {}),
  });
  return toOpen({ ...open, assignee: input.to });
}

export const isRefundReason = (word: string): word is RefundReason =>
  (REFUND_REASONS as readonly string[]).includes(word);

export { REFUND_PENDING };

async function refundFailures(scope: BusinessScope, exceptionId: string) {
  const [row] = await scope.tx
    .select({
      all: sql<number>`count(*)::int`,
      failed: sql<number>`(count(*) filter (where ${events.payload}->>'reason' <> ${REFUND_PENDING}))::int`,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, exceptionId),
        eq(events.type, 'exception.refund_failed'),
      ),
    );
  return { all: row?.all ?? 0, failed: row?.failed ?? 0 };
}

/**
 * The provider's idempotency key for the next refund tried on this card. It moves on only when a
 * refund failure other than a pending one is recorded, which this release records only for a refund
 * settled as made in part (`noteRefundFailed`, `REFUND_PARTIAL`); a release from before it did, after
 * each refund the provider refused.
 */
export async function refundAttemptKey(scope: BusinessScope, exceptionId: string): Promise<string> {
  return `refund:${exceptionId}:${(await refundFailures(scope, exceptionId)).failed}`;
}

/**
 * Every key a refund on this card was asked under before its current one, oldest first: keys a release
 * from before this one moved past, and keys this release moved past once their refund settled as made
 * in part.
 */
export async function pastRefundAttemptKeys(scope: BusinessScope, exceptionId: string): Promise<string[]> {
  const { failed } = await refundFailures(scope, exceptionId);
  return Array.from({ length: failed }, (_, tried) => `refund:${exceptionId}:${tried}`);
}

/** The job's row lock, which a refund on the job, a closing of its card and the cancel all take first. */
const lockJob = (scope: BusinessScope, jobId: string) =>
  scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
    .for('update');

/**
 * Whether a refund on this job must wait, and the reason its card carries: an open card on it has a
 * refund out that the provider has not settled, one it may still confirm or one asked for whose answer
 * was never recorded (`EARLIER_REFUND_OUTSTANDING`), so nobody can say what is left to give back and no
 * second refund starts (`besides`, the card about to refund); or a card on it was closed as handled
 * another way after the provider refused its refund (`EARLIER_REFUND_HANDLED`), which recorded no money,
 * so what is left is not known until that refund is reconciled. With `on`, whether that card itself has
 * a refund out. The job is locked first, so two refunds on it, or a refund and a closing of its card,
 * take turns. False when nothing waits.
 */
export async function refundOutstandingOnJob(
  scope: BusinessScope,
  input: { jobId: string } & ({ besides: string } | { on: string }),
): Promise<false | typeof EARLIER_REFUND_OUTSTANDING | typeof EARLIER_REFUND_HANDLED> {
  await lockJob(scope, input.jobId);
  if ('besides' in input) {
    const closed = await scope.tx
      .select()
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.jobId, input.jobId),
          isNotNull(exceptions.resolvedAt),
          eq(exceptions.resolution, 'cleared'),
          inArray(exceptions.kind, ['refund', 'complaint']),
        ),
      );
    for (const row of closed)
      if (await refundRefused(scope, toOpen(row) as OpenException<'complaint' | 'refund'>))
        return EARLIER_REFUND_HANDLED;
  }
  const others = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, input.jobId),
        isNull(exceptions.resolvedAt),
        inArray(exceptions.kind, ['refund', 'complaint']),
        'besides' in input ? ne(exceptions.id, input.besides) : eq(exceptions.id, input.on),
      ),
    );
  for (const row of others)
    if (await refundOut(scope, toOpen(row) as OpenException<'complaint' | 'refund'>))
      return EARLIER_REFUND_OUTSTANDING;
  return false;
}

/**
 * Whether the provider refused the whole of the refund out on this card under its current attempt key:
 * that attempt's effect settled as failed, and the press that heard it recorded a refusal of the whole
 * refund as the card's reason (`noteRefundFailed`). A new attempt clears the reason
 * (`prepareRefundAttempt`), so a refusal of an earlier attempt never stands for the one out now, and a
 * refused part of a split is recorded as `REFUND_PENDING`. Only such a card closes as handled another
 * way: nothing more of its refund can be made.
 */
export async function refundRefused(
  scope: BusinessScope,
  card: OpenException<'complaint' | 'refund'>,
): Promise<boolean> {
  const reason = card.context.refundFailed;
  if (
    !reason ||
    reason === REFUND_PENDING ||
    reason === REFUND_PARTIAL ||
    reason === EARLIER_REFUND_OUTSTANDING ||
    reason === EARLIER_REFUND_HANDLED
  )
    return false;
  // The effect key a refund is asked under is its attempt key's (`refundEffectKey`, @handy-os/money).
  const [effect] = await scope.tx
    .select({ state: effectIntents.state })
    .from(effectIntents)
    .where(
      and(
        eq(effectIntents.businessId, scope.businessId),
        eq(effectIntents.effectKey, `refund:${await refundAttemptKey(scope, card.id)}`),
      ),
    );
  return effect?.state === 'failed';
}

/**
 * The refund out with the provider on this card whose outcome is not known: one it may still confirm,
 * or one asked for whose answer was never recorded (this release never moves a card to a new attempt
 * key, so a refusal leaves it out too). A retry asks after that same refund, for `amountPence`, from `paymentReferences`, the
 * payments its claim names. `amountPence` is undefined only for a complaint's attempt asked before
 * attempts kept their amount, which nobody can now check; `paymentReferences` is null for an attempt a
 * release from before the claim recorded, which names none. Null when none is out.
 */
export async function refundOut(
  scope: BusinessScope,
  card: OpenException<'complaint' | 'refund'>,
): Promise<{ amountPence: number | undefined; paymentReferences: string[] | null } | null> {
  const [row] = await scope.tx
    .select({ refundClaim: exceptions.refundClaim })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, card.id)));
  const current = await refundAttemptKey(scope, card.id);
  const attempts = recordedAttempts({ refundClaim: row?.refundClaim, context: card.context }).filter(
    (recorded) => recorded.key === current,
  );
  const paymentReferences =
    attempts.find((recorded) => recorded.paymentReferences)?.paymentReferences ?? null;
  const { pendingPence } = card.context;
  if (pendingPence !== undefined) return { amountPence: pendingPence, paymentReferences };
  const [attempt] = attempts;
  if (!attempt) return null;
  // A refund card's own amount was what any attempt on it asked, until attempts kept theirs.
  return {
    amountPence: attempt.amountPence ?? (card.kind === 'refund' ? card.context.amountPence : undefined),
    paymentReferences,
  };
}

/**
 * A refund or complaint card as it stands now, read under its job's lock, the lock a refund on the
 * job and a closing of its card take: a press read before another session's refund on it sees that
 * refund here. Null once that card (`id`) is closed, even when another has opened under its key: a
 * refund is posted under its own card's id.
 */
export async function lockedRefundCard(
  scope: BusinessScope,
  input: { jobId: string; key: string; id: string },
): Promise<OpenException<'complaint' | 'refund'> | null> {
  await lockJob(scope, input.jobId);
  const open = await findOpen(scope, input.key);
  if (!open || open.id !== input.id || (open.kind !== 'refund' && open.kind !== 'complaint')) return null;
  return toOpen(open) as OpenException<'complaint' | 'refund'>;
}

/**
 * Record the refund about to be asked of the provider on this card (`id`), under its attempt key, with
 * the amount it asks for: as the card's claim, with the payments it may be given back from
 * (`paymentReferences`), and as `refundAttempt` in its context, where a release from before the claim
 * sees a refund out and its reason. An attempt either release recorded under the current key is left
 * as it stands, writing nothing, and its key answered: a retry keeps that attempt's amount and its
 * payments (`refundOut`). A new attempt on a refund card may carry a new amount: a guarantee refund
 * gives back what is left when it is tried. Null once that card is closed.
 */
export async function prepareRefundAttempt(
  scope: BusinessScope,
  input: {
    key: string;
    id: string;
    reason: RefundReason;
    by: Actor;
    at: Date;
    amountPence: number;
    paymentReferences: string[];
  },
): Promise<string | null> {
  await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, input.key)))
    .for('update');
  const open = await findOpen(scope, input.key);
  if (!open || open.id !== input.id) return null;
  if (open.kind !== 'refund' && open.kind !== 'complaint')
    throw new TypeError('refund attempt needs an open refund or complaint');
  const attempt = await refundAttemptKey(scope, open.id);
  if (recordedAttempts(open).some((recorded) => recorded.key === attempt)) return attempt;
  // The reason an earlier attempt, or a hold, left is not this attempt's: it goes until this one is answered.
  const context = { ...(toOpen(open) as OpenException<'complaint' | 'refund'>).context };
  delete context.refundFailed;
  const refundAttempt: RefundAttempt = { key: attempt, reason: input.reason, amountPence: input.amountPence };
  await scope.tx
    .update(exceptions)
    .set({
      context: {
        ...context,
        ...(open.kind === 'refund' ? { amountPence: input.amountPence } : {}),
        refundAttempt,
      },
      refundClaim: { ...refundAttempt, paymentReferences: input.paymentReferences },
    })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.refund_requested',
    actor: input.by,
    subjectId: open.id,
    payload: { attempt, refundReason: input.reason },
    idempotencyKey: `exception.refund_requested:${attempt}`,
    occurredAt: input.at,
    ...(open.jobId ? { jobId: open.jobId } : {}),
  });
  return attempt;
}

/**
 * The provider did not confirm a refund tried on this open card, or none was tried. It stays open,
 * carrying the reason, so Ben sees why. Missing is a no-op, answered as null. With `id` and
 * `attempt`, the provider's answer to that attempt on that card: recorded under the job's lock, and
 * only while it is still the card's current attempt, so a late copy of an answer already recorded, or
 * one about an attempt another has followed, never wipes the newer refund's record. A refusal never
 * moves the card to a new attempt key: a refused part the provider shows may sit beside one it can still
 * make under this key. A refund the caller cannot show was refused whole is recorded as
 * `REFUND_PENDING`; one it can keeps its refusal as the reason, a change of the card's context that no
 * key counts. Either way the attempt stays out under its key, with Ben. A refund settled as made in part
 * (`REFUND_PARTIAL`), whose part the caller posts in the same transaction, is a counted failure: the card
 * moves to a new key for the rest, which the database allows only past a refund settled so.
 */
export async function noteRefundFailed(
  scope: BusinessScope,
  input: {
    key: string;
    id?: string;
    attempt?: string;
    reason: string;
    amountPence: number;
    by: Actor;
    at?: Date;
  },
): Promise<OpenException | null> {
  if (!EXCEPTION_REASON.test(input.reason))
    throw new TypeError(`a refund failure is a word, not ${JSON.stringify(input.reason)}`);
  const found = await findOpen(scope, input.key);
  if (!found) return null;
  if (found.jobId) await lockJob(scope, found.jobId);
  const open = await findOpen(scope, input.key, true);
  if (!open || (input.id !== undefined && open.id !== input.id)) return null;
  if (open.kind !== 'refund' && open.kind !== 'complaint')
    throw new TypeError(`a ${open.kind} card is not refunded`);
  if (
    input.attempt !== undefined &&
    (!recordedAttempts(open).some((recorded) => recorded.key === input.attempt) ||
      (await refundAttemptKey(scope, open.id)) !== input.attempt)
  )
    return null;
  const at = input.at ?? new Date();
  const context: Record<string, unknown> = {
    ...(open.context as Record<string, unknown>),
    refundFailed: input.reason,
  };
  if (input.reason === REFUND_PENDING) context.pendingPence = input.amountPence;
  else delete context.pendingPence;
  await scope.tx
    .update(exceptions)
    .set({ context })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  // `refundFailures` counts every refund failure but a pending one, in this release and the one before
  // it, and each counted moves the card to a new attempt key. A refusal is written as a change of the
  // card's context alone, so no refusal here moves the key (HAO-2170's call; a safe move waits for
  // HAO-2191).
  if (input.reason === REFUND_PENDING || input.reason === REFUND_PARTIAL) {
    const tries = await refundFailures(scope, open.id);
    await appendEvent(scope, {
      type: 'exception.refund_failed',
      actor: input.by,
      subjectId: open.id,
      payload: { reason: input.reason },
      idempotencyKey: `exception.refund_failed:${open.id}:${tries.all}`,
      occurredAt: at,
      ...(open.jobId ? { jobId: open.jobId } : {}),
    });
  } else {
    const [changes] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, open.id),
          eq(events.type, 'exception.context_changed'),
        ),
      );
    await appendEvent(scope, {
      type: 'exception.context_changed',
      actor: input.by,
      subjectId: open.id,
      payload: {},
      idempotencyKey: `exception.context_changed:${open.id}:${changes?.n ?? 0}`,
      occurredAt: at,
      ...(open.jobId ? { jobId: open.jobId } : {}),
    });
  }
  return toOpen({ ...open, context });
}

/** The open exception with this public key, or null. */
export async function openException(scope: BusinessScope, key: string): Promise<OpenException | null> {
  const open = await findOpen(scope, key);
  return open ? toOpen(open) : null;
}

/** Every open exception, most urgent first and, within that, the longest wait first. */
export async function listOpenExceptions(scope: BusinessScope): Promise<OpenException[]> {
  const rows = await scope.tx
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), isNull(exceptions.resolvedAt)))
    .orderBy(desc(exceptions.urgency), asc(exceptions.raisedAt), asc(exceptions.id));
  return rows.map((row) => toOpen(row));
}

/**
 * Which open cards of these jobs hold their completion and invoice. A note (`NOTE_HOLD_REASONS`)
 * does not, nor does a notice the handyman may not have had, unsent or of unknown delivery: neither
 * asks anything of Ben about the work, and the card stays open for him to see. Nor does the completion
 * check's own card: counted, it would fail the check for as long as it stood.
 */
const holdsCompletion = (scope: BusinessScope, jobIds: readonly string[]) =>
  and(
    eq(exceptions.businessId, scope.businessId),
    inArray(exceptions.jobId, [...jobIds]),
    isNull(exceptions.resolvedAt),
    ne(exceptions.reason, COMPLETION_CARD),
    // `isNoteItem`, over the stored row: a note carrying a message to decide still holds.
    not(
      and(
        eq(exceptions.kind, 'held'),
        inArray(exceptions.reason, [...NOTE_HOLD_REASONS]),
        sql`${exceptions.context}->'recovery' is null and ${exceptions.context}->'turnId' is null`,
      )!,
    ),
    // The unproven route band is Ben's to check, not the job's to wait for.
    not(and(eq(exceptions.kind, 'anomaly'), eq(exceptions.reason, 'agreed_band_unproven'))!),
    not(
      and(
        eq(exceptions.kind, 'message_unsent'),
        sql`starts_with(${exceptions.context}->>'refusal', ${HANDYMAN_NOTICE_REFUSAL})`,
      )!,
    ),
    notExists(
      scope.tx
        .select({ id: turns.id })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, exceptions.businessId),
            eq(turns.id, sql`(${exceptions.context}->'recovery'->>'turnId')::uuid`),
            eq(turns.approver, systemActor('handyman_notice')),
          ),
        ),
    ),
  );

/** How many open cards hold the job's completion and its invoice. */
export async function holdingExceptions(scope: BusinessScope, jobId: string): Promise<number> {
  const [open] = await scope.tx
    .select({ n: count() })
    .from(exceptions)
    .where(holdsCompletion(scope, [jobId]));
  return open?.n ?? 0;
}

/** The open cards that hold these jobs' completion, most urgent first and then the longest wait. */
export async function completionHolds(scope: BusinessScope, jobIds: readonly string[]) {
  if (!jobIds.length) return [];
  const rows = await scope.tx
    .select()
    .from(exceptions)
    .where(holdsCompletion(scope, jobIds))
    .orderBy(desc(exceptions.urgency), asc(exceptions.raisedAt), asc(exceptions.id));
  return rows.map((row) => toOpen(row));
}

export const raiseUnassigned = (
  scope: BusinessScope,
  input: { jobId: string; reason: UnassignedReason; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'unassigned',
    reason: input.reason,
    context: {},
    key: exceptionKey.unassigned(input.jobId),
    by: input.by,
    at: input.at,
  });

export const raiseOutsideGuardrails = (
  scope: BusinessScope,
  input: {
    jobId: string;
    versionId: string;
    handymanPartyId: string;
    estimatedMinutes: number;
    proposedMinutes: number;
    stepMinutes: number;
    maxSteps: number;
    /** Why it is outside the envelope: the first breach. */
    reason: EnvelopeBreachKind;
    /** The lines that left the envelope, by key: the ones the operator is to look at. */
    lineKeys?: readonly string[];
    by: Actor;
    at?: Date;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'outside_guardrails',
    reason: input.reason,
    context: {
      versionId: input.versionId,
      handymanPartyId: input.handymanPartyId,
      estimatedMinutes: input.estimatedMinutes,
      proposedMinutes: input.proposedMinutes,
      stepMinutes: input.stepMinutes,
      maxSteps: input.maxSteps,
      ...(input.lineKeys?.length ? { lineKeys: [...input.lineKeys] } : {}),
    },
    key: exceptionKey.outsideGuardrails(input.versionId),
    by: input.by,
    at: input.at,
  });

export const raiseComplaint = (
  scope: BusinessScope,
  input: ExceptionAbout & { subjectId: string; reason?: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    kind: 'complaint',
    reason: input.reason ?? 'complaint',
    context: {},
    key: exceptionKey.complaint(input.subjectId),
    by: input.by,
    at: input.at,
  });

/**
 * A refund. When it takes the job past £250 with `refundedPence` (what the job has had back already)
 * the assignee is the founder; Ben sees it and does not decide it. A `guarantee` refund, everything
 * paid on a job the desk cancelled, is Ben's at any amount.
 */
export const raiseRefund = (
  scope: BusinessScope,
  input: {
    jobId: string;
    subjectId: string;
    amountPence: number;
    refundedPence?: number;
    reason?: string;
    guarantee?: true;
    /** Money held unallocated that this refund gives back (`heldPaymentKey`). */
    heldPaymentKey?: string;
    by: Actor;
    at?: Date;
  },
) =>
  readRefundLimit(scope).then((limit) =>
    raiseException(scope, {
      jobId: input.jobId,
      kind: 'refund',
      reason: input.reason ?? 'customer_request',
      context: {
        amountPence: input.amountPence,
        ...(input.guarantee ? { guarantee: true as const } : {}),
        ...(input.heldPaymentKey ? { heldPaymentKey: input.heldPaymentKey } : {}),
      },
      key: exceptionKey.refund(input.subjectId),
      assignee: input.guarantee ? 'desk' : refundAssignee(input.amountPence, input.refundedPence, limit),
      by: input.by,
      at: input.at,
    }),
  );

/**
 * A message the case router sent to Ben first (PRD 2; WORK-PACKAGES WP1 escalation rule). The reason
 * is the escalation with the most at stake (`ESCALATION_RANK`), and so is the urgency: safety and an
 * urgent job above a complaint. Nothing here answers the customer: the acknowledgement is the desk's.
 */
export const raiseEscalation = (
  scope: BusinessScope,
  input: ExceptionAbout & {
    /** The hold item, or the turn when no case holds it yet. */
    subjectId: string;
    escalations: readonly Escalation[];
    turnId?: string;
    caseFileId?: string;
    itemId?: string;
    by: Actor;
    at?: Date;
  },
) => {
  const escalations = ESCALATION_RANK.filter((e) => input.escalations.includes(e));
  if (!escalations.length) throw new TypeError('an escalation names what the router flagged');
  const reason = escalations[0]!;
  return raiseException(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    kind: 'escalation',
    reason,
    urgency: ESCALATION_URGENCY[reason],
    context: {
      escalations,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.caseFileId ? { caseFileId: input.caseFileId } : {}),
      ...(input.itemId ? { itemId: input.itemId } : {}),
    },
    key: exceptionKey.escalation(input.subjectId),
    by: input.by,
    at: input.at,
  });
};

/**
 * The router escalation the intake raised for the customer's conversation before there was a case to
 * hold it (a message that named no one case), still open on Ben's list. Null when there is none.
 */
export async function openConversationEscalation(
  scope: BusinessScope,
  conversationId: string,
): Promise<OpenException<'escalation'> | null> {
  const [row] = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.conversationId, conversationId),
        eq(exceptions.kind, 'escalation'),
        isNull(exceptions.jobId),
        isNull(exceptions.resolvedAt),
      ),
    )
    .orderBy(desc(exceptions.raisedAt), desc(exceptions.id))
    .limit(1)
    .for('update');
  return row ? toOpen({ ...row, kind: 'escalation' as const }) : null;
}

/**
 * A later message joined an open escalation's card (`openConversationEscalation`): the card names
 * that message as the latest, and what it flagged with what the card flagged already, the reason and
 * the urgency the one with the most at stake. The clock it was raised on is kept.
 */
export async function joinEscalation(
  scope: BusinessScope,
  input: { key: string; escalations: readonly Escalation[]; turnId: string; by: Actor; at?: Date },
): Promise<OpenException<'escalation'> | null> {
  const open = await findOpen(scope, input.key, true);
  if (!open || open.kind !== 'escalation') return null;
  const before = EXCEPTION_CONTEXT.escalation.parse(open.context);
  const escalations = ESCALATION_RANK.filter(
    (e) => before.escalations.includes(e) || input.escalations.includes(e),
  );
  const reason = escalations[0]!;
  const context = { ...before, escalations, turnId: input.turnId };
  const urgency = Math.max(open.urgency, ESCALATION_URGENCY[reason]);
  if (isDeepStrictEqual(before, context) && open.reason === reason && open.urgency === urgency)
    return toOpen({ ...open, kind: 'escalation' as const });
  await scope.tx
    .update(exceptions)
    .set({ reason, urgency, context })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.context_changed',
    actor: input.by,
    subjectId: open.id,
    payload: {},
    idempotencyKey: `exception.context_changed:${open.id}:joined:${input.turnId}`,
    occurredAt: input.at ?? new Date(),
  });
  return toOpen({ ...open, kind: 'escalation' as const, reason, urgency, context });
}

/**
 * What a hand-over's note names when its reason word is no escalation (`to ben, other: wants to
 * complain about the fence`): a complaint, a refund or a safety matter is ranked as that, never left
 * a generic held message (the founder's instruction of 23 Nov 2026). A refund is told apart from a
 * complaint and ranked just under one (the founder, 24 Nov 2026); a note that names both is a
 * complaint. Whole words only: a question about a "refundable" deposit names no refund.
 */
const NAMED_IN_NOTE: readonly (readonly [RegExp, Escalation])[] = [
  [/\b(?:safety|unsafe|danger(?:ous)?)\b/i, 'safety'],
  [/\bcomplain(?:t|ts|s|ed|ing)?\b/i, 'complaint'],
  [/\b(?:refunds?|refunded|money back)\b/i, 'refund'],
];

/**
 * The escalations a hold's reason names, each raised as an escalation card ranked as one (the
 * founder's decision of 18 Nov 2026): the router's (`router_escalation: urgent, complaint`), a router notice the conversation
 * went on past (`router_notice: safety`), and what the desk handed to Ben itself (`to ben, legal:
 * ...`, the lead agent's escalation, or anger or stress in the customer's words). A hand-over whose
 * reason word is no escalation is read for what its note names (`NAMED_IN_NOTE`); one that names
 * none (`to ben, pricing: asks for instalments`) stays a hold. A hand-over that names a complaint
 * and a refund is a complaint, whichever word it was filed under.
 */
export function escalationsInHold(reason: string | undefined): Escalation[] {
  const router = /^router_(?:escalation|notice):\s*([a-z_,\s]*)/.exec(reason ?? '');
  if (router) {
    const named = router[1]!.split(/[,\s]+/);
    return ESCALATIONS.filter((e) => named.includes(e));
  }
  const desk = /^to ben, ([a-z_]+):([\s\S]*)/i.exec(reason ?? '');
  if (!desk) return [];
  const word = desk[1]!.toLowerCase();
  const inNote = new Set(NAMED_IN_NOTE.filter(([words]) => words.test(desk[2]!)).map(([, e]) => e));
  const own = ESCALATIONS.filter((e) => e === word);
  if (own.length) return word === 'refund' && inNote.has('complaint') ? ['complaint'] : own;
  if (inNote.has('complaint')) inNote.delete('refund');
  return ESCALATIONS.filter((e) => inNote.has(e));
}

/**
 * A customer's payment failed after the checkout took it (Stripe's asynchronous failure, or the
 * balance). One card per job and stage; a later success of the same stage clears it.
 */
export const raisePaymentFailed = (
  scope: BusinessScope,
  input: {
    jobId: string;
    stage: FailedPaymentStage;
    amountPence: number;
    paymentKey: string;
    by: Actor;
    at?: Date;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'payment_failed',
    reason: `${input.stage}_failed`,
    context: { stage: input.stage, amountPence: input.amountPence, paymentKey: input.paymentKey },
    key: exceptionKey.paymentFailed(input.jobId, input.stage),
    by: input.by,
    at: input.at,
  });

/** A landlord's monthly fee has run out of tries: it is on their conversation, for Ben to ring. */
export async function raisePlanPaymentFailed(
  scope: BusinessScope,
  input: { landlordPartyId: string; chargeId: string; amountPence: number; by: Actor; at?: Date },
) {
  const { conversationId } = await ensureConversation(scope, input.landlordPartyId, input.by);
  return raiseException(scope, {
    conversationId,
    kind: 'payment_failed',
    reason: 'plan_failed',
    context: { stage: 'plan', amountPence: input.amountPence, paymentKey: input.chargeId },
    key: exceptionKey.planPaymentFailed(input.chargeId),
    by: input.by,
    at: input.at,
  });
}

/** The stage's payment went through after all: its failure card, if one is open, is cleared. */
export const clearPaymentFailed = (
  scope: BusinessScope,
  input: { jobId: string; stage: FailedPaymentStage; by: Actor; at?: Date },
) =>
  resolveException(scope, {
    key: exceptionKey.paymentFailed(input.jobId, input.stage),
    resolution: 'cleared',
    by: input.by,
    at: input.at,
  });

/** An anomaly break on a job's money (`ANOMALY_CHECKS`). The check that broke is the reason. */
export const raiseAnomaly = (
  scope: BusinessScope,
  input: {
    jobId: string;
    check: AnomalyCheck;
    expectedPence: number;
    actualPence: number;
    payoutId?: string;
    by: Actor;
    at?: Date;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'anomaly',
    reason: input.check,
    context: {
      check: input.check,
      expectedPence: input.expectedPence,
      actualPence: input.actualPence,
      ...(input.payoutId ? { payoutId: input.payoutId } : {}),
    },
    key: exceptionKey.anomaly(input.check, input.jobId),
    by: input.by,
    at: input.at,
  });

/**
 * Move an anomaly card that is still open to new figures or another payout. It never raises a card: one
 * closed in the meantime (Ben marked it done) stays closed, and the open row is locked so a close that
 * commits first is seen here.
 */
export async function retargetAnomaly(
  scope: BusinessScope,
  input: Parameters<typeof raiseAnomaly>[1] & { cardId: string },
): Promise<void> {
  const open = await findOpen(scope, exceptionKey.anomaly(input.check, input.jobId), true);
  if (open?.id !== input.cardId) return;
  await raiseAnomaly(scope, input);
}

/** Money received and not yet on a job. The checkout lane calls this when a payment books nothing. */
export const raiseUnallocatedPayment = (
  scope: BusinessScope,
  input: {
    jobId: string;
    paymentKey: string;
    amountPence: number;
    by: Actor;
    at?: Date;
    quoteVersionId?: string;
    needsScopeReview?: boolean;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'unallocated_payment',
    reason: 'unallocated_payment',
    context: {
      amountPence: input.amountPence,
      paymentKey: input.paymentKey,
      ...(input.needsScopeReview ? { quoteVersionId: input.quoteVersionId, needsScopeReview: true } : {}),
    },
    key: exceptionKey.unallocatedPayment(input.paymentKey),
    by: input.by,
    at: input.at,
  });

/** A paid job with no date. The checkout lane calls this when the date could not be kept. */
export const raisePaidWithoutDate = (scope: BusinessScope, input: { jobId: string; by: Actor; at?: Date }) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'paid_without_date',
    reason: 'paid_without_date',
    context: {},
    key: exceptionKey.paidWithoutDate(input.jobId),
    by: input.by,
    at: input.at,
  });

/**
 * Handy work sits on a day the handyman's diary has since shut (a day off, a weekday switched off,
 * a date blocked): Ben moves it with the customer (`held`, reason `date_clash`). Captain, 25 Oct 2026.
 */
export const raiseDateClash = (
  scope: BusinessScope,
  input: { jobId: string; bookingId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'date_clash',
    context: {},
    key: exceptionKey.dateClash(input.bookingId),
    by: input.by,
    at: input.at,
  });

/**
 * A late handyman cannot fit a visit today and the customer has no date picker to move it with: Ben
 * agrees another time (`held`, reason `late_no_day`).
 */
export const raiseLateNoDay = (
  scope: BusinessScope,
  input: { jobId: string; bookingId: string; day: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'late_no_day',
    context: {},
    key: exceptionKey.lateNoDay(input.bookingId, input.day),
    by: input.by,
    at: input.at,
  });

/**
 * A handyman has been at the door for the wait and the customer has not asked us to start inside
 * her 14 days (`held`, reason `early_start_unanswered`): Ben moves the visit past them or cancels
 * it, refunding everything. The work has not started.
 */
export const raiseEarlyStartUnanswered = (
  scope: BusinessScope,
  input: { jobId: string; bookingId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'early_start_unanswered',
    context: {},
    key: exceptionKey.earlyStartUnanswered(input.bookingId),
    by: input.by,
    at: input.at,
  });

/**
 * A late handyman cannot fit a home visit today (`late_visit`), or a tenant could not be told he is
 * late (`late_visit_untold`): Ben speaks to them. A visit is no job, so the card hangs off a
 * tenant's conversation, or the landlord's where nobody lives there.
 */
export async function raiseLateVisit(
  scope: BusinessScope,
  input: { visitId: string; day: string; why: 'no_fit' | 'untold'; by: Actor; at?: Date },
) {
  const { homeVisits, landlords, parties, tenancies } = schema;
  const [visit] = await scope.tx
    .select({ propertyId: homeVisits.propertyId, landlordId: homeVisits.landlordId })
    .from(homeVisits)
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, input.visitId)));
  if (!visit) return null;
  const [tenant] = await scope.tx
    .select({ partyId: tenancies.tenantPartyId })
    .from(tenancies)
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        eq(tenancies.propertyId, visit.propertyId),
        isNull(tenancies.endedAt),
        isNull(tenancies.redactedAt),
      ),
    )
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id))
    .limit(1);
  const [landlord] = await scope.tx
    .select({ partyId: landlords.partyId })
    .from(landlords)
    .innerJoin(parties, and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)))
    .where(
      and(
        eq(landlords.businessId, scope.businessId),
        eq(landlords.id, visit.landlordId),
        isNull(parties.erasedAt),
      ),
    );
  const partyId = tenant?.partyId ?? landlord?.partyId;
  if (!partyId) return null;
  const { conversationId } = await ensureConversation(scope, partyId, input.by);
  return raiseException(scope, {
    conversationId,
    jobId: null,
    kind: 'held',
    reason: input.why === 'no_fit' ? 'late_visit' : 'late_visit_untold',
    context: { homeVisitId: input.visitId },
    key: exceptionKey.lateVisit(input.visitId, input.day, input.why),
    by: input.by,
    at: input.at,
  });
}

/** Handy gave up pricing a home visit's finding: its repair is a job Ben prices himself. */
export const raiseFindingUnpriced = (
  scope: BusinessScope,
  input: { jobId: string; checkId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'visit_finding_unpriced',
    context: {},
    key: exceptionKey.findingUnpriced(input.checkId),
    by: input.by,
    at: input.at,
  });

/**
 * A night make-safe visit's handyman filed a video of what is left to fix: the repair is priced from it
 * by Ben and booked in working hours, so its standing booking does not run.
 */
export const raiseNightVisitMore = (
  scope: BusinessScope,
  input: { jobId: string; visitId: string; videoId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'night_visit_more',
    context: { nightVisitVideoId: input.videoId },
    key: exceptionKey.nightVisitMore(input.visitId),
    by: input.by,
    at: input.at,
  });

/**
 * A night make-safe visit's handyman was sent before its card charge was paid: the provider had not
 * answered it, or the money it took came too late to stand. The card is not charged again, so Ben
 * checks the charge; a charge that is paid later closes the card (`clearNightVisitUnpaid`).
 */
export const raiseNightVisitUnpaid = (
  scope: BusinessScope,
  input: { jobId: string; visitId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'night_visit_unpaid',
    context: {},
    key: exceptionKey.nightVisitUnpaid(input.visitId),
    by: input.by,
    at: input.at,
  });

/** The night visit's charge was paid after all: its card, if one is open, is cleared. */
export const clearNightVisitUnpaid = (
  scope: BusinessScope,
  input: { visitId: string; by: Actor; at?: Date },
) =>
  resolveException(scope, {
    key: exceptionKey.nightVisitUnpaid(input.visitId),
    resolution: 'cleared',
    by: input.by,
    at: input.at,
  });

/** The key's cards a person closed while there has still been no day to offer since (`clearNoBookableDates`). */
const closedWithNoDaySince = (scope: BusinessScope, key: string) =>
  scope.tx
    .select({ id: exceptions.id, jobId: exceptions.jobId, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, key),
        like(exceptions.resolvedBy, 'party:%'),
        sql`${exceptions.context}->>'daysReturned' is null`,
      ),
    );

/**
 * A tenant's repair has a quote to book and none of the days the tenant gave can be booked: Ben sorts
 * the diary out or moves the job (`held`, reason `no_bookable_dates`). The page asks on every read, so
 * once a person has closed the version's card it is not raised again (null) until days have come back.
 */
export async function raiseNoBookableDates(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; by: Actor; at?: Date },
): Promise<OpenException<'held'> | null> {
  const key = exceptionKey.noBookableDates(input.versionId);
  if ((await closedWithNoDaySince(scope, key)).length) return null;
  return raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'no_bookable_dates',
    context: {},
    key,
    by: input.by,
    at: input.at,
  });
}

/**
 * A tenant's repair has a day to offer: its open card is over, and a card a person closed no longer
 * stands for the next time the days run out.
 */
export async function clearNoBookableDates(
  scope: BusinessScope,
  input: { versionId: string; by: Actor; at?: Date },
): Promise<void> {
  const key = exceptionKey.noBookableDates(input.versionId);
  await resolveException(scope, { key, resolution: 'cleared', by: input.by, at: input.at });
  for (const row of await closedWithNoDaySince(scope, key).for('update')) {
    await scope.tx
      .update(exceptions)
      .set({ context: { ...(row.context as ExceptionContext<'held'>), daysReturned: true } })
      .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, row.id)));
    await appendEvent(scope, {
      type: 'exception.context_changed',
      actor: input.by,
      subjectId: row.id,
      payload: {},
      idempotencyKey: `exception.context_changed:${row.id}:days_returned`,
      occurredAt: input.at ?? new Date(),
      ...(row.jobId ? { jobId: row.jobId } : {}),
    });
  }
}

/**
 * Whether the price page of any other quote has a day to offer. Running out is nobody's card: the page
 * says so, the founder's week lists the job, and it ends when a day opens. The events record each
 * change. A card raised for it before then is closed.
 */
export async function noteBookableDates(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; hasDates: boolean; by: Actor; at?: Date },
): Promise<void> {
  await resolveException(scope, {
    key: exceptionKey.noBookableDates(input.versionId),
    resolution: 'cleared',
    by: RETIRED_CARDS_ACTOR,
    at: input.at,
  });
  // Two readers of one page must not both record the same change.
  await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)))
    .for('no key update');
  const changes = await scope.tx
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, input.versionId),
        inArray(events.type, ['quote.no_dates_found', 'quote.dates_found']),
      ),
    )
    .orderBy(asc(events.seq));
  const hadNone = changes.at(-1)?.type === 'quote.no_dates_found';
  if (hadNone !== input.hasDates) return;
  const type = input.hasDates ? 'quote.dates_found' : 'quote.no_dates_found';
  await appendEvent(scope, {
    type,
    actor: input.by,
    subjectId: input.versionId,
    jobId: input.jobId,
    payload: {},
    idempotencyKey: `${type}:${input.versionId}:${changes.length}`,
    occurredAt: input.at ?? new Date(),
  });
}

/**
 * The customer asked about gas or other regulated work: the business's line went (or no true line
 * could), the conversation carries on, and Ben is told in case he wants to refer someone or there is
 * other work worth having (rulings 240, 254). A notice that holds nothing (`held`, reason
 * `regulated_work`), one per conversation.
 */
export const raiseRegulatedWork = (
  scope: BusinessScope,
  input: { conversationId: string; jobId: string | null; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    conversationId: input.conversationId,
    jobId: input.jobId,
    kind: 'held',
    reason: 'regulated_work',
    context: {},
    key: exceptionKey.regulatedWork(input.conversationId),
    by: input.by,
    at: input.at,
  });

/**
 * The lead agent put a question for Ben on his list beside a reply that went: the conversation
 * carries on (the `lead_flag` reason, "without stopping the conversation"; ruling 254 for gas beside
 * other work). A card that holds nothing, one per turn; the note is on the case file, not the card.
 */
export const raiseLeadFlag = (
  scope: BusinessScope,
  input: { turnId: string; conversationId: string; jobId: string | null; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    conversationId: input.conversationId,
    jobId: input.jobId,
    kind: 'held',
    reason: 'lead_flag',
    context: {},
    key: exceptionKey.leadFlag(input.turnId),
    by: input.by,
    at: input.at,
  });

/**
 * A booked customer called the job off: the message is the handyman's, as every message on a booked
 * job is (rulings 274, 275), and Ben is told on a card that holds nothing, since a cancellation with a
 * deposit paid is a refund and his (ruling 139). One per job.
 */
export const raiseBookingCancelled = (
  scope: BusinessScope,
  input: { conversationId: string; jobId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    conversationId: input.conversationId,
    jobId: input.jobId,
    kind: 'held',
    reason: 'booking_cancelled',
    context: {},
    key: exceptionKey.bookingCancelled(input.jobId),
    by: input.by,
    at: input.at,
  });

/**
 * A complaint about work done belongs with the handyman who did the job (the founder, 26 Nov 2026):
 * he is told and deals with it, and Ben is told on a card that holds nothing and asks no judgement of
 * him (`held`, reason `complaint_with_handyman`). One card per complaint message; her words stay on
 * the turn, which is on the job's thread.
 */
export const raiseComplaintWithHandyman = (
  scope: BusinessScope,
  input: { turnId: string; conversationId: string | null; jobId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    conversationId: input.conversationId,
    jobId: input.jobId,
    kind: 'held',
    reason: 'complaint_with_handyman',
    context: {},
    key: exceptionKey.complaintWithHandyman(input.turnId),
    by: input.by,
    at: input.at,
  });

/** The customer paid and the visit is near, or sold as Priority, with no full address on the job. */
export const raiseAddressMissing = (scope: BusinessScope, input: { jobId: string; by: Actor; at?: Date }) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'address_missing',
    context: {},
    key: exceptionKey.addressMissing(input.jobId),
    by: input.by,
    at: input.at,
  });

/**
 * The quote page refused an address outside the area the quote was priced for. The price is never
 * changed there: what to do about it is Ben's.
 */
export const raiseAddressOutsideQuote = (
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'address_outside_quote',
    context: {},
    key: exceptionKey.addressOutsideQuote(input.jobId),
    by: input.by,
    at: input.at,
  });

/** An address is on record, or the job has ended: neither address card asks anything now. */
export async function clearAddressCards(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at?: Date },
) {
  for (const key of [exceptionKey.addressMissing(input.jobId), exceptionKey.addressOutsideQuote(input.jobId)])
    await resolveException(scope, { key, resolution: 'cleared', by: input.by, at: input.at });
}

export const raiseBookingChange = (
  scope: BusinessScope,
  input: { conversationId: string; jobId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    conversationId: input.conversationId,
    jobId: input.jobId,
    kind: 'held',
    reason: 'booking_change',
    context: {},
    key: exceptionKey.bookingChange(input.jobId),
    by: input.by,
    at: input.at,
  });

/**
 * A receipt is checked once. One Ben has already resolved is not raised again by a later version.
 * Sent again with new figures while it is open, the open one takes them.
 */
export async function raiseReceiptToCheck(
  scope: BusinessScope,
  input: {
    jobId: string;
    documentId: string;
    material?: ExceptionContext<'receipt_to_check'>['material'];
    /** The quote line a day receipt is for, and what it cost above what the quote allowed. */
    lineKey?: string | undefined;
    overspendPence?: number | undefined;
    by: Actor;
    at?: Date;
  },
): Promise<OpenException<'receipt_to_check'> | null> {
  const key = exceptionKey.receiptToCheck(input.documentId);
  const [checked] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, key),
        isNotNull(exceptions.resolvedAt),
      ),
    )
    .limit(1);
  if (checked) return null;
  const context = {
    documentId: input.documentId,
    ...(input.material ? { material: input.material } : {}),
    ...(input.lineKey ? { lineKey: input.lineKey } : {}),
    ...(input.overspendPence != null ? { overspendPence: input.overspendPence } : {}),
  };
  const raised = await raiseException(scope, {
    jobId: input.jobId,
    kind: 'receipt_to_check',
    reason: 'receipt',
    context,
    key,
    by: input.by,
    at: input.at,
  });
  const before = raised.context.material;
  const after = input.material;
  if (
    !after ||
    (before?.name === after.name &&
      before.quantity === after.quantity &&
      before.receiptUnitPence === after.receiptUnitPence &&
      raised.context.lineKey === context.lineKey &&
      raised.context.overspendPence === context.overspendPence)
  )
    return raised;
  const [changes] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, raised.id),
        eq(events.type, 'exception.context_changed'),
      ),
    );
  await scope.tx
    .update(exceptions)
    .set({ context })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, raised.id)));
  await appendEvent(scope, {
    type: 'exception.context_changed',
    actor: input.by,
    subjectId: raised.id,
    payload: {},
    idempotencyKey: `exception.context_changed:${raised.id}:${changes?.n ?? 0}`,
    occurredAt: input.at ?? new Date(),
    jobId: input.jobId,
  });
  return { ...raised, context };
}

export const raiseMessageUnsent = (
  scope: BusinessScope,
  input: ExceptionAbout & { key: string; refusal: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    kind: 'message_unsent',
    reason: 'message_unsent',
    context: { refusal: input.refusal },
    key: exceptionKey.messageUnsent(input.key),
    by: input.by,
    at: input.at,
  });

/** Whether this message key's unsent-message card stands open, raised for this refusal. */
export async function holdsMessageUnsent(
  scope: BusinessScope,
  input: { key: string; refusal: string },
): Promise<boolean> {
  const open = await findOpen(scope, exceptionKey.messageUnsent(input.key));
  return !!open && (open.context as { refusal?: string } | null)?.refusal === input.refusal;
}

/** Whether Ben closed this message key's unsent-message card, raised for this refusal: he handled it himself. */
export async function closedMessageUnsent(
  scope: BusinessScope,
  input: { key: string; refusal: string },
): Promise<boolean> {
  const [closed] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, exceptionKey.messageUnsent(input.key)),
        isNotNull(exceptions.resolvedAt),
        sql`${exceptions.context}->>'refusal' = ${input.refusal}`,
      ),
    )
    .limit(1);
  return !!closed;
}

/**
 * Close the unsent-message card of this message key when it was raised for this refusal: the message
 * has since gone out. A card raised for another refusal (a provider's, one still pending) stays.
 */
export async function clearMessageUnsent(
  scope: BusinessScope,
  input: { key: string; refusal: string; by: Actor; at?: Date },
): Promise<void> {
  const key = exceptionKey.messageUnsent(input.key);
  const open = await findOpen(scope, key);
  if (!open || (open.context as { refusal?: string } | null)?.refusal !== input.refusal) return;
  await resolveException(scope, { key, resolution: 'cleared', by: input.by, at: input.at, id: open.id });
}

/** The one card for a handyman whose number is not on WhatsApp, however many notices it stops. */
export const raiseHandymanNotOnWhatsApp = (
  scope: BusinessScope,
  input: { partyId: string; conversationId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: null,
    conversationId: input.conversationId,
    kind: 'message_unsent',
    reason: 'message_unsent',
    context: { refusal: HANDYMAN_NOT_ON_WHATSAPP, handymanPartyId: input.partyId },
    key: exceptionKey.handymanNotOnWhatsApp(input.partyId),
    by: input.by,
    at: input.at,
  });

/** The customer paid for a version a later one has replaced. Ben settles the difference. */
export const raisePaidVersionReplaced = (
  scope: BusinessScope,
  input: { jobId: string; checkoutId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'held',
    reason: 'paid_version_replaced',
    context: {},
    key: `held:paid_version_replaced:${input.checkoutId}`,
    by: input.by,
    at: input.at,
  });

/** Accepted extra work was refused: its total is below what the customer has already paid. */
export const raiseBelowPaid = (
  scope: BusinessScope,
  input: {
    jobId: string;
    /** The quote version the customer was asked to accept. */
    versionId: string;
    proposedTotalPence: number;
    paidPence: number;
    by: Actor;
    at?: Date;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'below_paid',
    reason: 'below_paid',
    context: { proposedTotalPence: input.proposedTotalPence, paidPence: input.paidPence },
    key: exceptionKey.belowPaid(input.versionId),
    by: input.by,
    at: input.at,
  });

export const raiseCallToReconcile = (
  scope: BusinessScope,
  input: ExceptionAbout & { callId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    kind: 'call_to_reconcile',
    reason: 'call_to_reconcile',
    context: { callId: input.callId },
    key: exceptionKey.callToReconcile(input.callId),
    by: input.by,
    at: input.at,
  });

/**
 * The one `£` figure in what was asked, in pence. `£250.5` is 25050 and `£1,000` is 100000. No
 * figure, more than one different figure, or nothing positive is null: Ben names the amount.
 */
function poundsAsked(asked: string): number | null {
  const named = new Set<number>();
  for (const match of asked.matchAll(/£\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d,.]*\d)/g)) {
    const fraction = match[2] ?? '';
    named.add(Number(match[1]!.replaceAll(',', '')) * 100 + (fraction ? Number(fraction.padEnd(2, '0')) : 0));
  }
  if (named.size !== 1) return null;
  const [amount] = named;
  return amount !== undefined && Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

/** Whether an undrafted item has had its card, open or closed, under either of its two kinds. */
async function draftCarded(scope: BusinessScope, itemId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        inArray(exceptions.publicKey, [
          `held:communication:model_failure:${itemId}`,
          `held:communication:unresolved_hold:${itemId}`,
        ]),
      ),
    )
    .limit(1);
  return !!row;
}

async function alreadyResolved(scope: BusinessScope, key: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, key),
        isNotNull(exceptions.resolvedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Project the conversation's unresolved holds into the desk; intentional STOP silence is excluded.
 * A refund on a job
 * whose ask names one positive `£` figure is a refund card (above £250 it is the founder's). One
 * with no figure, or more than one, or before there is a job, is a complaint, so Ben can name the
 * amount. A card he has already closed is not opened again by a later save of the same item. The
 * customer's words stay on the conversation.
 */
export const CUSTOMER_MEDIA_REVIEW_MS = 30 * 60 * 1000;

/** A bounded review time, not a claim that a person has been notified or has accepted the work. */
export const COMMUNICATION_RECOVERY_REVIEW_MS = 30 * 60 * 1000;

export interface CommunicationRecoveryInput extends ExceptionAbout {
  conversationId: string;
  sourceId: string;
  failureKind: CommunicationRecovery['failureKind'];
  communicationReview?: CommunicationRecovery['communicationReview'];
  turnId?: string;
  caseFileId?: string;
  itemId?: string;
  attempts?: number;
  failureCode?: string;
  /**
   * The card says what it is in its own word and rank in place of the generic held message
   * (`QUOTE_FROZEN`). It stays a recovery, so Ben reads, answers and closes it as he does any other.
   */
  as?: { reason: string; urgency: number };
  by: Actor;
  at?: Date;
}

/**
 * A customer's quote is hidden from her page and cannot be paid until a person decides a change to
 * its work (a `scope_changed:` item held on a job whose quote she was sent): the card is labelled
 * "Quote frozen: customer waiting to book" and ranked above ordinary held messages (60) and money
 * to reconcile (70 to 75), below complaints and safety, because she has a price and is trying to
 * pay it (the founder, 24 Nov 2026). One open card a job; it clears when the held item is released,
 * which is also when the quote opens again once no other change is held. A person's close of it
 * releases every change it stands for (`changesFrozenWith`).
 */
export const QUOTE_FROZEN = { reason: 'quote_frozen', urgency: 80 } as const;

/** Whether the job's customer has been sent a price she has not yet booked. */
async function quoteWaitsToBeBooked(scope: BusinessScope, jobId: string): Promise<boolean> {
  const { jobs, quotes } = schema;
  const [sent] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'approved'),
        inArray(jobs.stage, ['enquiry', 'scoping', 'quoted']),
      ),
    )
    .limit(1);
  return !!sent;
}

/** Whether Ben already has the job's frozen-quote card open for another held item. */
async function quoteFrozenElsewhere(scope: BusinessScope, jobId: string, itemId: string): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        eq(exceptions.reason, QUOTE_FROZEN.reason),
        isNull(exceptions.resolvedAt),
        sql`${exceptions.context}->'recovery'->>'itemId' <> ${itemId}`,
      ),
    )
    .limit(1);
  return !!open;
}

/**
 * The other changes the job's frozen-quote card stands for: each change to the quoted work held on the
 * job that never had a card of its own, because that one was up (`quoteFrozenElsewhere`). A complaint,
 * an escalation or a proposal waiting for approval is decided on its own card.
 */
export async function changesFrozenWith(
  scope: BusinessScope,
  jobId: string,
  itemId: string,
): Promise<{ caseFileId: string; itemId: string; asked: string }[]> {
  const files = await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, jobId)))
    .orderBy(asc(schema.caseFiles.id));
  const found: { caseFileId: string; itemId: string; asked: string }[] = [];
  for (const { id } of files) {
    for (const item of (await loadCaseFile(scope, id))?.file.held ?? []) {
      if (
        item.id !== itemId &&
        item.reason.startsWith(SCOPE_CHANGED_HOLD) &&
        item.exception !== 'complaint' &&
        item.exception !== 'refund' &&
        !escalationsInHold(item.reason).length &&
        !item.proposal &&
        item.approver.kind === 'human' &&
        item.approver.id === BEN.id
      )
        found.push({ caseFileId: id, itemId: item.id, asked: item.asked });
    }
  }
  if (!found.length) return found;
  const carded = await scope.tx
    .select({ itemId: sql<string>`${exceptions.context}->'recovery'->>'itemId'` })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        inArray(
          sql`${exceptions.context}->'recovery'->>'itemId'`,
          found.map((one) => one.itemId),
        ),
      ),
    );
  return found.filter((one) => !carded.some((row) => row.itemId === one.itemId));
}

/** Returning a prior disposition must not imply that the recovery is still open. */
export type CommunicationRecoveryRecord = OpenException<'held'> & { recoveryState: 'open' | 'resolved' };

/**
 * Put an unresolved communication on the existing desk. One source/failure has one recovery,
 * including after disposition: a retry cannot undo a person's decision. This creates a card;
 * it neither notifies anyone nor acknowledges, answers, resends or resumes a conversation.
 */
export async function raiseCommunicationRecovery(
  scope: BusinessScope,
  input: CommunicationRecoveryInput,
): Promise<CommunicationRecoveryRecord> {
  const key = `held:communication:${input.failureKind}:${input.sourceId}`;
  const [prior] = await scope.tx
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, key)))
    .orderBy(desc(exceptions.raisedAt))
    .limit(1);
  if (prior)
    return { ...toOpen({ ...prior, kind: 'held' }), recoveryState: prior.resolvedAt ? 'resolved' : 'open' };
  const at = input.at ?? new Date();
  const { sourceId, failureKind, turnId, caseFileId, itemId, attempts, failureCode } = input;
  const raised = await raiseException(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    key,
    kind: 'held',
    reason: input.as?.reason ?? `communication_${failureKind}`,
    urgency: input.as?.urgency ?? 60,
    context: {
      reviewDueAt: new Date(at.getTime() + COMMUNICATION_RECOVERY_REVIEW_MS).toISOString(),
      recovery: {
        sourceId,
        failureKind,
        ...(input.communicationReview ? { communicationReview: input.communicationReview } : {}),
        turnId,
        caseFileId,
        itemId,
        attempts,
        failureCode,
        nextAction: failureKind.startsWith('delivery_')
          ? 'reconcile_delivery'
          : failureKind === 'inbound_exhausted'
            ? 'retry_or_take_over'
            : 'inspect_and_answer',
      },
    },
    by: input.by,
    at,
  });
  return { ...raised, recoveryState: 'open' };
}

/**
 * Default stall threshold; the worker's stall watch applies a separate offer-hours allowance
 * to handyman-routed turns (apps/worker/src/customer-waiting.ts).
 */
export const CUSTOMER_WAITING_MS = 2 * 60 * 1000;

/**
 * A customer's turn passed its stall threshold with no reply and no card: the stall watch's one
 * card for it, `failureCode` the intake's last word on the turn. One per turn, like every recovery.
 */
export const raiseCustomerWaiting = (
  scope: BusinessScope,
  input: ExceptionAbout & {
    conversationId: string;
    turnId: string;
    caseFileId?: string;
    lastReason: string;
    by: Actor;
    at?: Date;
  },
) =>
  raiseCommunicationRecovery(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    sourceId: input.turnId,
    failureKind: 'customer_waiting',
    turnId: input.turnId,
    caseFileId: input.caseFileId,
    failureCode: input.lastReason,
    by: input.by,
    at: input.at,
  });

/** The business's one alert that the desk's models are refusing every call. */
export const DESK_MODEL_UNAVAILABLE = 'desk_model_unavailable';
const MODEL_FAILURE_CARD = 'communication_model_failure';
const DESK_MODEL = systemActor('desk-model');

/**
 * The desk cannot answer: the model layer refused a customer's turn for a reason no retry cures (out
 * of credit, a bad key, a request the provider will not take). One open card a business, above every
 * other, with the founder, whose account it is; Ben sees it. Raised again while it is open it only
 * counts: how many conversations have a customer waiting, read from their own cards. It is about the
 * first conversation it stopped, because a card is about a job or a conversation; it carries the
 * refusal's status and the count, never a customer's words. Cleared by the next turn the models
 * answer (`clearDeskModelUnavailable`).
 *
 * `refusedAt` is when the turn was refused. A turn refused before the alert was last cleared does
 * not raise it again (answered null): its item stays held for Ben after the models are back, and
 * every later save of its file passes through here.
 */
export async function raiseDeskModelUnavailable(
  scope: BusinessScope,
  input: { conversationId: string; status: number; refusedAt?: Date; by: Actor; at?: Date },
): Promise<OpenException<'held'> | null> {
  if (input.refusedAt) {
    const [cleared] = await scope.tx
      .select({ at: exceptions.resolvedAt })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.publicKey, exceptionKey.deskModelUnavailable()),
          isNotNull(exceptions.resolvedAt),
        ),
      )
      .orderBy(desc(exceptions.resolvedAt))
      .limit(1);
    if (cleared?.at && input.refusedAt.getTime() <= cleared.at.getTime()) return null;
  }
  const [waiting] = await scope.tx
    .select({ n: sql<number>`count(distinct ${exceptions.conversationId})::int` })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.reason, MODEL_FAILURE_CARD),
        isNull(exceptions.resolvedAt),
      ),
    );
  return raiseException(scope, {
    jobId: null,
    conversationId: input.conversationId,
    kind: 'held',
    key: exceptionKey.deskModelUnavailable(),
    reason: DESK_MODEL_UNAVAILABLE,
    urgency: 100,
    assignee: 'founder',
    context: { deskModel: { status: input.status, conversations: Math.max(1, waiting?.n ?? 0) } },
    by: input.by,
    at: input.at,
  });
}

/** The models answered a customer's turn: the alert that the desk cannot answer is over. Not open, a no-op. */
export const clearDeskModelUnavailable = (
  scope: BusinessScope,
  input: { by?: Actor; at?: Date } = {},
): Promise<OpenException | null> =>
  resolveException(scope, {
    key: exceptionKey.deskModelUnavailable(),
    resolution: 'cleared',
    by: input.by ?? DESK_MODEL,
    at: input.at,
  });

/** Whether Ben already has an open card that the desk could not answer this conversation. */
async function modelFailureCardOpen(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.conversationId, conversationId),
        eq(exceptions.reason, MODEL_FAILURE_CARD),
        isNull(exceptions.resolvedAt),
      ),
    )
    .limit(1);
  return !!open;
}

/** The queue's dedicated producer owns this held item's projection. */
export const INBOUND_EXHAUSTED_HOLD = 'inbound_queue_exhausted:';

export async function raiseConversationHolds(
  scope: BusinessScope,
  input: {
    jobId: string | null;
    conversationId: string;
    caseFileId?: string;
    held: readonly {
      id: string;
      exception: string | null;
      asked: string;
      reason?: string;
      since?: string;
      turnId?: string | null;
      modelFailure?: { status: number | null };
    }[];
    modelFailureTurnIds?: readonly string[];
    /** How many times the retry rule has already run each turn again, by turn id (`modelRetriesOf`). */
    modelRetries?: ReadonlyMap<string, number>;
    /** The same for the draft's own rule (`draftRetriesOf`). */
    draftRetries?: ReadonlyMap<string, number>;
    /** Whether the draft owed to a turn is past running again (`draftSuperseded`). */
    draftSuperseded?: (turnId: string) => boolean;
    released?: readonly { itemId?: string; reason: string }[];
    by: Actor;
    at?: Date;
  },
): Promise<void> {
  for (const released of input.released ?? []) {
    if (released.itemId && released.reason.startsWith('quote_needs_review:'))
      await resolveException(scope, {
        key: `held:quote_needs_review:${released.itemId}`,
        resolution: 'cleared',
        by: input.by,
        at: input.at,
      });
    if (released.itemId && released.reason.startsWith('tree_work_priced_by_hand'))
      await resolveException(scope, {
        key: `held:tree_work_priced_by_hand:${released.itemId}`,
        resolution: 'cleared',
        by: input.by,
        at: input.at,
      });
    if (released.itemId)
      await resolveException(scope, {
        key: exceptionKey.escalation(released.itemId),
        resolution: 'cleared',
        by: input.by,
        at: input.at,
      });
    if (released.itemId) {
      const related = await scope.tx
        .select({ key: exceptions.publicKey })
        .from(exceptions)
        .where(
          and(
            eq(exceptions.businessId, scope.businessId),
            eq(exceptions.conversationId, input.conversationId),
            isNull(exceptions.resolvedAt),
            sql`${exceptions.context}->'recovery'->>'itemId' = ${released.itemId}`,
          ),
        );
      for (const row of related)
        await resolveException(scope, {
          key: row.key,
          resolution: 'cleared',
          by: input.by,
          at: input.at,
        });
    }
  }
  for (const item of input.held) {
    if (item.reason?.startsWith('quote_needs_review:')) {
      const key = `held:quote_needs_review:${item.id}`;
      if (!(await alreadyResolved(scope, key))) {
        await raiseQuoteReview(scope, {
          subjectId: item.id,
          jobId: input.jobId,
          conversationId: input.conversationId,
          by: input.by,
          at: item.since ? new Date(item.since) : input.at,
        });
      }
      continue;
    }
    if (item.reason?.startsWith('customer_media_review:')) {
      const key = `held:customer_media_review:${item.id}`;
      if (!(await alreadyResolved(scope, key))) {
        const since = item.since ? new Date(item.since) : (input.at ?? new Date());
        const due = new Date(since.getTime() + CUSTOMER_MEDIA_REVIEW_MS);
        await raiseException(scope, {
          kind: 'held',
          key,
          reason: 'customer_media_review',
          jobId: input.jobId,
          conversationId: input.conversationId,
          by: input.by,
          at: input.at,
          urgency: 60,
          context: { reviewDueAt: due.toISOString() },
        });
        if (input.caseFileId)
          await enqueueJob(
            scope,
            {
              type: 'media.review_due',
              payload: { caseFileId: input.caseFileId, itemId: item.id },
              dedupeKey: `media.review_due:${item.id}`,
              runAt: due,
            },
            input.at,
          );
      }
      continue;
    }
    // Tree work is a price for Ben to set (rule K9), not a reply that failed to go: its own card, with the price route.
    if (item.reason?.startsWith('tree_work_priced_by_hand')) {
      await raiseException(scope, {
        kind: 'held',
        key: `held:tree_work_priced_by_hand:${item.id}`,
        reason: 'tree_work_priced_by_hand',
        jobId: input.jobId,
        conversationId: input.conversationId,
        by: input.by,
        at: item.since ? new Date(item.since) : input.at,
        context: input.caseFileId ? { treeHold: { caseFileId: input.caseFileId, itemId: item.id } } : {},
      });
      continue;
    }
    const escalations = escalationsInHold(item.reason);
    if (escalations.length && item.exception !== 'complaint' && item.exception !== 'refund') {
      // A generic held-message card raised for this item before its reason was read as an
      // escalation is replaced by the escalation's card: one card a matter, ranked as what it is.
      await resolveException(scope, {
        key: `held:communication:unresolved_hold:${item.id}`,
        resolution: 'cleared',
        keepHold: true,
        by: input.by,
        at: input.at,
      });
      const key = exceptionKey.escalation(item.id);
      if (!(await alreadyResolved(scope, key)))
        await raiseEscalation(scope, {
          jobId: input.jobId,
          conversationId: input.conversationId,
          subjectId: item.id,
          escalations,
          ...(item.turnId ? { turnId: item.turnId } : {}),
          ...(input.caseFileId ? { caseFileId: input.caseFileId } : {}),
          itemId: item.id,
          by: input.by,
          at: item.since ? new Date(item.since) : input.at,
        });
      continue;
    }
    if (item.exception !== 'complaint' && item.exception !== 'refund') {
      // STOP and non-customer listings are intentional silence, not failed customer work.
      if (
        (item.reason?.includes(OPT_OUT_HOLD) && !item.reason.startsWith('confirm_opt_out:')) ||
        item.reason?.startsWith('not_a_customer:')
      )
        continue;
      if (item.reason?.startsWith(INBOUND_EXHAUSTED_HOLD)) continue;
      const leadFailed = !!item.turnId && !!item.reason?.startsWith(LEAD_TURN_FAILED_HOLD);
      const modelFailure =
        !!item.turnId &&
        (!!input.modelFailureTurnIds?.includes(item.turnId) || (leadFailed && !!item.modelFailure));
      // A refusal no retry cures (out of credit, a bad key, a request the provider will not take) is
      // not run again: decided on the status the failure carried, never on the reason's words.
      const refusedStatus =
        leadFailed && modelFailure && item.modelFailure && !modelFailureIsTransient(item.modelFailure.status)
          ? item.modelFailure.status
          : null;
      const holdingLine = () =>
        enqueueJob(
          scope,
          {
            type: 'desk.holding_line',
            payload: { turnId: item.turnId!, failure: 'model_failure' },
            dedupeKey: `desk.holding_line:${item.turnId}`,
          },
          input.at ?? new Date(),
        );
      // A draft that did not start is run again on the same schedule while a retry can help. Ben has
      // its card at once otherwise, and the customer the holding line unless something else went. An
      // item with a card already is left alone, so no later save sends a line about an old failure.
      if (item.turnId && item.reason?.startsWith(DRAFT_START_HOLD)) {
        if (await draftCarded(scope, item.id)) continue;
        const status = item.modelFailure?.status;
        const curable = !!item.modelFailure && modelFailureIsTransient(status);
        if (
          curable &&
          input.caseFileId &&
          !input.draftSuperseded?.(item.turnId) &&
          (await scheduleDraftRetry(scope, {
            caseFileId: input.caseFileId,
            itemId: item.id,
            turnId: item.turnId,
            retries: input.draftRetries?.get(item.turnId) ?? 0,
            at: input.at ?? new Date(),
          }))
        ) {
          await holdingLine();
          continue;
        }
        await holdingLine();
        await raiseCommunicationRecovery(scope, {
          jobId: input.jobId,
          conversationId: input.conversationId,
          sourceId: item.id,
          // The turn having failed at the model once says nothing of this hold: a retry the gate stopped
          // is the gate's, and only a draft the model itself failed is a model failure.
          failureKind: item.modelFailure ? 'model_failure' : 'unresolved_hold',
          turnId: item.turnId,
          caseFileId: input.caseFileId,
          itemId: item.id,
          by: input.by,
          at: item.since ? new Date(item.since) : input.at,
        });
        if (item.modelFailure && !curable)
          await raiseDeskModelUnavailable(scope, {
            conversationId: input.conversationId,
            status: status!,
            ...(item.since ? { refusedAt: new Date(item.since) } : {}),
            by: input.by,
            at: input.at,
          });
        continue;
      }
      // A turn the model failed is run again by itself at 2, 10 and 30 minutes. While a retry is still
      // to come, Ben has no card: the customer gets the signed holding line once and engineering is
      // paged (answer 288 (5), revisiting 170). The card comes only once the retries are spent. The
      // runs are counted against the customer's turn, never the held item: each failed run holds a
      // new item, and the third run of the turn is the last whatever id it is held under.
      if (
        modelFailure &&
        leadFailed &&
        refusedStatus === null &&
        input.caseFileId &&
        (await scheduleModelRetry(scope, {
          caseFileId: input.caseFileId,
          itemId: item.id,
          turnId: item.turnId!,
          retries: Math.max(
            input.modelRetries?.get(item.turnId!) ?? 0,
            (input.modelFailureTurnIds ?? []).filter((id) => id === item.turnId).length - 1,
          ),
          at: input.at ?? new Date(),
        }))
      ) {
        await holdingLine();
        continue;
      }
      if (refusedStatus !== null) await holdingLine();
      // One card a conversation says the lead agent could not answer, not one a turn or an attempt:
      // the next turn it failed has its card when Ben has dealt with this one. Any other item held
      // on a turn the model failed keeps its own card, as before.
      // A change to the work of a quote she was sent, held for a person: the quote is hidden and
      // cannot be paid until he decides, so the card says so and ranks as a customer waiting to book,
      // never as one more held message. One card a job.
      const frozen =
        !modelFailure &&
        !!input.jobId &&
        !!item.reason?.startsWith(SCOPE_CHANGED_HOLD) &&
        (await quoteWaitsToBeBooked(scope, input.jobId));
      if (frozen && (await quoteFrozenElsewhere(scope, input.jobId!, item.id))) continue;
      if (!(modelFailure && leadFailed && (await modelFailureCardOpen(scope, input.conversationId))))
        await raiseCommunicationRecovery(scope, {
          ...(frozen ? { as: QUOTE_FROZEN } : {}),
          jobId: input.jobId,
          conversationId: input.conversationId,
          sourceId: item.id,
          failureKind: modelFailure ? 'model_failure' : 'unresolved_hold',
          turnId: item.turnId ?? undefined,
          caseFileId: input.caseFileId,
          itemId: item.id,
          by: input.by,
          at: item.since ? new Date(item.since) : input.at,
        });
      if (refusedStatus !== null)
        await raiseDeskModelUnavailable(scope, {
          conversationId: input.conversationId,
          status: refusedStatus,
          ...(item.since ? { refusedAt: new Date(item.since) } : {}),
          by: input.by,
          at: input.at,
        });
      continue;
    }
    const amount = item.exception === 'refund' && input.jobId ? poundsAsked(item.asked) : null;
    if (amount && input.jobId) {
      const key = exceptionKey.refund(item.id);
      if (await alreadyResolved(scope, key)) continue;
      await raiseRefund(scope, {
        jobId: input.jobId,
        subjectId: item.id,
        amountPence: amount,
        refundedPence: await refundedOnJob(scope, input.jobId),
        by: input.by,
        at: input.at,
      });
      continue;
    }
    const key = exceptionKey.complaint(item.id);
    if (await alreadyResolved(scope, key)) continue;
    await raiseComplaint(scope, {
      jobId: input.jobId,
      conversationId: input.conversationId,
      subjectId: item.id,
      reason: item.exception === 'refund' ? 'refund' : 'complaint',
      by: input.by,
      at: input.at,
    });
  }
}

/** An explicit price handoff can reopen a previously cleared card; routine file saves cannot. */
export async function raiseQuoteReview(
  scope: BusinessScope,
  input: ExceptionAbout & { subjectId: string; by: Actor; at?: Date },
): Promise<OpenException<'held'>> {
  return raiseException(scope, {
    ...input,
    kind: 'held',
    key: `held:quote_needs_review:${input.subjectId}`,
    reason: 'quote_needs_review',
    context: {},
  });
}

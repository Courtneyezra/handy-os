/**
 * THE ONE EXCEPTIONS QUEUE. Every lane that needs a person raises into here, and Ben's screen reads
 * what this leaves open. Resolving and reassigning close or move a row; they do not decide the
 * underlying quote or place a handyman. Those stay with the lane that owns them.
 *
 * Callers are trusted: the HTTP layer asks `can`. A pricing agent and the offer chain resolve a row
 * they raised without being a person at the desk.
 *
 * The checkout lane raises `unallocated_payment`, `paid_without_date`, and a `held` row when a
 * later quote replaces the version the customer paid for. Those helpers are the only way in.
 */
import { randomUUID } from 'node:crypto';
import {
  EXCEPTION_CONTEXT,
  EXCEPTION_REASON,
  EXCEPTION_URGENCY,
  exceptionKey,
  refundAssignee,
  type Actor,
  type ExceptionAssignee,
  type ExceptionContext,
  type ExceptionKind,
  type ExceptionResolution,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';

const { exceptions } = schema;

interface OpenExceptionOf<K extends ExceptionKind> {
  id: string;
  jobId: string;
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

export interface RaiseExceptionInput<K extends ExceptionKind = ExceptionKind> {
  jobId: string;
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

const isUniqueViolation = (error: unknown): boolean => {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ('code' in current && (current as { code: unknown }).code === '23505') return true;
    current = 'cause' in current ? (current as { cause: unknown }).cause : undefined;
  }
  return false;
};

async function findOpen(scope: BusinessScope, key: string) {
  const [row] = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, key),
        isNull(exceptions.resolvedAt),
      ),
    );
  return row ?? null;
}

const toOpen = <K extends ExceptionKind>(row: {
  id: string;
  jobId: string;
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
    kind: row.kind,
    reason: row.reason,
    urgency: row.urgency,
    assignee: row.assignee,
    key: row.publicKey,
    raisedAt: row.raisedAt,
    context: EXCEPTION_CONTEXT[row.kind].parse(row.context) as ExceptionContext<K>,
  }) as OpenException<K>;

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
  const context = EXCEPTION_CONTEXT[input.kind].parse(input.context) as ExceptionContext<K>;
  const urgency = urgencyOf(input.kind, input.urgency);
  const assignee = input.assignee ?? 'desk';
  const open = await findOpen(scope, input.key);
  if (open) return toOpen({ ...open, kind: input.kind, assignee: open.assignee });

  const [prior] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, input.key)));
  const raisedBefore = prior?.n ?? 0;
  const id = randomUUID();
  const at = input.at ?? new Date();
  try {
    await scope.tx.insert(exceptions).values({
      id,
      businessId: scope.businessId,
      jobId: input.jobId,
      kind: input.kind,
      reason: input.reason,
      urgency,
      context,
      publicKey: input.key,
      raisedAt: at,
      raisedBy: input.by,
      assignee,
    });
    await appendEvent(scope, {
      type: 'exception.raised',
      actor: input.by,
      subjectId: id,
      payload: { jobId: input.jobId, kind: input.kind, reason: input.reason, urgency, assignee },
      idempotencyKey:
        raisedBefore === 0
          ? `exception.raised:${input.key}`
          : `exception.raised:${input.key}:${raisedBefore}`,
      occurredAt: at,
      jobId: input.jobId,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const won = await findOpen(scope, input.key);
    if (won) return toOpen({ ...won, kind: input.kind, assignee: won.assignee });
    throw error;
  }
  return {
    id,
    jobId: input.jobId,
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
  input: { key: string; resolution: ExceptionResolution; by: Actor; at?: Date },
): Promise<OpenException | null> {
  const open = await findOpen(scope, input.key);
  if (!open) return null;
  const at = input.at ?? new Date();
  await scope.tx
    .update(exceptions)
    .set({ resolvedAt: at, resolvedBy: input.by, resolution: input.resolution })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.resolved',
    actor: input.by,
    subjectId: open.id,
    payload: { resolution: input.resolution },
    idempotencyKey: `exception.resolved:${open.id}`,
    occurredAt: at,
    jobId: open.jobId,
  });
  return toOpen(open);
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
  await scope.tx
    .update(exceptions)
    .set({ assignee: input.to })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, open.id)));
  await appendEvent(scope, {
    type: 'exception.reassigned',
    actor: input.by,
    subjectId: open.id,
    payload: { from: open.assignee, to: input.to },
    idempotencyKey: `exception.reassigned:${open.id}:${open.assignee}:${input.to}`,
    occurredAt: at,
    jobId: open.jobId,
  });
  return toOpen({ ...open, assignee: input.to });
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

export const raiseUnassigned = (
  scope: BusinessScope,
  input: { jobId: string; reason: 'offers_ran_out' | 'nobody_to_offer'; by: Actor; at?: Date },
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
    bandPercent: number;
    /** A breach word (`time_outside_band`). Defaults to `outside_envelope`. */
    reason?: string;
    by: Actor;
    at?: Date;
  },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'outside_guardrails',
    reason: input.reason ?? 'outside_envelope',
    context: {
      versionId: input.versionId,
      handymanPartyId: input.handymanPartyId,
      estimatedMinutes: input.estimatedMinutes,
      proposedMinutes: input.proposedMinutes,
      bandPercent: input.bandPercent,
    },
    key: exceptionKey.outsideGuardrails(input.versionId),
    by: input.by,
    at: input.at,
  });

export const raiseComplaint = (
  scope: BusinessScope,
  input: { jobId: string; subjectId: string; reason?: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'complaint',
    reason: input.reason ?? 'complaint',
    context: {},
    key: exceptionKey.complaint(input.subjectId),
    by: input.by,
    at: input.at,
  });

/** A refund. Above £250 the assignee is the founder; Ben sees it and does not decide it. */
export const raiseRefund = (
  scope: BusinessScope,
  input: { jobId: string; subjectId: string; amountPence: number; reason?: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'refund',
    reason: input.reason ?? 'refund',
    context: { amountPence: input.amountPence },
    key: exceptionKey.refund(input.subjectId),
    assignee: refundAssignee(input.amountPence),
    by: input.by,
    at: input.at,
  });

/** Money received and not yet on a job. The checkout lane calls this when a payment books nothing. */
export const raiseUnallocatedPayment = (
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; amountPence: number; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'unallocated_payment',
    reason: 'unallocated_payment',
    context: { amountPence: input.amountPence, paymentKey: input.paymentKey },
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

export const raiseReceiptToCheck = (
  scope: BusinessScope,
  input: { jobId: string; documentId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'receipt_to_check',
    reason: 'receipt',
    context: { documentId: input.documentId },
    key: exceptionKey.receiptToCheck(input.documentId),
    by: input.by,
    at: input.at,
  });

export const raiseMessageUnsent = (
  scope: BusinessScope,
  input: { jobId: string; key: string; refusal: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'message_unsent',
    reason: 'message_unsent',
    context: { refusal: input.refusal },
    key: exceptionKey.messageUnsent(input.key),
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

export const raiseCallToReconcile = (
  scope: BusinessScope,
  input: { jobId: string; callId: string; by: Actor; at?: Date },
) =>
  raiseException(scope, {
    jobId: input.jobId,
    kind: 'call_to_reconcile',
    reason: 'call_to_reconcile',
    context: { callId: input.callId },
    key: exceptionKey.callToReconcile(input.callId),
    by: input.by,
    at: input.at,
  });

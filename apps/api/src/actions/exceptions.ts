/**
 * What Ben does with one exception: resolve it, hand it to the founder or take it back, or place
 * an unassigned job. He also opens a complaint or a refund from the job. The quote decision and the
 * assignment stay with the packages that own them. This file only chooses which, and says no when
 * the person may not. A refund goes back through the payment provider only when someone allowed to
 * decide closes it as refunded, and is posted and closed only once the provider confirms it. Ben's
 * £250 is for all the refunds he chooses to give on a job together: one that would take the job past
 * it is the founder's. A refund the Handy Guarantee owes because the desk cancelled the job is
 * outside it. Every refund carries a closed reason word (`REFUND_REASONS`), recorded on the card
 * when it is raised and on the event that closes it as refunded. A reply the autonomy ladder held
 * for a person is sent through the gate in their name when they approve it, and only then closed;
 * declined, it never goes. A quote drafted and never sent is sent or closed on his word alone, and
 * its card stays until its link has gone or he closes it.
 */
import { randomUUID } from 'node:crypto';
import type {
  CompletionAction,
  CompletionActionResult,
  ExceptionActionResult,
  ExceptionAssignee,
  ExceptionResolution,
  RefundReason,
} from '@handy-os/contracts';
import {
  type FoundWorkPriceRequest,
  EXCEPTION_REASON,
  isNoteItem,
  isUuid,
  partyActor,
  REFUND_PARTIAL,
  refundAssignee,
} from '@handy-os/contracts';
import {
  DuplicateEventError,
  refundsPaused,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  closeAsSpam,
  noteRefundFailed,
  openException,
  raiseComplaint,
  raiseRefund,
  reassignException,
  isRefundReason,
  REFUND_PENDING,
  lockedRefundCard,
  pastRefundAttemptKeys,
  prepareRefundAttempt,
  refundAttemptKey,
  refundedOnJob,
  refundOut,
  refundOutstandingOnJob,
  refundRefused,
  resolveException,
  resolveCommunicationRecovery,
  readProposedSend,
  readRefundLimit,
  type OpenException,
} from '@handy-os/desk';
import { can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import {
  assertRefundable,
  MoneyRuleError,
  paidAndNotRefunded,
  refundCustomer,
  refundOnce,
  settlePartialRefund,
  type PaymentProvider,
} from '@handy-os/money';
import { SlotUnavailableError } from '@handy-os/scheduling';
import { and, eq, isNotNull } from 'drizzle-orm';
import {
  declineFoundWork,
  priceFoundWork,
  approveUnsentQuote,
  askToPutRight,
  assignByOperator,
  closeUnallocatedRefunded,
  closeUnsentQuote,
  decideHeldExtraWork,
  JobAlreadyAssignedError,
  JobCommandError,
  JobNotOpenError,
  instantPageWhen,
  noteUndeliverable,
  isTreeJob,
  putBackOnFeed,
  raiseIfNothingToBook,
  refuseUncheckedGasCard,
  askRefundDraws,
  heldPayment,
  heldPaymentsBeingRefunded,
  returnHeldPayment,
  revalidateCustomerCompletion,
  type ObjectStore,
  type ExtraWorkNotices,
} from '@handy-os/orchestration';
import { sendProposedReply, type GateDeps } from '@handy-os/comms';
import {
  decideHeldQuote,
  deliverApprovedQuote,
  deliverQuoteNow,
  type QuoteMessageComposer,
  loadQuoteVersion,
  QuoteEconomicsError,
  QuoteEditRejectedError,
  releaseHeldPrice,
  reviseHeldPrice,
  QuoteVersionNotFoundError,
  sendQuoteLinkAgain,
  StaleQuoteScopeError,
  StaleQuoteVersionError,
} from '@handy-os/quoting';

/** A refusal the route turns into a status. Anything else is a fault. */
export class DeskActionError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 502 | 503,
    readonly code:
      | 'pricing_required'
      | 'bad_request'
      | 'stale'
      | 'forbidden'
      | 'not_found'
      | 'notices_not_configured'
      | 'payments_not_configured'
      | 'delivery_not_configured'
      | 'refund_failed'
      | 'refunds_paused'
      | 'send_failed',
    /** Why an approved held reply did not go (`HeldReplyRefusal`). */
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'DeskActionError';
  }
}

const badRequest = (error: unknown): DeskActionError | null => {
  if (
    error instanceof StaleQuoteVersionError ||
    error instanceof StaleQuoteScopeError ||
    error instanceof QuoteEditRejectedError ||
    error instanceof QuoteEconomicsError ||
    error instanceof JobNotOpenError ||
    error instanceof JobAlreadyAssignedError ||
    // A booked job is placed with its day: this handyman's diary cannot take it there.
    error instanceof SlotUnavailableError ||
    error instanceof TypeError
  )
    return new DeskActionError(400, 'bad_request');
  if (error instanceof QuoteVersionNotFoundError) return new DeskActionError(404, 'not_found');
  if (error instanceof JobCommandError) {
    if (error.code === 'not_found') return new DeskActionError(404, 'not_found');
    if (error.code === 'notices_not_configured') return new DeskActionError(503, 'notices_not_configured');
    return new DeskActionError(400, 'bad_request');
  }
  if (error instanceof PermissionDeniedError) return new DeskActionError(403, 'forbidden');
  if (error instanceof MoneyRuleError || error instanceof DuplicateEventError)
    return new DeskActionError(400, 'bad_request');
  if (error instanceof DeskActionError) return error;
  return null;
};

const jobOnRecord = async (scope: BusinessScope, jobId: string) => {
  if (!isUuid(jobId)) return false;
  const [job] = await scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
    .limit(1);
  return Boolean(job);
};

// Narrowed by reason too, so where it is false the other held cards keep their type.
const isHeldPrice = (open: OpenException): open is OpenException<'held'> & { reason: 'quote_review' } =>
  open.kind === 'held' && open.reason === 'quote_review';

/** The version a held-price card asks about, refused where the approver saw another. */
function heldVersionOf(open: OpenException<'held'>, seen: string | undefined): string {
  const held = open.context.review?.quoteVersionId;
  if (!held || !seen) throw new DeskActionError(400, 'bad_request');
  if (held !== seen) throw new DeskActionError(409, 'stale');
  return held;
}

/**
 * The operator prices extra work a handyman described, and it goes to the customer. Once a price has
 * been sent, Handy's through the handyman included, the card is stale.
 */
export async function priceFoundWorkCard(
  db: Database,
  principal: Principal,
  exceptionId: string,
  input: FoundWorkPriceRequest,
  notices: ExtraWorkNotices | null,
): Promise<{ versionId: string; pricePence: number }> {
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (open?.kind !== 'found_work') throw new DeskActionError(404, 'not_found');
  try {
    const priced = await priceFoundWork(
      db,
      principal,
      {
        extraWorkId: open.context.extraWorkId,
        byPartyId: principal.partyId,
        lines: input.lines,
        ...(input.removeLineKeys ? { removeLineKeys: input.removeLineKeys } : {}),
      },
      notices,
    );
    return { versionId: priced.versionId, pricePence: priced.pricePence };
  } catch (error) {
    if (error instanceof JobCommandError && error.code === 'out_of_order')
      throw new DeskActionError(409, 'stale');
    const mapped = badRequest(error);
    if (mapped) throw mapped;
    throw error;
  }
}

/** Change the lines of a price held for a check. The new price waits on the same job's card. */
export async function changeHeldPrice(
  db: Database,
  principal: Principal,
  exceptionId: string,
  input: { versionId: string; lines: unknown[] },
  now: Date,
): Promise<{ versionId: string; totalPence: number }> {
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (!open || !isHeldPrice(open)) throw new DeskActionError(404, 'not_found');
  if (open.assignee === 'founder' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  const versionId = heldVersionOf(open, input.versionId);
  try {
    const written = await reviseHeldPrice(
      db,
      principal,
      { versionId, byPartyId: principal.partyId, edit: { lines: input.lines } },
      now,
    );
    return { versionId: written.versionId, totalPence: written.totalPence };
  } catch (error) {
    const mapped = badRequest(error);
    if (mapped) throw mapped;
    throw error;
  }
}

/**
 * Close an open exception. A quote outside its guardrails is decided by the price writer, and once
 * approved its link is sent to the customer through `delivery`; with none, nothing is sent. Extra work
 * found on site is decided as extra work: approved, it is put to the customer with their quote link,
 * which needs `notices`; it never replaces the standing quote on Ben's word alone.
 */
export async function resolveDeskException(
  db: Database,
  principal: Principal,
  exceptionId: string,
  resolution: ExceptionResolution | 'confirm_opt_out' | 'decline_opt_out',
  now: Date,
  note?: string,
  notices?: ExtraWorkNotices | null,
  delivery?: (GateDeps & { publicSiteOrigin?: string; compose?: QuoteMessageComposer }) | null,
  amountPence?: number,
  payments?: PaymentProvider | null,
  refundReason?: RefundReason,
  /** The approver's own wording of a reply the autonomy ladder held: it goes instead of the agent's. */
  editedBody?: string,
  /** Closing a held question or an escalation: the note is Ben's answer and the desk replies with it. */
  reply?: boolean,
  /** The held price the approver saw, on a `quote_review` card. */
  versionId?: string,
): Promise<ExceptionActionResult> {
  if (
    (resolution === 'confirm_opt_out' || resolution === 'decline_opt_out') &&
    !can(principal, 'approvals.decide')
  )
    throw new DeskActionError(403, 'forbidden');
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (!open) {
    if (resolution === 'confirm_opt_out' || resolution === 'decline_opt_out') {
      const prior = await withBusiness(db, principal, (scope) =>
        scope.tx
          .select({ payload: schema.events.payload })
          .from(schema.events)
          .innerJoin(
            schema.exceptions,
            and(
              eq(schema.exceptions.businessId, schema.events.businessId),
              eq(schema.exceptions.id, schema.events.subjectId),
            ),
          )
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.exceptions.publicKey, exceptionId),
              eq(schema.events.type, 'exception.resolved'),
            ),
          ),
      );
      if (
        prior.some(
          (row) => (row.payload as { communicationDecision?: string }).communicationDecision === resolution,
        )
      )
        return { id: exceptionId, outcome: 'resolved' };
    }
    throw new DeskActionError(404, 'not_found');
  }
  if (open.assignee === 'founder' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  if (open.kind === 'unassigned' && resolution === 'assigned') throw new DeskActionError(400, 'bad_request');
  // Closed by hand, the failed check would still hold the invoice with no card to say so: it ends
  // through its own steps (`actOnCompletionCard`) or when the check passes.
  if (open.kind === 'held' && open.reason === 'completion_validation_failed')
    throw new DeskActionError(400, 'bad_request');
  if (open.kind === 'held' && open.context.recovery) {
    const decision =
      resolution === 'confirm_opt_out' || resolution === 'decline_opt_out' ? resolution : undefined;
    if (!decision && resolution !== 'cleared' && resolution !== 'approved' && resolution !== 'declined')
      throw new DeskActionError(400, 'bad_request');
    const proposed =
      resolution === 'approved'
        ? await withBusiness(db, principal, (scope) => readProposedSend(scope, open))
        : null;
    // Only a held reply takes the approver's wording, and only its approval needs no note: Ben
    // approves every reply in approval mode, and the words that went are the record.
    if (editedBody !== undefined && (!proposed || proposed.proposal.template))
      throw new DeskActionError(400, 'bad_request');
    if (!proposed && !note?.trim()) throw new DeskActionError(400, 'bad_request');
    if (proposed) {
      if (!delivery) throw new DeskActionError(503, 'delivery_not_configured');
      const sent = await sendProposedReply(
        db,
        principal,
        {
          row: open,
          by: partyActor(principal.partyId),
          note: note?.trim() || (editedBody ? 'Approved with changes' : 'Approved as written'),
          at: now,
          ...(editedBody ? { editedBody } : {}),
        },
        { providers: delivery.providers, now: delivery.now ?? (() => now) },
      ).catch((error: unknown) => {
        const mapped = badRequest(error);
        if (mapped) throw mapped;
        throw error;
      });
      if (sent?.outcome !== 'sent') throw new DeskActionError(502, 'send_failed', sent?.why);
      return { id: exceptionId, outcome: 'resolved' };
    }
    const closed = await withBusiness(db, principal, (scope) =>
      resolveCommunicationRecovery(scope, {
        row: open,
        ...(decision
          ? { decision }
          : { resolution: resolution === 'approved' || resolution === 'declined' ? resolution : 'cleared' }),
        by: partyActor(principal.partyId),
        note: note ?? '',
        at: now,
        ...(reply ? { reply: true } : {}),
      }),
    ).catch((error: unknown) => {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    });
    if (!closed) throw new DeskActionError(404, 'not_found');
    return { id: exceptionId, outcome: 'resolved' };
  }
  if (resolution === 'confirm_opt_out' || resolution === 'decline_opt_out')
    throw new DeskActionError(400, 'bad_request');
  if (open.kind === 'held' && open.reason === 'quote_not_sent') {
    const versionId = open.context.unsentQuote?.versionId;
    if (!versionId || (resolution !== 'sent' && resolution !== 'declined'))
      throw new DeskActionError(400, 'bad_request');
    try {
      return await decideUnsentQuote(db, principal, open.key, versionId, resolution, now, delivery);
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
  if (isHeldPrice(open) && resolution === 'approved') {
    const held = heldVersionOf(open, versionId);
    try {
      await releaseHeldPrice(
        db,
        principal,
        { versionId: held, byPartyId: principal.partyId },
        now,
        async (scope, jobId) => {
          await raiseIfNothingToBook(scope, jobId, now);
        },
      );
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'resolved' };
  }
  // Approving a held price sends it. Closed any other way, its draft would have no card to send it from.
  if (isHeldPrice(open)) throw new DeskActionError(400, 'bad_request');
  // A note asks nothing of Ben, so Got it closes it with nothing to write.
  const { recovery, turnId } = open.context as { recovery?: unknown; turnId?: unknown };
  if (
    open.kind === 'held' &&
    !note &&
    !isNoteItem({ kind: open.kind, reason: open.reason, recovery, turnId })
  )
    throw new DeskActionError(400, 'bad_request');
  if (open.kind === 'complaint' && !note?.trim()) throw new DeskActionError(400, 'bad_request');
  if (open.kind === 'found_work') {
    // Pricing it is its own route (`priceFoundWorkCard`): here it can only be turned down.
    if (resolution !== 'declined') throw new DeskActionError(400, 'bad_request');
    try {
      await declineFoundWork(db, principal, {
        extraWorkId: open.context.extraWorkId,
        byPartyId: principal.partyId,
      });
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'resolved' };
  }
  if (open.kind === 'outside_guardrails') {
    if (resolution !== 'approved' && resolution !== 'declined') throw new DeskActionError(400, 'bad_request');
    const decision = resolution === 'approved' ? 'approve' : 'decline';
    try {
      const held = await withBusiness(db, principal, (scope) =>
        loadQuoteVersion(scope, open.context.versionId),
      );
      if ((held?.pricing as { extraWork?: unknown } | undefined)?.extraWork === true)
        await decideHeldExtraWork(
          db,
          principal,
          {
            jobId: held!.jobId,
            byPartyId: principal.partyId,
            decision,
            quoteVersionId: open.context.versionId,
          },
          notices,
        );
      else {
        const decided = await decideHeldQuote(db, principal, {
          versionId: open.context.versionId,
          byPartyId: principal.partyId,
          decision,
        });
        if (decided.status === 'approved' && delivery)
          await deliverApprovedQuote(db, principal, {
            providers: delivery.providers,
            publicSiteOrigin: delivery.publicSiteOrigin,
            now: delivery.now?.() ?? now,
            quoteId: decided.quoteId,
            versionId: decided.versionId,
            jobId: decided.jobId,
            ...(delivery.compose ? { compose: delivery.compose } : {}),
            pageStart: instantPageWhen,
          });
      }
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'resolved' };
  }
  const by = partyActor(principal.partyId);
  // A refund the provider may still confirm, and one the Handy Guarantee owes because we cancelled,
  // close only as refunded, or, once the provider refused the whole of the refund out, as handled another
  // way: `cleared`, which sends nothing (checked under the job's lock below).
  if (
    (open.kind === 'complaint' || open.kind === 'refund') &&
    (open.context.pendingPence !== undefined || (open.kind === 'refund' && open.context.guarantee)) &&
    resolution !== 'refunded' &&
    resolution !== 'cleared'
  )
    throw new DeskActionError(400, 'bad_request');
  if ((open.kind === 'complaint' || open.kind === 'refund') && resolution === 'refunded') {
    const amount = open.kind === 'refund' ? open.context.amountPence : amountPence;
    if (!open.jobId || amount === undefined) throw new DeskActionError(400, 'bad_request');
    // Every refund carries why it was given (PRD 26): the one Ben names, or else the card's own (a
    // complaint's is the complaint; a refund card was raised with one).
    const reason: RefundReason =
      refundReason ??
      (open.kind === 'complaint'
        ? 'complaint'
        : isRefundReason(open.reason)
          ? open.reason
          : 'customer_request');
    try {
      const done = await refundThroughProvider(db, principal, open, open.jobId, amount, {
        now,
        note,
        payments,
        reason,
      });
      return {
        id: done.id,
        outcome: done.outcome,
        ...(done.heldPayment ? { heldPayment: done.heldPayment } : {}),
      };
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
  // Whether the job's refunds drew on the held payment a refund card would give back, asked of the
  // provider before the transaction that closes it.
  const draws =
    open.kind === 'refund' && open.context.heldPaymentKey && open.jobId
      ? await askRefundDraws(db, principal, payments, {
          jobId: open.jobId,
          paymentKey: open.context.heldPaymentKey,
        })
      : undefined;
  const closed = await withBusiness(db, principal, async (scope) => {
    // A refund asked of the provider that it did not make stays out under its key, which this release
    // never moves, so its card closes as refunded; or, once the provider refused the whole of it
    // (`refundRefused`) and Ben has refunded it another way, as `cleared`, which sends nothing and records
    // no money, so the job's other refunds wait until that refund is reconciled
    // (`refundOutstandingOnJob`). Like a refund, that close pauses for an update. A guarantee refund with
    // none out closes only as refunded. Read under the job's lock a refund on it takes, the card is as it
    // is now.
    let handledAnotherWay = false;
    if ((open.kind === 'complaint' || open.kind === 'refund') && open.jobId) {
      const out = await refundOutstandingOnJob(scope, { jobId: open.jobId, on: open.id });
      const card = out
        ? await lockedRefundCard(scope, { jobId: open.jobId, key: open.key, id: open.id })
        : null;
      if (out && !(resolution === 'cleared' && card && (await refundRefused(scope, card))))
        throw new DeskActionError(400, 'bad_request');
      if (!out && open.kind === 'refund' && open.context.guarantee)
        throw new DeskActionError(400, 'bad_request');
      if (out && (await refundsPaused(scope))) throw new DeskActionError(503, 'refunds_paused');
      handledAnotherWay = !!out;
    }
    const card = await resolveException(scope, {
      key: exceptionId,
      ...(open.kind === 'complaint' || open.kind === 'refund' ? { id: open.id } : {}),
      resolution,
      by,
      at: now,
      note,
      ...(reply ? { reply: true } : {}),
    });
    if (card && open.kind === 'held' && open.reason === 'gas_card_check' && open.context.gasCardId)
      await refuseUncheckedGasCard(scope, { cardId: open.context.gasCardId, by }, now);
    if (!card) return null;
    // The held payment this refund would have given back is still held when it is not refunded. One
    // refunded another way is not: it waits, held in the books, until that refund is reconciled.
    if (open.kind === 'refund' && open.context.heldPaymentKey && open.jobId && !handledAnotherWay) {
      const back = await returnHeldPayment(
        scope,
        {
          jobId: open.jobId,
          paymentKey: open.context.heldPaymentKey,
          amountPence: open.context.amountPence,
          by,
          ...(draws ? { draws } : {}),
        },
        now,
      );
      return { heldPayment: back ? ('held' as const) : ('gone' as const) };
    }
    return {};
  }).catch((error: unknown) => {
    const mapped = badRequest(error);
    if (mapped) throw mapped;
    throw error;
  });
  if (!closed) throw new DeskActionError(404, 'not_found');
  return { id: exceptionId, outcome: 'resolved', ...closed };
}

/** Ben calls a card's sender spam (`closeAsSpam` in @handy-os/desk says which cards allow it). */
export async function closeExceptionAsSpam(
  db: Database,
  principal: Principal,
  exceptionId: string,
  now: Date,
): Promise<ExceptionActionResult> {
  return withBusiness(db, principal, async (scope) => {
    const open = await openException(scope, exceptionId);
    if (!open) throw new DeskActionError(404, 'not_found');
    if (open.assignee === 'founder' && !can(principal, 'business.manage'))
      throw new DeskActionError(403, 'forbidden');
    if (
      open.kind !== 'held' ||
      !(await closeAsSpam(scope, { row: open, by: partyActor(principal.partyId), at: now }))
    )
      throw new DeskActionError(400, 'bad_request');
    return { id: exceptionId, outcome: 'resolved' };
  });
}

/**
 * Ben's steps on a failed completion check. None closes the card on his word alone: asking the
 * handyman closes it with the invoice still held, checking again closes it only if the check passes,
 * and a refund leaves it standing and the invoice as it was.
 */
export async function actOnCompletionCard(
  db: Database,
  principal: Principal,
  exceptionId: string,
  body: CompletionAction,
  now: Date,
  { evidence, payments }: { evidence: ObjectStore; payments: PaymentProvider | null },
): Promise<CompletionActionResult> {
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (!open) throw new DeskActionError(404, 'not_found');
  if (open.kind !== 'held' || open.reason !== 'completion_validation_failed' || !open.jobId)
    throw new DeskActionError(400, 'bad_request');
  if (open.assignee === 'founder' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  const jobId = open.jobId;
  try {
    if (body.action === 'ask_handyman') {
      await askToPutRight(
        db,
        principal,
        { jobId, ...(body.contractorPartyId ? { contractorPartyId: body.contractorPartyId } : {}) },
        now,
      );
      return { outcome: 'asked' };
    }
    if (body.action === 'check') {
      const checked = await revalidateCustomerCompletion(db, principal, jobId, evidence);
      if (!checked) throw new DeskActionError(400, 'bad_request');
      return { outcome: 'checked', failures: checked.failures };
    }
    if (!payments) throw new DeskActionError(503, 'payments_not_configured');
    // Asked first, so a sum the job never received leaves no refund card holding the invoice.
    await withBusiness(db, principal, (scope) => assertRefundable(scope, jobId, body.amountPence));
    const raised = await raiseJobRefund(db, principal, jobId, body.amountPence, now, body.reason);
    if (raised.assignee === 'founder' && !can(principal, 'business.manage'))
      return { outcome: 'with_founder' };
    const refunded = await resolveDeskException(
      db,
      principal,
      raised.id,
      'refunded',
      now,
      undefined,
      null,
      null,
      undefined,
      payments,
      body.reason,
    );
    return { outcome: refunded.outcome === 'reassigned' ? 'with_founder' : 'refunded' };
  } catch (error) {
    const mapped = badRequest(error);
    if (mapped) throw mapped;
    throw error;
  }
}

/**
 * Ben sends or closes a quote that was never sent. Sent: the version is approved and its link goes at
 * once. A link that does not go leaves the card open to be pressed again, until every keyed try a
 * press can make has been used; then it can only be closed.
 */
async function decideUnsentQuote(
  db: Database,
  principal: Principal,
  key: string,
  versionId: string,
  decision: 'sent' | 'declined',
  now: Date,
  delivery?: (GateDeps & { publicSiteOrigin?: string; compose?: QuoteMessageComposer }) | null,
): Promise<ExceptionActionResult> {
  const input = { versionId, byPartyId: principal.partyId };
  if (decision === 'declined') {
    if ((await closeUnsentQuote(db, principal, input, now)) === 'gone')
      throw new DeskActionError(400, 'bad_request');
    return { id: key, outcome: 'resolved' };
  }
  if (!delivery) throw new DeskActionError(503, 'delivery_not_configured');
  const approved = await approveUnsentQuote(db, principal, input, now);
  if (approved.outcome === 'refused') throw new DeskActionError(400, 'bad_request');
  const link = {
    providers: delivery.providers,
    publicSiteOrigin: delivery.publicSiteOrigin,
    now: delivery.now?.() ?? now,
    quoteId: approved.quoteId,
    versionId: approved.versionId,
    jobId: approved.jobId,
    ...(delivery.compose ? { compose: delivery.compose } : {}),
    pageStart: instantPageWhen,
    pressed: true,
  };
  // A used key answers from the record, refusals included, so a later press makes a fresh try: what
  // refused the last one (an opt-out, a person holding the conversation) may have gone since.
  const outcome = approved.retry
    ? (await sendQuoteLinkAgain(db, principal, link)).outcome
    : (await deliverQuoteNow(db, principal, link)).outcome;
  if (outcome === 'exhausted') await noteUndeliverable(db, principal, input, now);
  if (outcome !== 'sent') throw new DeskActionError(502, 'send_failed');
  await withBusiness(db, principal, (scope) =>
    resolveException(scope, { key, resolution: 'sent', by: partyActor(principal.partyId), at: now }),
  );
  return { id: key, outcome: 'resolved' };
}

/** The job's payments at this provider: each it recorded, and each checkout held unallocated on it. */
async function paymentsOfJob(scope: BusinessScope, jobId: string, provider: string) {
  const recorded = await scope.tx
    .select({ reference: schema.payments.providerReference })
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.businessId, scope.businessId),
        eq(schema.payments.jobId, jobId),
        eq(schema.payments.provider, provider),
      ),
    );
  const unallocated = await scope.tx
    .select({ id: schema.checkouts.id, reference: schema.checkouts.providerReference })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.provider, provider),
        isNotNull(schema.checkouts.unallocatedEntryId),
      ),
    );
  return { recorded, unallocated };
}

/**
 * Close a complaint or a refund card as refunded. A refund Ben chooses to give that takes the job
 * past £250 (with what it has had back already), when he is not the founder: a refund card moves to
 * the founder, and a complaint becomes a refund card of the founder's. A guarantee refund, for a job
 * the desk cancelled, has no limit: it asks for what is left of what was paid when it is tried, and
 * closes as cleared when nothing is. A refund of one held payment (`heldPaymentKey`) asks the
 * provider for that payment alone and is posted from what the job holds unallocated, never from what
 * it sold. Otherwise the provider is asked; only its confirmation is posted
 * to the ledger and closes the card. A refusal, or one still pending or whose answer never came,
 * stays out on the card under the same key, with Ben, its reason the refusal's only when that is of
 * the whole refund; a retry asks after the same refund, from the payments its claim names, and never
 * under a new key. Ben closes such a card as handled another way (`cleared`, in
 * `resolveDeskException`), which sends nothing. Nothing is sent under a later key a release
 * from before this one moved the card to while a key before it holds a part made or not yet settled on
 * any payment the job holds: the card keeps the refund pending. One a release from before the claim
 * recorded is not asked after here. While another card's refund on the job is out unsettled, none is
 * tried and the card says why. A guarantee refund the provider made only in part, and will make no more
 * of, has what went back posted, and the rest is asked for once, as a new refund of what is left
 * (`settlePartialRefund`). `refundedPence` is what the provider confirmed it gave back now.
 */
export async function refundThroughProvider(
  db: Database,
  principal: Principal,
  open: OpenException<'complaint' | 'refund'>,
  jobId: string,
  amountPence: number,
  {
    now,
    note,
    payments,
    reason,
  }: { now: Date; note?: string; payments?: PaymentProvider | null; reason: RefundReason },
): Promise<ExceptionActionResult & { refundedPence: number }> {
  const by = partyActor(principal.partyId);
  // Whether the job's refunds drew on the held payment this card gives back, asked of the provider
  // before the transaction.
  const heldKey = open.kind === 'refund' ? open.context.heldPaymentKey : undefined;
  const draws = heldKey
    ? await askRefundDraws(db, principal, payments, { jobId, paymentKey: heldKey })
    : undefined;
  const step:
    | { outcome: 'resolved' | 'reassigned'; heldPayment?: 'held' | 'gone' }
    | { outstanding: true }
    | { unnamed: true }
    | { attempt: string; pastKeys: string[]; paymentReferences: string[]; amountPence: number } =
    await withBusiness(db, principal, async (scope) => {
      // The card as it is now: another session may have asked the provider for a refund on it since.
      const card = await lockedRefundCard(scope, { jobId, key: open.key, id: open.id });
      if (!card) throw new DeskActionError(404, 'not_found');
      // Refunds pause for an update: the press writes nothing, and the database refuses any send meanwhile.
      if (await refundsPaused(scope)) throw new DeskActionError(503, 'refunds_paused');
      const asked = card.kind === 'refund' ? card.context.amountPence : amountPence;
      // A retry of a refund out with the provider asks after that same refund, for its amount: another
      // amount, or a hand-over to the founder, could leave that refund out and uncounted.
      const out = await refundOut(scope, card);
      if (out?.amountPence !== undefined && out.amountPence !== asked)
        throw new DeskActionError(400, 'bad_request');
      const waits = out ? false : await refundOutstandingOnJob(scope, { jobId, besides: card.id });
      if (waits) {
        await noteRefundFailed(scope, {
          key: card.key,
          reason: waits,
          amountPence: asked,
          by,
          at: now,
        });
        return { outstanding: true as const };
      }
      const guarantee = card.kind === 'refund' && card.context.guarantee === true;
      const heldPaymentKey = card.kind === 'refund' ? card.context.heldPaymentKey : undefined;
      const held = heldPaymentKey
        ? await heldPayment(scope, { jobId, paymentKey: heldPaymentKey, ...(draws ? { draws } : {}) })
        : null;
      // A guarantee refund gives back what is left when it is tried, so money an earlier refund returned
      // is not asked for twice; a retry of an attempt not yet answered keeps that attempt's amount.
      const amount = guarantee && !out ? await paidAndNotRefunded(scope, jobId) : asked;
      // A held payment goes back only from what the job still holds of it. Less held means some of it
      // went back another way, and one the provider cannot say another refund left alone may have too:
      // the card clears, and what is still held goes back to Ben on its money card.
      if (heldPaymentKey && held && !out && (!held.refundable || held.heldPence < amount)) {
        const cleared = await resolveException(scope, {
          key: open.key,
          id: card.id,
          resolution: 'cleared',
          by,
          at: now,
          note:
            note ??
            (held.heldPence < amount
              ? 'That payment is no longer all held: some of it went back another way.'
              : 'Whether another refund on the job drew on that payment could not be read, so it stays held.'),
        });
        if (!cleared) throw new DeskActionError(404, 'not_found');
        const back = await returnHeldPayment(
          scope,
          { jobId, paymentKey: heldPaymentKey, amountPence: amount, by, ...(draws ? { draws } : {}) },
          now,
        );
        return { outcome: 'resolved' as const, heldPayment: back ? ('held' as const) : ('gone' as const) };
      }
      if (guarantee && !amount) {
        const cleared = await resolveException(scope, {
          key: open.key,
          id: card.id,
          resolution: 'cleared',
          by,
          at: now,
          note: note ?? 'Nothing is left to refund: what was paid has been refunded already.',
        });
        if (!cleared) throw new DeskActionError(404, 'not_found');
        await closeUnallocatedRefunded(scope, { jobId, by }, now);
        return { outcome: 'resolved' as const };
      }
      const refunded = await refundedOnJob(scope, jobId);
      const overLimit =
        !guarantee &&
        !can(principal, 'business.manage') &&
        refundAssignee(amount, refunded, await readRefundLimit(scope)) === 'founder';
      // A refund out with the provider is asked after again, not handed over, which would leave it
      // uncounted. One whose attempt never kept its amount names none that passed the limit, so a press
      // past the limit is not sent under it.
      if (overLimit && out && out.amountPence === undefined) throw new DeskActionError(400, 'bad_request');
      if (overLimit && !out) {
        if (card.kind === 'refund') {
          await reassignException(scope, { key: open.key, to: 'founder', by, at: now });
          return { outcome: 'reassigned' as const };
        }
        await raiseRefund(scope, {
          jobId,
          subjectId: randomUUID(),
          amountPence: asked,
          refundedPence: refunded,
          reason,
          by,
          at: now,
        });
        const cleared = await resolveException(scope, {
          key: open.key,
          id: card.id,
          resolution: 'cleared',
          by,
          at: now,
          note,
        });
        if (!cleared) throw new DeskActionError(404, 'not_found');
        return { outcome: 'resolved' as const };
      }
      if (!payments) throw new DeskActionError(503, 'payments_not_configured');
      await assertRefundable(scope, jobId, amount);
      const { recorded, unallocated } = await paymentsOfJob(scope, jobId, payments.name);
      // A held payment goes back to that payment alone, never to another the job was paid with; and a
      // refund Ben chooses leaves alone a held payment another card is giving back.
      const reserved = guarantee || held ? new Set<string>() : await heldPaymentsBeingRefunded(scope, jobId);
      const from: { reference: string | null }[] = held
        ? [{ reference: held.reference }]
        : [...recorded, ...unallocated.filter((row) => !reserved.has(row.id))];
      if (held && !held.reference) throw new DeskActionError(400, 'bad_request');
      // An attempt a release from before the refund claim recorded names no payments. That release asks
      // it from the payments the job held when it looked, and may ask again; asked here from any others
      // under the same key, one refund could be split across two sets of payments. Nothing is asked
      // under it here: that release, or the provider's word on it, settles it.
      if (out && !out.paymentReferences) return { unnamed: true as const };
      const paymentReferences = [...new Set(from.flatMap((row) => (row.reference ? [row.reference] : [])))];
      const attempt = await prepareRefundAttempt(scope, {
        key: open.key,
        id: card.id,
        reason,
        by,
        at: now,
        amountPence: amount,
        paymentReferences,
      });
      if (!attempt) throw new DeskActionError(404, 'not_found');
      // A retry asks from exactly the payments its attempt's claim names, never those the job holds now:
      // a held payment that attempt left out stays out of it.
      return {
        attempt,
        pastKeys: await pastRefundAttemptKeys(scope, card.id),
        paymentReferences: out?.paymentReferences ?? paymentReferences,
        amountPence: amount,
      };
    });
  if ('outcome' in step)
    return {
      id: open.key,
      outcome: step.outcome,
      refundedPence: 0,
      ...(step.heldPayment ? { heldPayment: step.heldPayment } : {}),
    };
  // The card carries why: Ben refunds it once the earlier refund on the job is settled. One whose
  // attempt names no payments stays as that release left it, its refund out and its reason kept.
  if ('outstanding' in step || 'unnamed' in step) throw new DeskActionError(502, 'refund_failed');

  // Every paid payment of the job as it stands when read.
  const paymentsNow = () =>
    withBusiness(db, principal, async (scope) => {
      const { recorded, unallocated } = await paymentsOfJob(scope, jobId, payments!.name);
      return [
        ...new Set([...recorded, ...unallocated].flatMap((row) => (row.reference ? [row.reference] : []))),
      ];
    });
  const request = {
    idempotencyKey: step.attempt,
    amountPence: step.amountPence,
    currency: 'GBP' as const,
    jobId,
    businessId: principal.businessId,
    ledgerKey: open.id,
    paymentReferences: step.paymentReferences,
  };
  const guarantee = open.kind === 'refund' && open.context.guarantee === true;
  let refund = await refundOnce(db, principal, payments!, request, now, by, {
    // A first send and a lookup read the refund on every paid payment of the job, since another
    // release may have sent the attempt from more, and read them as they are at that moment: one the
    // job took after the press may hold a part of it (`refundOnce`'s `lookFrom`).
    lookFrom: paymentsNow,
    // The card may have moved to this key on another release's refusal: the keys before it are read
    // first, so the total given back under all of them stays within what was approved.
    pastKeys: step.pastKeys,
  });
  // Only a guarantee refund asks for what is left when it is tried; a fixed amount asked again after
  // a part went back would give that part back twice, so it stays held.
  if (guarantee && refund?.status !== 'succeeded')
    refund =
      (await settlePartialRefund(db, principal, payments!, request, now, by, { lookFrom: paymentsNow })) ??
      refund;
  if (refund?.madePence) {
    const made = refund.madePence;
    // What went back is posted and the card moves to a new key for the rest in one transaction: the
    // database lets the key move only past a refund settled as made in part, and the next press reads
    // that key as posted (`refundOnce`'s `pastKeys`).
    await withBusiness(db, principal, async (scope) => {
      await refundCustomer(scope, {
        jobId,
        amountPence: made,
        by,
        at: refund!.succeededAt ?? now,
        idempotencyKey: step.attempt,
      });
      const moved = await noteRefundFailed(scope, {
        key: open.key,
        id: open.id,
        attempt: step.attempt,
        reason: REFUND_PARTIAL,
        amountPence: step.amountPence,
        by,
        at: now,
      });
      // Asked again under the same key, the rest would read back as this part, asked again without end;
      // nothing is posted then.
      if (!moved || (await refundAttemptKey(scope, open.id)) === step.attempt)
        throw new DeskActionError(404, 'not_found');
    });
    // The rest is a new attempt, held no longer than this call: it is never settled in part within
    // it, so this goes one deep.
    const sent = await refundThroughProvider(db, principal, open, jobId, amountPence, {
      now,
      note,
      payments,
      reason,
    });
    return { ...sent, refundedPence: sent.refundedPence + made };
  }
  // A refund the provider did not make stays out under its attempt's key, with Ben, refused or not: a
  // part the provider can still make under the key may sit beside a refused one it shows, so this
  // release never asks again under a new key (HAO-2170's call; a safe new key waits for HAO-2191). The
  // rest of a guarantee refund settled as made in part, above, is the one new key: every part of it is
  // final by then.
  if (refund?.status !== 'succeeded') {
    // The card says the provider refused it only when the refusal is of the whole refund: refused before
    // any of it was sent, or on the one payment it could draw on. One refused part of a refund split
    // across payments may sit beside another the provider is still making, so that one stays pending.
    // A read of the job's payments that fails cannot show there is only one.
    const onOnePayment = () =>
      paymentsNow().then(
        (now) => new Set([...step.paymentReferences, ...now]).size <= 1,
        () => false,
      );
    const refusal =
      refund &&
      (refund.status === 'failed' || refund.status === 'cancelled') &&
      (refund.failure === 'exceeds_payments' || (await onOnePayment()))
        ? refund.failure && EXCEPTION_REASON.test(refund.failure)
          ? refund.failure
          : `refund_${refund.status}`
        : null;
    await withBusiness(db, principal, (scope) =>
      noteRefundFailed(scope, {
        key: open.key,
        id: open.id,
        attempt: step.attempt,
        reason: refusal ?? REFUND_PENDING,
        amountPence: step.amountPence,
        by,
        at: now,
      }),
    );
    throw new DeskActionError(502, 'refund_failed');
  }
  await withBusiness(db, principal, async (scope) => {
    // The refund is booked, and its tax point taken, when the provider made it, as its webhook books it:
    // one an older release or an earlier press asked for may have been made in an earlier period. The
    // card closes when Ben pressed.
    await refundCustomer(scope, {
      jobId,
      amountPence: refund.amountPence,
      by,
      at: refund.succeededAt ?? now,
      idempotencyKey: open.id,
      ...(open.kind === 'refund' && open.context.heldPaymentKey ? { from: 'unallocated' as const } : {}),
    });
    const closed = await resolveException(scope, {
      key: open.key,
      id: open.id,
      resolution: 'refunded',
      by,
      at: now,
      note,
    });
    if (open.kind === 'refund' && open.context.guarantee)
      await closeUnallocatedRefunded(scope, { jobId, by }, now);
    if (closed) return;
    const [settled] = await scope.tx
      .select({ resolution: schema.exceptions.resolution })
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, open.id)));
    if (settled?.resolution !== 'refunded') throw new DeskActionError(404, 'not_found');
  });
  return {
    id: open.key,
    outcome: 'resolved',
    refundedPence: refund.amountPence,
    ...(open.kind === 'refund' && open.context.heldPaymentKey ? { heldPayment: 'refunded' as const } : {}),
  };
}

/** Open a complaint on a job. While that card is open, asking again returns it. */
export async function raiseJobComplaint(
  db: Database,
  principal: Principal,
  jobId: string,
  now: Date,
): Promise<{ id: string; assignee: ExceptionAssignee }> {
  const raised = await withBusiness(db, principal, async (scope) => {
    if (!(await jobOnRecord(scope, jobId))) return null;
    return raiseComplaint(scope, {
      jobId,
      subjectId: `raised:${jobId}`,
      by: partyActor(principal.partyId),
      at: now,
    });
  });
  if (!raised) throw new DeskActionError(404, 'not_found');
  return { id: raised.key, assignee: raised.assignee };
}

/**
 * Ask for a refund. When it would take the job past £250 with what it has had back already, the card
 * is the founder's. Nothing is posted until someone resolves it.
 */
export async function raiseJobRefund(
  db: Database,
  principal: Principal,
  jobId: string,
  amountPence: number,
  now: Date,
  reason: RefundReason,
): Promise<{ id: string; assignee: ExceptionAssignee }> {
  if (!Number.isSafeInteger(amountPence) || amountPence <= 0) throw new DeskActionError(400, 'bad_request');
  if (!isRefundReason(reason)) throw new DeskActionError(400, 'bad_request');
  const raised = await withBusiness(db, principal, async (scope) => {
    if (!(await jobOnRecord(scope, jobId))) return null;
    return raiseRefund(scope, {
      jobId,
      subjectId: `raised:${jobId}:${amountPence}`,
      amountPence,
      refundedPence: await refundedOnJob(scope, jobId),
      reason,
      by: partyActor(principal.partyId),
      at: now,
    });
  });
  if (!raised) throw new DeskActionError(404, 'not_found');
  return { id: raised.key, assignee: raised.assignee };
}

export interface ReassignBody {
  to?: ExceptionAssignee;
  contractorPartyId?: string;
  reoffer?: true;
}

/**
 * Move an exception, place an unassigned job on a handyman, or offer it round again. Only one at a
 * time: placing the job is the assignment, offering it is the chain, and moving the card is a
 * different act.
 */
export async function reassignDeskException(
  db: Database,
  principal: Principal,
  exceptionId: string,
  body: ReassignBody,
  now: Date,
): Promise<ExceptionActionResult> {
  if ([body.to, body.contractorPartyId, body.reoffer].filter((given) => given !== undefined).length !== 1)
    throw new DeskActionError(400, 'bad_request');
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (!open) throw new DeskActionError(404, 'not_found');
  if (
    open.assignee === 'founder' &&
    (body.reoffer || body.contractorPartyId) &&
    !can(principal, 'business.manage')
  )
    throw new DeskActionError(403, 'forbidden');
  if (body.contractorPartyId) {
    if (open.kind !== 'unassigned' || !open.jobId) throw new DeskActionError(400, 'bad_request');
    const jobId = open.jobId;
    try {
      await withBusiness(db, principal, (scope) =>
        assignByOperator(scope, { jobId, contractorPartyId: body.contractorPartyId!, by: principal }, now),
      );
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'assigned' };
  }
  if (body.reoffer) {
    if (open.kind !== 'unassigned' || !open.jobId) throw new DeskActionError(400, 'bad_request');
    const jobId = open.jobId;
    // A night visit is taken only by an on-call handyman accepting it, which charges the card first.
    if (open.reason === 'night_visit') throw new DeskActionError(400, 'bad_request');
    // Tree work is never on the Feed for anyone to take: only Ben places it, so offering it round
    // would report a reoffer nobody can accept.
    if (await withBusiness(db, principal, (scope) => isTreeJob(scope, jobId)))
      throw new DeskActionError(400, 'bad_request');
    // Ben offers it round: a paid job nobody holds, booked or still waiting for a claim, goes back up
    // on the Feed, urgent. A job still open for offers is on the Feed already, so it stays with him.
    const posted = await withBusiness(db, principal, (scope) =>
      putBackOnFeed(scope, { jobId, by: partyActor(principal.partyId) }, now),
    );
    return { id: exceptionId, outcome: posted ? 'reoffered' : 'escalated' };
  }
  if (!body.to) throw new DeskActionError(400, 'bad_request');
  // A refund the cancel owes has no limit to pass, so it stays Ben's until the provider confirms it:
  // on the founder's list he could not try it again.
  if (body.to === 'founder' && open.kind === 'refund' && open.context.guarantee)
    throw new DeskActionError(400, 'bad_request');
  if (open.assignee === 'founder' && body.to === 'desk' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  const moved = await withBusiness(db, principal, (scope) =>
    reassignException(scope, { key: exceptionId, to: body.to!, by: partyActor(principal.partyId), at: now }),
  );
  if (!moved) throw new DeskActionError(404, 'not_found');
  return { id: exceptionId, outcome: 'reassigned' };
}

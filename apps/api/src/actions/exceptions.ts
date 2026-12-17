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
  Actor,
  CompletionAction,
  CompletionActionResult,
  ExceptionActionResult,
  ExceptionAssignee,
  ExceptionResolution,
  RefundReason,
} from '@handy-os/contracts';
import {
  type FoundWorkPriceRequest,
  EARLIER_REFUND_OUTSTANDING,
  EXCEPTION_REASON,
  isNoteItem,
  SIGN_OFF_HOLD_REASON,
  signOffHoldKey,
  isUuid,
  partyActor,
  refundAssignee,
} from '@handy-os/contracts';
import { DuplicateEventError, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  closeAsSpam,
  blockFinishedNotice,
  handOffSignOff,
  homeHolderOf,
  payerOf,
  repairRecordOf,
  signOffHeld,
  SignOffHandOffRefusedError,
  noteRefundFailed,
  openException,
  raiseComplaint,
  raiseRefund,
  reassignException,
  isRefundReason,
  REFUND_PENDING,
  lockedRefundCard,
  prepareRefundAttempt,
  refundedOnJob,
  refundOut,
  refundOutstandingOnJob,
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
  putBackOnFeed,
  raiseIfNothingToBook,
  refuseUncheckedGasCard,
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
  verifiedResendTarget,
  quoteSendIdentity,
  quoteLinkSentTo,
  rotateJobQuoteLinks,
  lockJobQuoteLinks,
  quoteRecoveriesOf,
  reissueHeldLink,
  StaleQuoteScopeError,
  StaleQuoteVersionError,
} from '@handy-os/quoting';

/** Whether a rotation tag belongs to a press of one card: the press's own tag or a re-verification of it. */
const ownTag = (base: string, tag: string | undefined) => tag === base || !!tag?.startsWith(`${base}#`);

/**
 * The tag of the quote's link as it stands when a press of this card made it, else null. A
 * re-verification after a supersession writes a new tag, so a retry that carries an older tag is not
 * this link; the two writes of a first verified repair share one tag and are one replacement.
 */
async function currentRecovery(
  scope: BusinessScope,
  jobId: string,
  quoteId: string,
  base: string,
): Promise<string | null> {
  const latest = (await quoteRecoveriesOf(scope, jobId, quoteId))[0];
  return ownTag(base, latest) ? latest! : null;
}

/**
 * Re-verify a press whose replacement a later rotation superseded: the link is replaced again under a
 * new tag, so the send and the close match the link the desk checked now and an attempt queued for the
 * earlier replacement is refused. Only a card whose own replacement was made and then superseded: a
 * card with nothing to verify is still refused. Returns the new tag.
 */
async function replaceSuperseded(
  scope: BusinessScope,
  input: { jobId: string; quoteId: string; recovery: string; repair: boolean; by: Actor; at: Date },
): Promise<string | null> {
  const tags = await quoteRecoveriesOf(scope, input.jobId, input.quoteId);
  const mine = tags.filter((tag) => ownTag(input.recovery, tag));
  if (!mine.length || ownTag(input.recovery, tags[0])) return null;
  const next = `${input.recovery}#${mine.length}`;
  await rotateJobQuoteLinks(scope, {
    jobId: input.jobId,
    generation: `${next}@${input.at.toISOString()}`,
    by: input.by,
    recovery: next,
    repair: input.repair,
  });
  return next;
}

/** Whether the quote's link as it stands carries exactly this tag. */
async function replacedBy(
  scope: BusinessScope,
  jobId: string,
  quoteId: string,
  recovery: string,
): Promise<boolean> {
  return (await quoteRecoveriesOf(scope, jobId, quoteId))[0] === recovery;
}

/**
 * Whether a press of this card replaced the quote's link and that replacement, as the link now
 * stands, has not been confirmed sent to the person it was for. The hand-off may already stand then,
 * so the card is not a stale hold to be cleared. After a later rotation by anyone else the card stays
 * open and cannot be cleared: the attempts queued for the earlier replacement refuse, and only a new
 * verified press, which makes a replacement of its own, settles it.
 */
async function replacementUnsent(scope: BusinessScope, jobId: string, holdId: string): Promise<boolean> {
  const target = await verifiedResendTarget(scope, jobId);
  if (!target) return false;
  const tags = await quoteRecoveriesOf(scope, jobId, target.quoteId);
  const mine = (tag: string | undefined) => !!tag?.startsWith(`${holdId}:`);
  if (!tags.some(mine)) return false;
  if (!mine(tags[0])) return true;
  const intended = (await repairRecordOf(scope, jobId))?.signOffPartyId ?? (await payerOf(scope, jobId));
  return !intended || !(await quoteLinkSentTo(scope, target.versionId, intended));
}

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
  /** On a sign-off card: the person the desk hands the repair's sign-off to. */
  signOffPartyId?: string,
  /** On a sign-off card for a held link: what the desk checked the job is. */
  verifiedAs?: 'repair' | 'ordinary',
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
  // The sign-off stays owned: the card closes only when someone who may sign off holds it, and a
  // plain dismissal or an unnamed hand-off would leave the repair with no owner.
  if (open.kind === 'held' && open.reason === SIGN_OFF_HOLD_REASON) {
    if (resolution === 'assigned' && open.jobId) {
      const jobId = open.jobId;
      // What this press verified and replaced, carried through the rotation, the retry and the close.
      let recovery = `${open.id}:${verifiedAs ?? 'handoff'}`;
      const pressed = recovery;
      const resendFor: {
        target: { quoteId: string; versionId: string } | null;
        toPartyId?: string;
      } = { target: null };
      await withBusiness(db, principal, async (scope) => {
        const by = partyActor(principal.partyId);
        if (verifiedAs) {
          // The repair's record is locked before the link is replaced, the order the hand-off takes.
          await repairRecordOf(scope, jobId, 'update');
          // A first verified repair rotates twice under one tag, here and in the hand-off below, in this
          // one transaction; they are one committed replacement, as no send reads the link between them.
          // The desk's word on a held link: it is checked as that and its token replaced, so every
          // copy sent earlier opens nothing. The new token goes to the customer only through the
          // desk's own send, which asks for the link the customer may be given.
          const replaced = await reissueHeldLink(scope, {
            jobId,
            repair: verifiedAs === 'repair',
            by,
            recovery,
          });
          if (verifiedAs === 'ordinary') {
            // Pressed again after a refused send: the link was replaced then and the hold still stands.
            const target = await verifiedResendTarget(scope, jobId);
            const standing =
              !!target &&
              (await quoteSendIdentity(scope, target.quoteId, target.versionId)) !== target.versionId
                ? await currentRecovery(scope, jobId, target.quoteId, pressed)
                : null;
            // A later rotation since a refused send replaced the link the desk checked: the press
            // makes a new matched replacement under its own tag, since the old one is not sent again.
            const remade =
              !replaced && !standing && target
                ? await replaceSuperseded(scope, {
                    jobId,
                    quoteId: target.quoteId,
                    recovery: pressed,
                    repair: false,
                    by,
                    at: now,
                  })
                : null;
            if (!replaced && !standing && !remade) throw new SignOffHandOffRefusedError();
            if (!replaced) recovery = (standing ?? remade)!;
            resendFor.target = target;
            // The hold closes once the replacement has gone (below); only with no approved quote to
            // send at all does it close now.
            if (!target)
              await resolveException(scope, {
                key: signOffHoldKey(jobId),
                id: open.id,
                resolution: 'assigned',
                by,
                at: now,
              });
            return;
          }
          // Pressed again after a refused send: the link was replaced and the sign-off handed on
          // then, so only the send is made again.
          const target = await verifiedResendTarget(scope, jobId);
          const payerOwns = (await repairRecordOf(scope, jobId))?.signOffOwner === 'payer';
          const standing =
            !!target &&
            payerOwns &&
            (await quoteSendIdentity(scope, target.quoteId, target.versionId)) !== target.versionId
              ? await currentRecovery(scope, jobId, target.quoteId, pressed)
              : null;
          const remade =
            !replaced && !standing && !!target && payerOwns
              ? await replaceSuperseded(scope, {
                  jobId,
                  quoteId: target.quoteId,
                  recovery: pressed,
                  repair: true,
                  by,
                  at: now,
                })
              : null;
          if (!replaced && !standing && !remade) throw new SignOffHandOffRefusedError();
          if ((standing || remade) && !replaced) {
            recovery = (standing ?? remade)!;
            resendFor.target = target;
            const handed = (await repairRecordOf(scope, jobId))?.signOffPartyId;
            if (handed) resendFor.toPartyId = handed;
            return;
          }
          // A repair's sign-off is the desk's until it is handed on, as for any repair whose
          // manager lost the right.
          await blockFinishedNotice(scope, {
            jobId,
            recipientPartyId: (await payerOf(scope, jobId)) ?? '',
            by,
          });
        }
        // Named by the desk, else whoever the home's record names to manage it now.
        const toPartyId = signOffPartyId ?? (await homeHolderOf(scope, jobId));
        if (!toPartyId) throw new SignOffHandOffRefusedError();
        // A repair whose price has still to go is sent the replacement link by the desk, to whoever
        // now signs it off, and its card stays open until that send is confirmed. Once the work is
        // finished the notice (queued by the hand-off) carries it instead.
        const [at] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        const payer = await payerOf(scope, jobId);
        const unfinished = !!at && !['verifying', 'done', 'closed'].includes(at.stage);
        const pending =
          verifiedAs === 'repair' && (toPartyId === payer || unfinished)
            ? await verifiedResendTarget(scope, jobId)
            : null;
        await handOffSignOff(scope, {
          jobId,
          toPartyId,
          by,
          at: now,
          keepHold: !!pending,
          exceptionId: open.id,
        });
        resendFor.target = pending;
        if (pending && toPartyId !== payer) resendFor.toPartyId = toPartyId;
        // The old link names no person and is shared with the one who lost the right: the
        // successor gets a new one, and the old one opens nothing.
        await rotateJobQuoteLinks(scope, { jobId, generation: now.toISOString(), by, recovery });
      }).catch((error: unknown) => {
        if (error instanceof SignOffHandOffRefusedError) throw new DeskActionError(400, 'bad_request');
        throw error;
      });
      // The replacement link is sent by the desk's own press, never before it: to the payer of an
      // ordinary job or of a repair whose payer holds the home, and to the verified holder of a
      // repair handed on before its price went. Once the work is finished the hand-off's notice
      // carries it instead. Send keys name the
      // replacement, so only its own delivery counts; the card stays open until that send is
      // confirmed, and a refused or queued one leaves it for the desk to press again.
      const resend = resendFor.target;
      // A replacement that cannot be sent leaves the card open and says so, never a resolved result.
      if (resend && !delivery) throw new DeskActionError(503, 'delivery_not_configured');
      if (resend && delivery) {
        const sent = await sendQuoteLinkAgain(db, principal, {
          providers: delivery.providers,
          publicSiteOrigin: delivery.publicSiteOrigin,
          now: delivery.now?.() ?? now,
          quoteId: resend.quoteId,
          versionId: resend.versionId,
          jobId: open.jobId,
          ...(resendFor.toPartyId ? { toPartyId: resendFor.toPartyId } : {}),
          recovery,
          ...(delivery.compose ? { compose: delivery.compose } : {}),
          pageStart: instantPageWhen,
        });
        // A send queued for retry has not gone, so the card stays for the desk to press again.
        if (sent.outcome !== 'sent') throw new DeskActionError(502, 'send_failed');
        // The card closes only on this confirmed send, which counts only the replacement's own
        // delivery, and only if it is still the card that was pressed.
        await withBusiness(db, principal, async (scope) => {
          // Locks the repair's record when the job has one, the order a repair's rotation takes it in.
          // An ordinary job has no record to lock, so there the checks below read the link as it
          // stands and the pressed-row guard on the close is what keeps a later hold from closing.
          await repairRecordOf(scope, jobId, 'update');
          // The link is held too, so a rotation cannot commit between the checks below and the close.
          await lockJobQuoteLinks(scope, jobId);
          // The accepted send must be this press's own replacement, still current, to the person the
          // recovery was for (the named holder, else the payer), not any earlier success on the version.
          const intended = resendFor.toPartyId ?? (await payerOf(scope, jobId));
          if (
            !intended ||
            !(await replacedBy(scope, jobId, resend.quoteId, recovery)) ||
            !(await quoteLinkSentTo(scope, resend.versionId, intended))
          )
            throw new DeskActionError(502, 'send_failed');
          await resolveException(scope, {
            key: signOffHoldKey(jobId),
            id: open.id,
            resolution: 'assigned',
            by: partyActor(principal.partyId),
            at: now,
          });
        });
      }
      return { id: exceptionId, outcome: 'resolved' };
    }
    const held =
      resolution === 'cleared' &&
      !!open.jobId &&
      (await withBusiness(db, principal, async (scope) => {
        await repairRecordOf(scope, open.jobId!, 'update');
        return (
          (await signOffHeld(scope, open.jobId!)) && !(await replacementUnsent(scope, open.jobId!, open.id))
        );
      }));
    if (!held) throw new DeskActionError(400, 'bad_request');
  }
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
  // close only as refunded.
  if (
    (open.kind === 'complaint' || open.kind === 'refund') &&
    (open.context.pendingPence !== undefined || (open.kind === 'refund' && open.context.guarantee)) &&
    resolution !== 'refunded'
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
      return { id: done.id, outcome: done.outcome };
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
  const closed = await withBusiness(db, principal, async (scope) => {
    // A refund asked of the provider whose answer never came may still go through, so its card closes
    // only as refunded. Read under the job's lock a refund on it takes, the card is as it is now.
    if (
      (open.kind === 'complaint' || open.kind === 'refund') &&
      open.jobId &&
      (await refundOutstandingOnJob(scope, { jobId: open.jobId, on: open.id }))
    )
      throw new DeskActionError(400, 'bad_request');
    const signOffHold = open.kind === 'held' && open.reason === SIGN_OFF_HOLD_REASON && !!open.jobId;
    // The same hold is read again under the repair's lock: a recovery press that committed since
    // leaves a replacement still to be sent, and only its matching send closes the card.
    if (signOffHold) {
      await repairRecordOf(scope, open.jobId!, 'update');
      if (await replacementUnsent(scope, open.jobId!, open.id)) throw new DeskActionError(400, 'bad_request');
    }
    const card = await resolveException(scope, {
      key: exceptionId,
      ...(open.kind === 'complaint' || open.kind === 'refund' || signOffHold ? { id: open.id } : {}),
      resolution,
      by,
      at: now,
      note,
      ...(reply ? { reply: true } : {}),
    });
    if (card && open.kind === 'held' && open.reason === 'gas_card_check' && open.context.gasCardId)
      await refuseUncheckedGasCard(scope, { cardId: open.context.gasCardId, by }, now);
    return card;
  }).catch((error: unknown) => {
    const mapped = badRequest(error);
    if (mapped) throw mapped;
    throw error;
  });
  if (!closed) throw new DeskActionError(404, 'not_found');
  return { id: exceptionId, outcome: 'resolved' };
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

/**
 * Close a complaint or a refund card as refunded. A refund Ben chooses to give that takes the job
 * past £250 (with what it has had back already), when he is not the founder: a refund card moves to
 * the founder, and a complaint becomes a refund card of the founder's. A guarantee refund, for a job
 * the desk cancelled, has no limit: it asks for what is left of what was paid when it is tried, and
 * closes as cleared when nothing is. Otherwise the provider is asked; only its confirmation is posted
 * to the ledger and closes the card. A refusal, or one still pending or whose answer never came,
 * stays on the card with its reason; a retry asks after the same refund unless the provider refused
 * it. While another card's refund on the job is out unsettled, none is tried and the card says why.
 * `refundedPence` is what the provider confirmed it gave back now.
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
  const step:
    | { outcome: 'resolved' | 'reassigned' }
    | { outstanding: true }
    | { attempt: string; paymentReferences: string[]; amountPence: number } = await withBusiness(
    db,
    principal,
    async (scope) => {
      // The card as it is now: another session may have asked the provider for a refund on it since.
      const card = await lockedRefundCard(scope, { jobId, key: open.key, id: open.id });
      if (!card) throw new DeskActionError(404, 'not_found');
      const asked = card.kind === 'refund' ? card.context.amountPence : amountPence;
      // A retry of a refund out with the provider asks after that same refund, for its amount: another
      // amount, or a hand-over to the founder, could leave that refund out and uncounted.
      const out = await refundOut(scope, card);
      if (out?.amountPence !== undefined && out.amountPence !== asked)
        throw new DeskActionError(400, 'bad_request');
      if (!out && (await refundOutstandingOnJob(scope, { jobId, besides: card.id }))) {
        await noteRefundFailed(scope, {
          key: card.key,
          reason: EARLIER_REFUND_OUTSTANDING,
          amountPence: asked,
          by,
          at: now,
        });
        return { outstanding: true as const };
      }
      const guarantee = card.kind === 'refund' && card.context.guarantee === true;
      // A guarantee refund gives back what is left when it is tried, so money an earlier refund returned
      // is not asked for twice; a retry of an attempt not yet answered keeps that attempt's amount.
      const amount = guarantee && !out ? await paidAndNotRefunded(scope, jobId) : asked;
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
      const recorded = await scope.tx
        .select({ reference: schema.payments.providerReference })
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.businessId, scope.businessId),
            eq(schema.payments.jobId, jobId),
            eq(schema.payments.provider, payments.name),
          ),
        );
      const unallocated = await scope.tx
        .select({ reference: schema.checkouts.providerReference })
        .from(schema.checkouts)
        .where(
          and(
            eq(schema.checkouts.businessId, scope.businessId),
            eq(schema.checkouts.jobId, jobId),
            eq(schema.checkouts.provider, payments.name),
            isNotNull(schema.checkouts.unallocatedEntryId),
          ),
        );
      const attempt = await prepareRefundAttempt(scope, {
        key: open.key,
        id: card.id,
        reason,
        by,
        at: now,
        amountPence: amount,
      });
      if (!attempt) throw new DeskActionError(404, 'not_found');
      return {
        attempt,
        paymentReferences: [
          ...new Set([...recorded, ...unallocated].flatMap((row) => (row.reference ? [row.reference] : []))),
        ],
        amountPence: amount,
      };
    },
  );
  if ('outcome' in step) return { id: open.key, outcome: step.outcome, refundedPence: 0 };
  // The card carries why: Ben refunds it once the earlier refund on the job is settled.
  if ('outstanding' in step) throw new DeskActionError(502, 'refund_failed');

  const refund = await payments!
    .refundPayment({
      idempotencyKey: step.attempt,
      amountPence: step.amountPence,
      currency: 'GBP',
      jobId,
      businessId: principal.businessId,
      ledgerKey: open.id,
      paymentReferences: step.paymentReferences,
    })
    .catch(() => null);
  if (refund?.status !== 'succeeded') {
    const reason =
      !refund || refund.status === 'pending'
        ? REFUND_PENDING
        : refund.failure && EXCEPTION_REASON.test(refund.failure)
          ? refund.failure
          : `refund_${refund.status}`;
    await withBusiness(db, principal, (scope) =>
      noteRefundFailed(scope, {
        key: open.key,
        id: open.id,
        attempt: step.attempt,
        reason,
        amountPence: step.amountPence,
        by,
        at: now,
      }),
    );
    throw new DeskActionError(502, 'refund_failed');
  }
  await withBusiness(db, principal, async (scope) => {
    await refundCustomer(scope, {
      jobId,
      amountPence: refund.amountPence,
      by,
      at: now,
      idempotencyKey: open.id,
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
  return { id: open.key, outcome: 'resolved', refundedPence: refund.amountPence };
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

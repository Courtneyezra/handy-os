/**
 * What Ben does with one exception: resolve it, hand it to the founder or take it back, or place
 * an unassigned job. He also opens a complaint or a refund from the job. The quote decision and the
 * assignment stay with the packages that own them. This file only chooses which, and says no when
 * the person may not. A refund is posted only when someone allowed to decide closes it as refunded.
 */
import { randomUUID } from 'node:crypto';
import type { ExceptionActionResult, ExceptionAssignee, ExceptionResolution } from '@handy-os/contracts';
import { BEN_REFUND_LIMIT_PENCE, isUuid, partyActor } from '@handy-os/contracts';
import { DuplicateEventError, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  openException,
  raiseComplaint,
  raiseRefund,
  reassignException,
  resolveException,
} from '@handy-os/desk';
import { can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import { MoneyRuleError, refundCustomer } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import {
  assignByOperator,
  decideHeldExtraWork,
  JobAlreadyAssignedError,
  JobCommandError,
  JobNotOpenError,
  OfferStillOpenError,
  startOfferChain,
  type ExtraWorkNotices,
} from '@handy-os/orchestration';
import type { GateDeps } from '@handy-os/comms';
import {
  decideHeldQuote,
  deliverApprovedQuote,
  loadQuoteVersion,
  QuoteEditRejectedError,
  QuoteVersionNotFoundError,
  StaleQuoteVersionError,
} from '@handy-os/quoting';

/** A refusal the route turns into a status. Anything else is a fault. */
export class DeskActionError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 503,
    readonly code: 'bad_request' | 'forbidden' | 'not_found' | 'notices_not_configured',
  ) {
    super(code);
    this.name = 'DeskActionError';
  }
}

const badRequest = (error: unknown): DeskActionError | null => {
  if (
    error instanceof StaleQuoteVersionError ||
    error instanceof QuoteEditRejectedError ||
    error instanceof JobNotOpenError ||
    error instanceof JobAlreadyAssignedError ||
    error instanceof OfferStillOpenError ||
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
  resolution: ExceptionResolution,
  now: Date,
  note?: string,
  notices?: ExtraWorkNotices | null,
  delivery?: GateDeps | null,
  amountPence?: number,
): Promise<ExceptionActionResult> {
  const open = await withBusiness(db, principal, (scope) => openException(scope, exceptionId));
  if (!open) throw new DeskActionError(404, 'not_found');
  if (open.assignee === 'founder' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  if (open.kind === 'unassigned' && resolution === 'assigned') throw new DeskActionError(400, 'bad_request');
  if (open.kind === 'held' && !note) throw new DeskActionError(400, 'bad_request');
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
            now: delivery.now?.() ?? now,
            quoteId: decided.quoteId,
            versionId: decided.versionId,
            jobId: decided.jobId,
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
  if (open.kind === 'complaint' && resolution === 'refunded') {
    if (amountPence === undefined) throw new DeskActionError(400, 'bad_request');
    try {
      await withBusiness(db, principal, async (scope) => {
        if (amountPence > BEN_REFUND_LIMIT_PENCE && !can(principal, 'business.manage')) {
          await raiseRefund(scope, {
            jobId: open.jobId,
            subjectId: randomUUID(),
            amountPence,
            by,
            at: now,
          });
          const cleared = await resolveException(scope, {
            key: exceptionId,
            resolution: 'cleared',
            by,
            at: now,
            note,
          });
          if (!cleared) throw new DeskActionError(404, 'not_found');
          return;
        }
        await refundCustomer(scope, {
          jobId: open.jobId,
          amountPence,
          by,
          at: now,
          idempotencyKey: open.id,
        });
        const closed = await resolveException(scope, {
          key: exceptionId,
          resolution: 'refunded',
          by,
          at: now,
          note,
        });
        if (!closed) throw new DeskActionError(404, 'not_found');
      });
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'resolved' };
  }
  if (open.kind === 'refund' && resolution === 'refunded') {
    try {
      await withBusiness(db, principal, async (scope) => {
        await refundCustomer(scope, {
          jobId: open.jobId,
          amountPence: open.context.amountPence,
          by,
          at: now,
          idempotencyKey: open.id,
        });
        const closed = await resolveException(scope, {
          key: exceptionId,
          resolution,
          by,
          at: now,
          note,
        });
        if (!closed) throw new DeskActionError(404, 'not_found');
      });
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'resolved' };
  }
  const closed = await withBusiness(db, principal, (scope) =>
    resolveException(scope, {
      key: exceptionId,
      resolution,
      by,
      at: now,
      note,
    }),
  );
  if (!closed) throw new DeskActionError(404, 'not_found');
  return { id: exceptionId, outcome: 'resolved' };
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

/** Ask for a refund. Above £250 the card is the founder's. Nothing is posted until someone resolves it. */
export async function raiseJobRefund(
  db: Database,
  principal: Principal,
  jobId: string,
  amountPence: number,
  now: Date,
): Promise<{ id: string; assignee: ExceptionAssignee }> {
  if (!Number.isSafeInteger(amountPence) || amountPence <= 0) throw new DeskActionError(400, 'bad_request');
  const raised = await withBusiness(db, principal, async (scope) => {
    if (!(await jobOnRecord(scope, jobId))) return null;
    return raiseRefund(scope, {
      jobId,
      subjectId: `raised:${jobId}:${amountPence}`,
      amountPence,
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
    if (open.kind !== 'unassigned') throw new DeskActionError(400, 'bad_request');
    try {
      await withBusiness(db, principal, (scope) =>
        assignByOperator(
          scope,
          { jobId: open.jobId, contractorPartyId: body.contractorPartyId!, by: principal },
          now,
        ),
      );
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
    return { id: exceptionId, outcome: 'assigned' };
  }
  if (body.reoffer) {
    if (open.kind !== 'unassigned') throw new DeskActionError(400, 'bad_request');
    try {
      const step = await withBusiness(db, principal, (scope) =>
        startOfferChain(scope, { jobId: open.jobId, by: partyActor(principal.partyId) }, now),
      );
      return { id: exceptionId, outcome: step.outcome === 'offered' ? 'reoffered' : 'escalated' };
    } catch (error) {
      const mapped = badRequest(error);
      if (mapped) throw mapped;
      throw error;
    }
  }
  if (!body.to) throw new DeskActionError(400, 'bad_request');
  if (open.assignee === 'founder' && body.to === 'desk' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  const moved = await withBusiness(db, principal, (scope) =>
    reassignException(scope, { key: exceptionId, to: body.to!, by: partyActor(principal.partyId), at: now }),
  );
  if (!moved) throw new DeskActionError(404, 'not_found');
  return { id: exceptionId, outcome: 'reassigned' };
}

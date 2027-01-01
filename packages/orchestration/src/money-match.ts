/**
 * THE MONEY SKILL: money that paid for nothing. A payment the checkout lane held unallocated
 * (`unallocated_payment`) on a job another payment already paid buys nothing, and it can leave only
 * as a refund, which stays a person's. So the skill's one tool, `match_payment`, turns that card into
 * the refund card Ben signs: for that payment's amount, back to that payment alone, from the money the
 * job holds (`heldPaymentKey`). It never asks the provider for anything, prices nothing and sends
 * nothing; the refund happens only when Ben presses Refund (rule H14).
 *
 * It leaves the money card with Ben whenever something else could be going on: a payment for a quote
 * whose scope has changed, a cancelled job (the Handy Guarantee gives its money back), a night visit
 * (its charge goes back by itself), a job nothing else paid (the customer may still want it booked),
 * a job already refunded or with a refund or complaint open, or less held than the card says. A refund
 * card Ben closes any way but refunded puts the money card back (`returnHeldPayment`), and the skill
 * never matches that payment again.
 */
import { agentActor, exceptionKey, isUuid, type Actor, type AutonomyLevel } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  autonomyLevel,
  caseFileOfJob,
  caseSegment,
  lockAutonomy,
  openException,
  raiseRefund,
  raiseUnallocatedPayment,
  recordAgentDecision,
  refundedOnJob,
  resolveException,
  type OpenException,
} from '@handy-os/desk';
import { accountBalance } from '@handy-os/money';
import { and, asc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import { nightVisitByJob } from './night-make-safe';

const { checkouts, exceptions, invoices, jobs, payments } = schema;

/** The one Handy agent, acting in its money skill. */
export const MONEY_AGENT_ACTOR = agentActor('lead');

const PAGE = 200;

/** The refund card a held payment is matched to. One per payment, ever: it is how a match is known. */
const heldRefundKey = (paymentKey: string) => exceptionKey.refund(`held:${paymentKey}`);

/** The level `match_payment` stands at for this case, read under the ladder's lock; null at never. */
async function levelFor(
  scope: BusinessScope,
  caseFileId: string,
): Promise<{ level: AutonomyLevel; category: string | null } | null> {
  const category = await caseSegment(scope, caseFileId);
  await lockAutonomy(scope, 'match_payment', category);
  const level = await autonomyLevel(scope, 'match_payment', category);
  return level === 'never' ? null : { level, category };
}

/**
 * Whether a payment recorded on an invoice that stands paid this job. A held payment is never one of
 * them (it is on the ledger, not on an invoice), so this is another payment.
 */
async function paidByAnother(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [paid] = await scope.tx
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(
      invoices,
      and(eq(invoices.businessId, payments.businessId), eq(invoices.id, payments.invoiceId)),
    )
    .where(
      and(eq(payments.businessId, scope.businessId), eq(payments.jobId, jobId), ne(invoices.status, 'void')),
    )
    .limit(1);
  return !!paid;
}

/** Whether Ben is already deciding money on this job: a refund or a complaint open on it. */
async function moneyDecisionOpen(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        isNull(exceptions.resolvedAt),
        inArray(exceptions.kind, ['refund', 'complaint']),
      ),
    )
    .limit(1);
  return !!open;
}

/** Match one open money card to a refund card. Whether it did. */
async function matchPayment(
  scope: BusinessScope,
  card: { key: string; id: string; jobId: string },
  now: Date,
): Promise<boolean> {
  // The job's row lock, which a refund on the job and a closing of its card take first: money read
  // after it cannot move before this transaction ends.
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, card.jobId)))
    .for('update');
  if (!job || job.stage === 'cancelled') return false;
  const open = await openException(scope, card.key);
  if (!open || open.id !== card.id || open.kind !== 'unallocated_payment') return false;
  const { amountPence, paymentKey, needsScopeReview } = (open as OpenException<'unallocated_payment'>)
    .context;
  if (needsScopeReview || !isUuid(paymentKey)) return false;
  const [matched] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, heldRefundKey(paymentKey))),
    )
    .limit(1);
  if (matched) return false;
  const [checkout] = await scope.tx
    .select({ reference: checkouts.providerReference, held: checkouts.unallocatedEntryId })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.id, paymentKey),
        eq(checkouts.jobId, card.jobId),
      ),
    );
  if (!checkout?.held || !checkout.reference) return false;
  if (await nightVisitByJob(scope, card.jobId)) return false;
  if (!(await paidByAnother(scope, card.jobId))) return false;
  if ((await refundedOnJob(scope, card.jobId)) > 0 || (await moneyDecisionOpen(scope, card.jobId)))
    return false;
  if ((await accountBalance(scope, 'unallocated_receipts', { jobId: card.jobId })) < amountPence)
    return false;
  const file = await caseFileOfJob(scope, card.jobId);
  if (!file) return false;
  const standing = await levelFor(scope, file.file.id);
  if (!standing) return false;
  const cleared = await resolveException(scope, {
    key: card.key,
    id: card.id,
    resolution: 'cleared',
    by: MONEY_AGENT_ACTOR,
    at: now,
    note: 'Matched to a refund of this payment for you to sign.',
  });
  if (!cleared) return false;
  const refund = await raiseRefund(scope, {
    jobId: card.jobId,
    subjectId: `held:${paymentKey}`,
    amountPence,
    refundedPence: 0,
    reason: 'duplicate_payment',
    heldPaymentKey: paymentKey,
    by: MONEY_AGENT_ACTOR,
    at: now,
  });
  await recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'money',
    action: 'match_payment',
    tool: 'match_payment',
    arguments: {
      paymentKey,
      amountPence,
      refundCardId: refund.id,
      ...(standing.category ? { category: standing.category } : {}),
    },
    rationale:
      'a second payment on a job another payment already paid buys nothing, so it goes to Ben as a refund of that payment',
    autonomy: standing.level,
    caseFileId: file.file.id,
    jobId: card.jobId,
    at: now,
    idempotencyKey: `money:match_payment:${paymentKey}`,
  });
  return true;
}

/**
 * A matched refund card closed any way but refunded: the payment it would have given back is still
 * held, so its money card comes back to Ben for what is still held of it. Called in the transaction
 * that closed the refund card, after the job's lock. Nothing comes back once that money has gone.
 */
export async function returnHeldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; amountPence: number; by: Actor },
  now: Date,
): Promise<void> {
  const held = await accountBalance(scope, 'unallocated_receipts', { jobId: input.jobId });
  const amountPence = Math.min(input.amountPence, held);
  if (amountPence <= 0) return;
  await raiseUnallocatedPayment(scope, {
    jobId: input.jobId,
    paymentKey: input.paymentKey,
    amountPence,
    by: input.by,
    at: now,
  });
}

export interface MoneyPass {
  matched: number;
  /** Pieces of work that failed, each told to `onError`; the next pass meets them again. */
  failed: number;
  /** False when the pass stopped before every card was seen (a stop) or a piece failed. */
  complete: boolean;
}

/**
 * One pass of the money skill. Each card is matched in its own transaction, so one failure strands no
 * other, and cards are read a page at a time past the last one seen, so cards left with Ben never keep
 * later ones from their turn. A stop (`draining`) ends the pass between cards.
 */
export async function matchHeldPayments(
  db: Database,
  context: BusinessContext,
  {
    now = new Date(),
    onError,
    draining = () => false,
    pageSize = PAGE,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean; pageSize?: number } = {},
): Promise<MoneyPass> {
  let matched = 0;
  let failed = 0;
  let stopped = false;
  let after: { raisedAt: Date; id: string } | null = null;
  for (;;) {
    const cursor: { raisedAt: Date; id: string } | null = after;
    const page: { key: string; id: string; jobId: string | null; raisedAt: Date }[] = await withBusiness(
      db,
      context,
      (scope) =>
        scope.tx
          .select({
            key: exceptions.publicKey,
            id: exceptions.id,
            jobId: exceptions.jobId,
            raisedAt: exceptions.raisedAt,
          })
          .from(exceptions)
          .where(
            and(
              eq(exceptions.businessId, scope.businessId),
              eq(exceptions.kind, 'unallocated_payment'),
              isNull(exceptions.resolvedAt),
              ...(cursor
                ? [
                    or(
                      gt(exceptions.raisedAt, cursor.raisedAt),
                      and(eq(exceptions.raisedAt, cursor.raisedAt), gt(exceptions.id, cursor.id)),
                    )!,
                  ]
                : []),
            ),
          )
          .orderBy(asc(exceptions.raisedAt), asc(exceptions.id))
          .limit(pageSize),
    );
    for (const card of page) {
      if (draining()) stopped = true;
      if (stopped) break;
      if (!card.jobId) continue;
      const jobId = card.jobId;
      try {
        if (await withBusiness(db, context, (scope) => matchPayment(scope, { ...card, jobId }, now)))
          matched += 1;
      } catch (error) {
        failed += 1;
        onError?.(error);
      }
    }
    if (stopped || page.length < pageSize) break;
    after = page.at(-1)!;
  }
  return { matched, failed, complete: !stopped && failed === 0 };
}

/** How often the worker runs the money skill. */
export const MONEY_INTERVAL_MS = 5 * 60_000;

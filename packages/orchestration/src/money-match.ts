/**
 * Money that paid for nothing, matched to its job (rule H14). The checkout lane holds a payment
 * unallocated when it arrives for a checkout that no longer stood; when another payment already paid
 * that job for the same work, the held one bought nothing, and Ben's money card says so. What he does
 * with it is as before: nothing here asks the payment provider for anything, raises a refund, closes a
 * card or posts money.
 *
 * The match is read when the card is shown and written nowhere, so a release without it reads every row
 * this one leaves. It is left unsaid whenever something else could be going on: money paid for a scope
 * the job has since left, or a job paid only on an earlier scope (the two payments were for different
 * work, and the scope needs a person), a cancelled job (the Handy Guarantee gives its money back), a
 * night visit (its charge goes back by itself), a job nothing else paid (the customer may still want it
 * booked), a job already refunded or with a refund or complaint open (Ben is already deciding its
 * money), or less held than the card says.
 */
import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { refundedOnJob } from '@handy-os/desk';
import { accountBalance } from '@handy-os/money';
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { nightVisitByJob } from './night-make-safe';

const { checkouts, exceptions, invoices, jobs, quoteVersions } = schema;

/** The money card's own facts: the job it is on, and its context. */
export interface HeldPaymentCard {
  jobId: string | null;
  amountPence: number;
  /** The checkout the money arrived for. */
  paymentKey: string;
  needsScopeReview?: boolean;
}

/** Whether another checkout on this job was paid for the job's current scope, its invoice standing. */
async function paidOnScope(
  scope: BusinessScope,
  jobId: string,
  heldCheckoutId: string,
  scopeVersion: number,
): Promise<boolean> {
  const [paid] = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .innerJoin(
      invoices,
      and(eq(invoices.businessId, checkouts.businessId), eq(invoices.id, checkouts.invoiceId)),
    )
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, checkouts.businessId), eq(quoteVersions.id, checkouts.quoteVersionId)),
    )
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        ne(checkouts.id, heldCheckoutId),
        eq(checkouts.status, 'paid'),
        isNotNull(checkouts.paymentId),
        ne(invoices.status, 'void'),
        eq(quoteVersions.scopeVersion, scopeVersion),
      ),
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

/** Whether this money card is a second payment on a job another payment already paid for the same work. */
export async function paidTwice(scope: BusinessScope, card: HeldPaymentCard): Promise<boolean> {
  const { jobId, paymentKey, amountPence } = card;
  if (!jobId || card.needsScopeReview || !isUuid(paymentKey)) return false;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.stage === 'cancelled') return false;
  const [held] = await scope.tx
    .select({ scopeVersion: quoteVersions.scopeVersion })
    .from(checkouts)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, checkouts.businessId), eq(quoteVersions.id, checkouts.quoteVersionId)),
    )
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.id, paymentKey),
        eq(checkouts.jobId, jobId),
        isNotNull(checkouts.unallocatedEntryId),
      ),
    );
  if (!held || held.scopeVersion !== job.scopeVersion) return false;
  if (await nightVisitByJob(scope, jobId)) return false;
  if (!(await paidOnScope(scope, jobId, paymentKey, job.scopeVersion))) return false;
  if ((await refundedOnJob(scope, jobId)) > 0 || (await moneyDecisionOpen(scope, jobId))) return false;
  return (await accountBalance(scope, 'unallocated_receipts', { jobId })) >= amountPence;
}

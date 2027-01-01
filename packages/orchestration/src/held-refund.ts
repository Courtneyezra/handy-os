/**
 * A refund of one held payment (rule H14): money the checkout lane held unallocated on a job, which
 * paid for nothing, given back by a refund card Ben signs (`heldPaymentKey` on its context). Pressing
 * Refund asks the provider for that payment alone and posts it from what the job holds unallocated
 * (`refundThroughProvider` in the API); a card closed any other way gives the money back to Ben here.
 *
 * Every step reads that one payment, not the job's pooled held money: a job can hold more than one
 * payment, and the provider refunds a payment only up to what that payment took.
 */
import { isUuid, type Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { raiseUnallocatedPayment } from '@handy-os/desk';
import { accountBalance } from '@handy-os/money';
import { and, eq, isNull, sql } from 'drizzle-orm';

const { checkouts, exceptions, ledgerPostings } = schema;

/**
 * What of one held payment the job still holds, in pence, and the provider's reference for it: what
 * that payment put on the job's held money, nothing once a refund of it has posted, and never more
 * than the job holds unallocated now (a refund that spent held money another way, such as the Handy
 * Guarantee's, leaves less). Zero for a payment that is not held on this job.
 */
export async function heldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string },
): Promise<{ reference: string | null; heldPence: number }> {
  if (!isUuid(input.paymentKey)) return { reference: null, heldPence: 0 };
  const [checkout] = await scope.tx
    .select({ reference: checkouts.providerReference, entryId: checkouts.unallocatedEntryId })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.id, input.paymentKey),
        eq(checkouts.jobId, input.jobId),
      ),
    );
  if (!checkout?.entryId) return { reference: checkout?.reference ?? null, heldPence: 0 };
  const [refunded] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, input.jobId),
        eq(exceptions.kind, 'refund'),
        eq(exceptions.resolution, 'refunded'),
        sql`${exceptions.context}->>'heldPaymentKey' = ${input.paymentKey}`,
      ),
    )
    .limit(1);
  if (refunded) return { reference: checkout.reference, heldPence: 0 };
  const [entry] = await scope.tx
    .select({ pence: sql<string>`coalesce(sum(${ledgerPostings.amountPence}), 0)` })
    .from(ledgerPostings)
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        eq(ledgerPostings.entryId, checkout.entryId),
        eq(ledgerPostings.account, 'unallocated_receipts'),
        eq(ledgerPostings.direction, 'credit'),
      ),
    );
  const pool = await accountBalance(scope, 'unallocated_receipts', { jobId: input.jobId });
  return {
    reference: checkout.reference,
    heldPence: Math.max(0, Math.min(Number(entry?.pence ?? 0), pool)),
  };
}

/**
 * The held payments on this job that an open refund card is giving back, by checkout id. A refund
 * Ben chooses to give asks the provider for none of them while that card is open: the provider could
 * spend that payment on it, and the card would then ask for money its payment no longer has, a refund
 * left pending that holds every other refund on the job. The Handy Guarantee's refund still asks for
 * them, since it gives back everything paid, and the card then finds nothing held.
 */
export async function heldPaymentsBeingRefunded(scope: BusinessScope, jobId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ paymentKey: sql<string | null>`${exceptions.context}->>'heldPaymentKey'` })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        eq(exceptions.kind, 'refund'),
        isNull(exceptions.resolvedAt),
      ),
    );
  return new Set(rows.flatMap((row) => (row.paymentKey ? [row.paymentKey] : [])));
}

/**
 * A held payment's refund card closed any way but refunded: the payment it would have given back is
 * still held, so its money card comes back to Ben for what is still held of it. Called in the
 * transaction that closed the refund card, after the job's lock. Nothing comes back once that money
 * has gone. Whether a card came back.
 */
export async function returnHeldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; amountPence: number; by: Actor },
  now: Date,
): Promise<boolean> {
  const { heldPence } = await heldPayment(scope, input);
  const amountPence = Math.min(input.amountPence, heldPence);
  if (amountPence <= 0) return false;
  await raiseUnallocatedPayment(scope, {
    jobId: input.jobId,
    paymentKey: input.paymentKey,
    amountPence,
    by: input.by,
    at: now,
  });
  return true;
}

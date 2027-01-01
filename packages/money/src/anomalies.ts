/**
 * Anomaly breaks on a job's money (PRD section 6 requirement 26): rules over the job as a whole
 * that no single posting can see, so the ledger's own refusals do not catch them. A broken rule
 * puts an `anomaly` card on Ben's queue; nothing is reversed or held back by it (non-negotiable 8).
 *
 *   refund_after_payout      the customer has had money back on a job whose handyman has been paid:
 *                            a person decides whether the payout stands or is reversed
 *   payout_exceeds_receipts  what the handyman was sent for the job is more than the customer has
 *                            paid for it, net of refunds
 *
 * A held payment's refund (rule H14) counts as neither: it gave back money the job never sold, so the
 * sale the payout was made on stands.
 *
 * Checked when a refund is posted (`refundCustomer`) and when a payout is paid (`markPayoutPaid`).
 * The same break on the same job is one card while it is open.
 *
 * Proved by packages/money/src/payout-reversal.test.ts "anomaly breaks".
 */
import type { Actor, AnomalyCheck } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { raiseAnomaly, receiptsRefundedOnJob } from '@handy-os/desk';
import { and, asc, eq, sql } from 'drizzle-orm';
import { lockJobMoney } from './job-lock';

const { payments, payouts } = schema;

/** One break of the rules, with the first paid payout it is about. */
export type JobMoneyBreak = {
  check: AnomalyCheck;
  expectedPence: number;
  actualPence: number;
  payoutId: string;
};

/** Read a job's money against the anomaly rules under the job's money lock, raising nothing. */
export async function jobMoneyBreaks(scope: BusinessScope, jobId: string): Promise<JobMoneyBreak[]> {
  await lockJobMoney(scope, jobId);
  const paid = await scope.tx
    .select({ id: payouts.id, netPence: payouts.netPence })
    .from(payouts)
    .where(
      and(eq(payouts.businessId, scope.businessId), eq(payouts.jobId, jobId), eq(payouts.status, 'paid')),
    )
    .orderBy(asc(payouts.statementNumber));
  if (!paid.length) return [];
  const [row] = await scope.tx
    .select({ total: sql<string>`coalesce(sum(${payments.amountPence}), 0)` })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), eq(payments.jobId, jobId)));
  const receivedPence = Number(row?.total ?? 0);
  const refundedPence = await receiptsRefundedOnJob(scope, jobId);
  const paidOutPence = paid.reduce((sum, p) => sum + p.netPence, 0);
  const found: JobMoneyBreak[] = [];
  if (refundedPence > 0)
    found.push({
      check: 'refund_after_payout',
      expectedPence: 0,
      actualPence: refundedPence,
      payoutId: paid[0]!.id,
    });
  const netReceived = Math.max(0, receivedPence - refundedPence);
  if (paidOutPence > netReceived)
    found.push({
      check: 'payout_exceeds_receipts',
      expectedPence: netReceived,
      actualPence: paidOutPence,
      payoutId: paid[0]!.id,
    });
  return found;
}

/** Check a job's money against the anomaly rules, raising a card for each that breaks. Answers which broke. */
export async function checkJobMoney(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date },
): Promise<AnomalyCheck[]> {
  const found = await jobMoneyBreaks(scope, input.jobId);
  for (const item of found)
    await raiseAnomaly(scope, { jobId: input.jobId, ...item, by: input.by, at: input.at });
  return found.map((item) => item.check);
}

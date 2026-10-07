/**
 * A refund Ben (or the founder, past £250 on the job) has decided, once the payment provider has
 * confirmed it went back. Money leaves as one ledger adjustment: income already taken is reversed
 * first, then anything still held unallocated. The invoice is not voided or reissued. A retry of the
 * same key posts nothing again.
 */
import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';
import { ukDate } from './dates';
import { MoneyRuleError } from './errors';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { pence, ratio } from './pence';

const { events, ledgerPostings } = schema;

export interface CustomerRefund {
  jobId: string;
  amountPence: number;
  by: Actor;
  at: Date;
  /** The same when the same refund is retried. */
  idempotencyKey: string;
}

const entryKey = (key: string) => `ledger.entry_posted:customer_refund:${key}`;

/** What refunds have already given back to the customer on this job, in pence. */
export async function refundedOnJob(scope: BusinessScope, jobId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ total: sql<string>`coalesce(sum(${ledgerPostings.amountPence}), 0)` })
    .from(ledgerPostings)
    .innerJoin(
      events,
      and(
        eq(events.businessId, ledgerPostings.businessId),
        eq(events.subjectId, ledgerPostings.entryId),
        eq(events.type, 'ledger.entry_posted'),
        sql`starts_with(${events.idempotencyKey}, ${entryKey('')})`,
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        eq(ledgerPostings.jobId, jobId),
        eq(ledgerPostings.account, 'provider_clearing'),
        eq(ledgerPostings.direction, 'credit'),
      ),
    );
  return Number(row?.total ?? 0);
}

async function received(scope: BusinessScope, jobId: string) {
  const sales = Math.max(0, await accountBalance(scope, 'sales', { jobId }));
  const vat = Math.max(0, await accountBalance(scope, 'vat_control', { jobId }));
  const unallocated = Math.max(0, await accountBalance(scope, 'unallocated_receipts', { jobId }));
  return { sales, vat, unallocated, available: sales + vat + unallocated };
}

/**
 * Refuse, writing nothing, a refund this job could not give: nothing, or more than it has received.
 * Asked before the provider is, so money is not sent back that the ledger would not record.
 */
export async function assertRefundable(scope: BusinessScope, jobId: string, amountPence: number) {
  const amount = pence(amountPence, 'a refund');
  if (amount === 0) throw new MoneyRuleError('a refund is more than nothing');
  const job = await received(scope, jobId);
  if (amount > job.available)
    throw new MoneyRuleError(
      `a refund of ${amount} pence is more than the ${job.available} pence this job has received`,
    );
  return job;
}

/**
 * Reverse `amountPence` of what this job has received. Sales (and the VAT due in them) go first;
 * unallocated receipts cover the rest. More than both is refused, and nothing is written.
 */
export async function refundCustomer(
  scope: BusinessScope,
  input: CustomerRefund,
): Promise<{ entryId: string; recorded: boolean }> {
  if (!input.idempotencyKey.trim()) throw new MoneyRuleError('a refund needs an idempotency key');

  const key = entryKey(input.idempotencyKey);
  const [prior] = await scope.tx
    .select({ entryId: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)))
    .limit(1);
  if (prior) return { entryId: prior.entryId, recorded: false };

  const { sales, vat } = await assertRefundable(scope, input.jobId, input.amountPence);
  const amount = input.amountPence;
  const income = sales + vat;
  const fromSales = Math.min(amount, income);
  const fromUnallocated = amount - fromSales;
  const vatReversed =
    fromSales === 0 || vat === 0
      ? 0
      : fromSales === income
        ? vat
        : Math.min(vat, fromSales, ratio(vat, fromSales, income));
  const { entryId } = await postEntry(scope, {
    kind: 'adjustment',
    jobId: input.jobId,
    occurredAt: input.at,
    taxPoint: ukDate(input.at),
    postings: [
      credit('provider_clearing', amount),
      debit('sales', fromSales - vatReversed),
      debit('vat_control', vatReversed),
      debit('unallocated_receipts', fromUnallocated),
    ],
    by: input.by,
    idempotencyKey: `customer_refund:${input.idempotencyKey}`,
  });
  return { entryId, recorded: true };
}

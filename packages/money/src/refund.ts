/**
 * A refund the payment provider has confirmed went back: one Ben chose to give (the founder, past the
 * business's refund limit on the job), one the Handy Guarantee owes because the desk cancelled the
 * job, which nobody approves, or money held unallocated that bought nothing: a night visit's charge,
 * or one held payment Ben signs back (rule H14). Money leaves as one ledger adjustment. A refund Ben
 * chose or the guarantee owes reverses income already taken first, then anything still held
 * unallocated; money that bought nothing (`from: 'unallocated'`) comes from the held money alone. The
 * invoice is not voided or reissued. A retry of the same key posts nothing again.
 */
import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { customerRefundEntryKey, refundedOnJob } from '@handy-os/desk';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { checkJobMoney } from './anomalies';
import { lockJobMoney } from './job-lock';
import { ukDate } from './dates';
import { MoneyRuleError } from './errors';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { pence, ratio } from './pence';

const { events, ledgerEntries, ledgerPostings } = schema;

export interface CustomerRefund {
  jobId: string;
  amountPence: number;
  by: Actor;
  at: Date;
  /** The same when the same refund is retried. */
  idempotencyKey: string;
  /**
   * `unallocated` gives back only money held unallocated, a payment that bought nothing: what the job
   * sold, and the VAT in it, stays. Refused, writing nothing, when the job holds less than that.
   */
  from?: 'unallocated';
}

const entryKey = (key: string) => `ledger.entry_posted:${customerRefundEntryKey(key)}`;

/** What this job's welcome gifts were sold at: income on the ledger that nobody paid. */
async function giftSales(scope: BusinessScope, jobId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ total: sql<string>`coalesce(sum(${ledgerPostings.amountPence}), 0)` })
    .from(ledgerPostings)
    .innerJoin(
      ledgerEntries,
      and(
        eq(ledgerEntries.businessId, ledgerPostings.businessId),
        eq(ledgerEntries.id, ledgerPostings.entryId),
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        eq(ledgerPostings.jobId, jobId),
        eq(ledgerPostings.account, 'sales'),
        eq(ledgerPostings.direction, 'credit'),
        eq(ledgerEntries.kind, 'welcome_gift'),
      ),
    );
  return Number(row?.total ?? 0);
}

/**
 * What this job has received that a refund may reverse. A welcome gift's sale is left out: it was
 * never paid, so counting it would give back money nobody took and leave part of the VAT behind.
 */
async function received(scope: BusinessScope, jobId: string) {
  const sales = Math.max(
    0,
    (await accountBalance(scope, 'sales', { jobId })) - (await giftSales(scope, jobId)),
  );
  // A cutover job's income stands in owner equity: what of its opening balance has been collected.
  const opening = Math.max(
    0,
    (await accountBalance(scope, 'owner_equity', { jobId })) -
      (await accountBalance(scope, 'accounts_receivable', { jobId })),
  );
  const vat = Math.max(0, await accountBalance(scope, 'vat_control', { jobId }));
  const unallocated = Math.max(0, await accountBalance(scope, 'unallocated_receipts', { jobId }));
  return { sales, opening, vat, unallocated, available: sales + opening + vat + unallocated };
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
 * What the customer has paid on this job and not had back, in pence: the money the payment provider
 * took for it, as a payment or held unallocated, less the refunds already posted. Never more than the
 * ledger would let a refund reverse. A welcome gift is sold on the ledger but was never paid, so it
 * is not counted: a refund of it would ask the provider for money it never took.
 */
export async function paidAndNotRefunded(scope: BusinessScope, jobId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ total: sql<string>`coalesce(sum(${ledgerPostings.amountPence}), 0)` })
    .from(ledgerPostings)
    .innerJoin(
      ledgerEntries,
      and(
        eq(ledgerEntries.businessId, ledgerPostings.businessId),
        eq(ledgerEntries.id, ledgerPostings.entryId),
      ),
    )
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        eq(ledgerPostings.jobId, jobId),
        eq(ledgerPostings.account, 'provider_clearing'),
        eq(ledgerPostings.direction, 'debit'),
        inArray(ledgerEntries.kind, ['customer_payment', 'unallocated_receipt']),
      ),
    );
  const taken = Number(row?.total ?? 0) - (await refundedOnJob(scope, jobId));
  return Math.max(0, Math.min(taken, (await received(scope, jobId)).available));
}

/**
 * Reverse `amountPence` of what this job has received. Sales (and the VAT due in them) go first, then
 * the collected part of a cutover opening balance; unallocated receipts cover the rest, or all of it
 * with `from: 'unallocated'`. More than the job holds is refused, and nothing is written.
 */
export async function refundCustomer(
  scope: BusinessScope,
  input: CustomerRefund,
): Promise<{ entryId: string; recorded: boolean }> {
  if (!input.idempotencyKey.trim()) throw new MoneyRuleError('a refund needs an idempotency key');

  await lockJobMoney(scope, input.jobId);

  const key = entryKey(input.idempotencyKey);
  const [prior] = await scope.tx
    .select({ entryId: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)))
    .limit(1);
  if (prior) return { entryId: prior.entryId, recorded: false };

  const { sales, opening, vat, unallocated } = await assertRefundable(scope, input.jobId, input.amountPence);
  const amount = input.amountPence;
  if (input.from === 'unallocated' && amount > unallocated)
    throw new MoneyRuleError(
      `a refund of ${amount} pence is more than the ${unallocated} pence this job holds unallocated`,
    );
  const income = sales + opening + vat;
  const fromSales = input.from === 'unallocated' ? 0 : Math.min(amount, income);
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
      debit('sales', Math.min(sales, fromSales - vatReversed)),
      debit('owner_equity', Math.max(0, fromSales - vatReversed - sales)),
      debit('vat_control', vatReversed),
      debit('unallocated_receipts', fromUnallocated),
    ],
    by: input.by,
    idempotencyKey: customerRefundEntryKey(input.idempotencyKey),
  });
  await checkJobMoney(scope, { jobId: input.jobId, by: input.by, at: input.at });
  return { entryId, recorded: true };
}

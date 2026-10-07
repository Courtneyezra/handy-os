/**
 * A refund Ben (or the founder, above £250) has decided. Money leaves as one ledger adjustment:
 * income already taken is reversed first, then anything still held unallocated. The invoice is not
 * voided or reissued. A retry of the same key posts nothing again.
 */
import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { ukDate } from './dates';
import { MoneyRuleError } from './errors';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { pence, ratio } from './pence';

const { events } = schema;

export interface CustomerRefund {
  jobId: string;
  amountPence: number;
  by: Actor;
  at: Date;
  /** The same when the same refund is retried. */
  idempotencyKey: string;
}

const entryKey = (key: string) => `ledger.entry_posted:customer_refund:${key}`;

/**
 * Reverse `amountPence` of what this job has received. Sales (and the VAT due in them) go first;
 * unallocated receipts cover the rest. More than both is refused, and nothing is written.
 */
export async function refundCustomer(
  scope: BusinessScope,
  input: CustomerRefund,
): Promise<{ entryId: string; recorded: boolean }> {
  const amount = pence(input.amountPence, 'a refund');
  if (amount === 0) throw new MoneyRuleError('a refund is more than nothing');
  if (!input.idempotencyKey.trim()) throw new MoneyRuleError('a refund needs an idempotency key');

  const key = entryKey(input.idempotencyKey);
  const [prior] = await scope.tx
    .select({ entryId: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)))
    .limit(1);
  if (prior) return { entryId: prior.entryId, recorded: false };

  const sales = Math.max(0, await accountBalance(scope, 'sales', { jobId: input.jobId }));
  const vat = Math.max(0, await accountBalance(scope, 'vat_control', { jobId: input.jobId }));
  const unallocated = Math.max(
    0,
    await accountBalance(scope, 'unallocated_receipts', { jobId: input.jobId }),
  );
  const received = sales + vat;
  const available = received + unallocated;
  if (amount > available)
    throw new MoneyRuleError(
      `a refund of ${amount} pence is more than the ${available} pence this job has received`,
    );

  const fromSales = Math.min(amount, received);
  const fromUnallocated = amount - fromSales;
  const vatReversed =
    fromSales === 0 || vat === 0
      ? 0
      : fromSales === received
        ? vat
        : Math.min(vat, fromSales, ratio(vat, fromSales, received));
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

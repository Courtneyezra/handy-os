import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { MoneyRuleError } from './errors';
import { credit, debit, postEntry } from './ledger';

const { checkouts, events, invoices, landlordCharges } = schema;

export const providerFeeEntryKey = (provider: string, providerReference: string) =>
  `provider_fee:${provider}:${providerReference}`;

/**
 * Post the fee a payment provider kept on one of this business's payments: the fee is an expense
 * and the money the provider holds for the business is that much less. It is tagged to no job, so a
 * job's own books still show what the customer paid and what was refunded. Told again, it posts
 * nothing; a payment that is not a checkout, balance or landlord plan payment of this business, or a fee of
 * nothing, posts nothing.
 */
export async function recordProviderFee(
  scope: BusinessScope,
  input: { provider: string; providerReference: string; feePence: number; at: Date; by: Actor },
): Promise<{ recorded: boolean; why?: 'no_fee' | 'duplicate' | 'unknown_payment' }> {
  if (!Number.isSafeInteger(input.feePence) || input.feePence < 0)
    throw new MoneyRuleError('a provider fee is a whole number of pence, zero or more');
  if (input.feePence === 0) return { recorded: false, why: 'no_fee' };
  const key = providerFeeEntryKey(input.provider, input.providerReference);
  const [prior] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, `ledger.entry_posted:${key}`)),
    )
    .limit(1);
  if (prior) return { recorded: false, why: 'duplicate' };
  const [checkout] = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.provider, input.provider),
        eq(checkouts.providerReference, input.providerReference),
      ),
    );
  const [balance] = checkout
    ? []
    : await scope.tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            eq(invoices.businessId, scope.businessId),
            eq(invoices.balanceProvider, input.provider),
            eq(invoices.balanceProviderReference, input.providerReference),
          ),
        );
  const [planCharge] =
    checkout || balance
      ? []
      : await scope.tx
          .select({ id: landlordCharges.id })
          .from(landlordCharges)
          .where(
            and(
              eq(landlordCharges.businessId, scope.businessId),
              eq(landlordCharges.provider, input.provider),
              eq(landlordCharges.providerReference, input.providerReference),
            ),
          );
  // A plan charge stores its reference only once it settles, so a fee heard before that is a payment not yet known.
  if (!checkout && !balance && !planCharge) return { recorded: false, why: 'unknown_payment' };
  await postEntry(scope, {
    kind: 'provider_fee',
    occurredAt: input.at,
    postings: [debit('payment_fees', input.feePence), credit('provider_clearing', input.feePence)],
    by: input.by,
    idempotencyKey: key,
  });
  return { recorded: true };
}

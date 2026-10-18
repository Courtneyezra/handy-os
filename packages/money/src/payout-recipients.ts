import { randomUUID } from 'node:crypto';
import { BANK_PAYOUT_PROVIDERS, isUuid, type Actor, type BankPayoutProvider } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { MoneyRuleError, NotFoundError } from './errors';

const { payoutRecipients, parties } = schema;

/**
 * The handyman as the bank knows him. A bank API pays a counterparty it already holds, so what is
 * kept here is the provider's reference for him and never his sort code or account number: the
 * bank holds those under its own onboarding. One open row per provider; a changed account ends the
 * old row and records a new one.
 */
export interface PayoutRecipient {
  partyId: string;
  provider: BankPayoutProvider;
  recipientReference: string;
  by: Actor;
}

export type PayoutRecipientRecord = typeof payoutRecipients.$inferSelect;

export async function setPayoutRecipient(
  scope: BusinessScope,
  input: PayoutRecipient,
): Promise<{ recipientId: string; changed: boolean }> {
  if (!isUuid(input.partyId)) throw new NotFoundError('party', String(input.partyId));
  if (!(BANK_PAYOUT_PROVIDERS as readonly string[]).includes(input.provider))
    throw new MoneyRuleError(`${JSON.stringify(input.provider)} is not a bank payout provider`);
  const recipientReference = input.recipientReference.trim();
  if (!recipientReference) throw new MoneyRuleError("a payout recipient needs the bank's reference for him");
  const [party] = await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.partyId)));
  if (!party) throw new NotFoundError('party', input.partyId);

  const open = await payoutRecipientFor(scope, input.partyId, input.provider);
  if (open?.recipientReference === recipientReference) return { recipientId: open.id, changed: false };
  const now = new Date();
  if (open) {
    await scope.tx
      .update(payoutRecipients)
      .set({ endedAt: now })
      .where(and(eq(payoutRecipients.businessId, scope.businessId), eq(payoutRecipients.id, open.id)));
    await appendEvent(scope, {
      type: 'contractor.payout_recipient_set',
      actor: input.by,
      subjectId: open.id,
      payload: { partyId: input.partyId, provider: input.provider },
      idempotencyKey: `contractor.payout_recipient_set:${open.id}:ended`,
      partyId: input.partyId,
    });
  }
  const recipientId = randomUUID();
  await scope.tx.insert(payoutRecipients).values({
    id: recipientId,
    businessId: scope.businessId,
    partyId: input.partyId,
    provider: input.provider,
    recipientReference,
    setBy: input.by,
  });
  await appendEvent(scope, {
    type: 'contractor.payout_recipient_set',
    actor: input.by,
    subjectId: recipientId,
    payload: { partyId: input.partyId, provider: input.provider },
    idempotencyKey: `contractor.payout_recipient_set:${recipientId}`,
    partyId: input.partyId,
  });
  return { recipientId, changed: true };
}

/** The open recipient for him with this provider, if the bank knows him. */
export async function payoutRecipientFor(
  scope: BusinessScope,
  partyId: string,
  provider: BankPayoutProvider,
): Promise<PayoutRecipientRecord | null> {
  if (!isUuid(partyId)) return null;
  const [row] = await scope.tx
    .select()
    .from(payoutRecipients)
    .where(
      and(
        eq(payoutRecipients.businessId, scope.businessId),
        eq(payoutRecipients.partyId, partyId),
        eq(payoutRecipients.provider, provider),
        isNull(payoutRecipients.endedAt),
      ),
    );
  return row ?? null;
}

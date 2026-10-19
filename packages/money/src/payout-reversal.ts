/**
 * Reversing a paid payout from the ops console (PRD requirement 25 and section 6 requirement 26:
 * "nothing reverses without a human"; non-negotiable 8).
 *
 * A reversal is a person's act, never an agent's or a clock's: the actor must be `party:<uuid>`.
 * It undoes the payout in the books with one entry that mirrors, posting for posting, the entry
 * that made it due and the entry that paid it, so every account the payout touched (his labour and
 * materials, the CIS deduction held for HMRC, VAT, what he was owed, and the bank or clearing
 * account it left from) is back where it stood. It goes through `postEntry` like every other
 * movement. The payout row says `reversed`, and is no longer paid: its paid date and paid entry are
 * cleared (the paid and reversing entries stay in the ledger and on the event record), so
 * the next weekly run issues a corrected deduction statement for that tax month
 * (`issueDueCisStatements` supersedes a statement whose figures changed).
 *
 * It asks no bank for money back. The payout bank API is an open question (PRD section 11): the
 * money coming back is a person's arrangement with the handyman, and this records that it came.
 * A payout that is not paid is refused; a second reversal of the same payout changes nothing.
 *
 * Proved by packages/money/src/payout-reversal.test.ts.
 */
import { isUuid, PAYOUT_REVERSAL_REASONS, type Actor, type PayoutReversalReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
import { MoneyRuleError, NotFoundError } from './errors';
import { postEntry, type NewPosting } from './ledger';

const { ledgerPostings, payouts } = schema;

export interface PayoutReversal {
  payoutId: string;
  reason: PayoutReversalReason;
  /** The person reversing it: `party:<uuid>`. */
  by: Actor;
  at: Date;
}

export const payoutReversalEntryKey = (payoutId: string) => `contractor_payout_reversed:${payoutId}`;

/**
 * Reverse a paid payout: post the mirror of its due and paid entries, and mark it `reversed`.
 * Answers `reversed: false` with the same entry when it was already reversed.
 */
export async function reversePayout(
  scope: BusinessScope,
  input: PayoutReversal,
): Promise<{ reversed: boolean; entryId: string; netPence: number }> {
  if (!input.by.startsWith('party:')) throw new MoneyRuleError('only a person reverses a payout');
  if (!(PAYOUT_REVERSAL_REASONS as readonly string[]).includes(input.reason))
    throw new MoneyRuleError(`${JSON.stringify(input.reason)} is not a reason to reverse a payout`);
  if (!Number.isFinite(input.at.getTime())) throw new MoneyRuleError('a reversal needs its time');
  const [payout] = isUuid(input.payoutId)
    ? await scope.tx
        .select()
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, input.payoutId)))
        .for('update')
    : [];
  if (!payout) throw new NotFoundError('payout', String(input.payoutId));
  if (payout.status === 'reversed') {
    const [done] = await scope.tx
      .select({ entryId: schema.events.subjectId })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.idempotencyKey, `ledger.entry_posted:${payoutReversalEntryKey(payout.id)}`),
        ),
      );
    return { reversed: false, entryId: done?.entryId ?? '', netPence: payout.netPence };
  }
  if (payout.status !== 'paid' || !payout.paidEntryId)
    throw new MoneyRuleError(
      `payout ${payout.id} is ${payout.status}, not paid: there is nothing to reverse`,
    );

  const made = await scope.tx
    .select({
      account: ledgerPostings.account,
      direction: ledgerPostings.direction,
      amountPence: ledgerPostings.amountPence,
      partyId: ledgerPostings.partyId,
    })
    .from(ledgerPostings)
    .where(
      and(
        eq(ledgerPostings.businessId, scope.businessId),
        inArray(ledgerPostings.entryId, [payout.dueEntryId, payout.paidEntryId]),
      ),
    );
  // Each side swapped: what was debited is credited back, and the other way round.
  const postings: NewPosting[] = made.map((p) => ({
    account: p.account,
    direction: p.direction === 'debit' ? 'credit' : 'debit',
    amountPence: p.amountPence,
    ...(p.partyId ? { partyId: p.partyId } : {}),
  }));
  const { entryId } = await postEntry(scope, {
    kind: 'contractor_payout_reversed',
    jobId: payout.jobId,
    occurredAt: input.at,
    postings,
    by: input.by,
    idempotencyKey: payoutReversalEntryKey(payout.id),
  });
  await scope.tx
    .update(payouts)
    .set({ status: 'reversed', paidAt: null, paidOn: null, paidEntryId: null })
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, payout.id)));
  await appendEvent(scope, {
    type: 'payout.reversed',
    actor: input.by,
    subjectId: payout.id,
    payload: { entryId, reason: input.reason, netPence: payout.netPence },
    idempotencyKey: `payout.reversed:${payout.id}`,
    occurredAt: input.at,
    jobId: payout.jobId,
    partyId: payout.contractorPartyId,
  });
  return { reversed: true, entryId, netPence: payout.netPence };
}

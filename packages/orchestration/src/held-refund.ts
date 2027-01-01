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
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { customerRefundEntryKey, raiseUnallocatedPayment } from '@handy-os/desk';
import { accountBalance, type PaymentProvider } from '@handy-os/money';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

const { checkouts, events, exceptions, ledgerPostings } = schema;

const REFUND_POSTED = `ledger.entry_posted:${customerRefundEntryKey('')}`;

/**
 * What the payment provider said of refunds that may have drawn on one held payment: whether each drew
 * on it, by the attempt key it was asked under (`askRefundDraws`). A refund it could not say of is
 * absent.
 */
export type RefundDraws = ReadonlyMap<string, boolean>;

async function heldCheckout(scope: BusinessScope, input: { jobId: string; paymentKey: string }) {
  if (!isUuid(input.paymentKey)) return null;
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
  return checkout ?? null;
}

/**
 * The refunds posted on the job since this payment was held that may have spent its charge. The
 * provider refunds the charges a refund names in its own order, so the ledger cannot say which charge
 * a refund spent. `named` when the record alone says one did: this payment's own refund (its held
 * refund card, or a night visit's refund of that checkout), or the Handy Guarantee's (every payment on
 * the job). Otherwise each refund Ben chose, by the attempt it was last asked under before it posted
 * (null with no recorded request), and whether a refund card for this payment was open
 * (`heldPaymentsBeingRefunded`) from that request until it posted, so that nothing asked in between
 * named it.
 */
async function refundsSinceHeld(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; entryId: string },
): Promise<'named' | { attempt: string | null; reserved: boolean }[]> {
  const [held] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'ledger.entry_posted'),
        eq(events.subjectId, input.entryId),
      ),
    );
  if (!held) return 'named';
  const posted = await scope.tx
    .select({ seq: events.seq, key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, input.jobId),
        eq(events.type, 'ledger.entry_posted'),
        sql`starts_with(${events.idempotencyKey}, ${REFUND_POSTED})`,
        gt(events.seq, held.seq),
      ),
    );
  if (!posted.length) return [];
  const postedBy = new Map(posted.map((row) => [row.key.slice(REFUND_POSTED.length), row.seq]));
  if (postedBy.has(`night_visit_charge:${input.paymentKey}`)) return 'named';
  const cardIds = [...postedBy.keys()].filter(isUuid);
  if (!cardIds.length) return [];
  const cards = await scope.tx
    .select({ id: exceptions.id, kind: exceptions.kind, context: exceptions.context })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), inArray(exceptions.id, cardIds)));
  // While a refund card for this payment is open, no refund Ben chooses names it.
  const holders = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, input.jobId),
        eq(exceptions.kind, 'refund'),
        sql`${exceptions.context}->>'heldPaymentKey' = ${input.paymentKey}`,
      ),
    );
  const marks = await scope.tx
    .select({ subjectId: events.subjectId, type: events.type, seq: events.seq, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.subjectId, [...cardIds, ...holders.map((row) => row.id)]),
        inArray(events.type, ['exception.raised', 'exception.resolved', 'exception.refund_requested']),
      ),
    );
  const lastOf = (subjectId: string, type: string, before = Infinity) =>
    marks
      .filter((mark) => mark.subjectId === subjectId && mark.type === type && mark.seq < before)
      .reduce<(typeof marks)[number] | null>(
        (last, mark) => (last && last.seq > mark.seq ? last : mark),
        null,
      );
  const seqOf = (subjectId: string, type: string, before = Infinity) =>
    lastOf(subjectId, type, before)?.seq ?? null;
  const reservedThrough = (from: number, to: number) =>
    holders.some((holder) => {
      const raised = seqOf(holder.id, 'exception.raised');
      const resolved = seqOf(holder.id, 'exception.resolved');
      return raised !== null && raised < from && (resolved === null || resolved > to);
    });
  const chosen: { attempt: string | null; reserved: boolean }[] = [];
  for (const card of cards) {
    const context = card.context as { heldPaymentKey?: string; guarantee?: boolean };
    if (context.heldPaymentKey) {
      if (context.heldPaymentKey === input.paymentKey) return 'named';
      continue;
    }
    if (card.kind === 'refund' && context.guarantee === true) return 'named';
    const postedAt = postedBy.get(card.id)!;
    const asked = lastOf(card.id, 'exception.refund_requested', postedAt);
    chosen.push({
      attempt: (asked?.payload as { attempt?: string } | undefined)?.attempt ?? null,
      reserved: asked !== null && reservedThrough(asked.seq, postedAt),
    });
  }
  return chosen;
}

/**
 * Whether a refund posted on the job since this payment was held may have spent its charge
 * (`refundsSinceHeld`). Of a refund Ben chose, what the provider said it drew on decides (`draws`),
 * not the payments its request recorded: an older release retrying that request asked from the job's
 * payments as they were then. One the provider could not say of spent it unless a refund card for this
 * payment held it back from the request until the refund posted; one with no recorded request spent it.
 */
async function namedByARefund(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; entryId: string; draws?: RefundDraws },
): Promise<boolean> {
  const since = await refundsSinceHeld(scope, input);
  if (since === 'named') return true;
  return since.some(({ attempt, reserved }) => {
    const drew = attempt === null ? undefined : input.draws?.get(attempt);
    return drew ?? (attempt === null || !reserved);
  });
}

/**
 * Ask the payment provider which of the refunds Ben chose, posted on the job since this payment was
 * held, drew on it, each under the key it was asked under (`refundDrewOn`). Outside any transaction:
 * the record is read first in one of its own, and a refund posted after that read is not in the answer,
 * so it is read as one the provider could not say of. A provider without `refundDrewOn`, or one that
 * does not answer, cannot say.
 */
export async function askRefundDraws(
  db: Database,
  business: BusinessContext,
  payments: Pick<PaymentProvider, 'refundDrewOn'> | null | undefined,
  input: { jobId: string; paymentKey: string },
): Promise<RefundDraws> {
  const draws = new Map<string, boolean>();
  if (!payments?.refundDrewOn) return draws;
  const asking = await withBusiness(db, business, async (scope) => {
    const checkout = await heldCheckout(scope, input);
    if (!checkout?.entryId || !checkout.reference) return null;
    const since = await refundsSinceHeld(scope, { ...input, entryId: checkout.entryId });
    if (since === 'named') return null;
    return {
      reference: checkout.reference,
      attempts: [...new Set(since.flatMap(({ attempt }) => (attempt ? [attempt] : [])))],
    };
  });
  if (!asking) return draws;
  for (const attempt of asking.attempts) {
    try {
      const drew = await payments.refundDrewOn({
        businessId: business.businessId,
        jobId: input.jobId,
        idempotencyKey: attempt,
        paymentReferences: [asking.reference],
      });
      draws.set(attempt, drew.includes(asking.reference));
    } catch {
      // Unanswered, it stays out of `draws`: that refund is read as one the provider could not say of.
    }
  }
  return draws;
}

/**
 * What of one held payment the job still holds, in pence, and the provider's reference for it: what
 * that payment put on the job's held money, never more than the job holds unallocated now, and nothing
 * once any refund posted since may have spent its charge (`namedByARefund`, with what the provider said
 * of them in `draws`). A payment only partly spent reads as nothing held, so no refund asks the
 * provider for a charge it may have spent and no money card comes back for money that may be gone.
 * Zero for a payment that is not held on this job.
 */
export async function heldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; draws?: RefundDraws },
): Promise<{ reference: string | null; heldPence: number }> {
  const checkout = await heldCheckout(scope, input);
  if (!checkout?.entryId) return { reference: checkout?.reference ?? null, heldPence: 0 };
  if (await namedByARefund(scope, { ...input, entryId: checkout.entryId }))
    return { reference: checkout.reference, heldPence: 0 };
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
 * transaction that closed the refund card, after the job's lock, with what the provider said of the
 * job's refunds before it (`askRefundDraws`). Nothing comes back once that money may have gone.
 * Whether a card came back.
 */
export async function returnHeldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; amountPence: number; by: Actor; draws?: RefundDraws },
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

/**
 * The ops console (WP9): reversing a paid payout (PRD section 6 requirements 25 and 26;
 * non-negotiable 8). Only a person reverses one: the route asks `can` for `approvals.decide`, and
 * `reversePayout` (@handy-os/money) refuses any actor that is not a party. The reversal posts
 * through the ledger's `postEntry` and nothing else. After a first reversal the job's money is read again
 * in the same transaction, and only anomaly cards still open are touched: one closes as `reversed` when no
 * paid payout of the job still breaks its rule, and otherwise is re-pointed at a payout that is still paid.
 * A card someone already closed is never raised again, and a retried reversal changes nothing.
 *
 * Proved by apps/api/src/ops/money.test.ts.
 */
import { isUuid, partyActor, type AnomalyCheck } from '@handy-os/contracts';
import { schema } from '@handy-os/db';
import { listOpenExceptions, resolveException, retargetAnomaly } from '@handy-os/desk';
import { jobMoneyBreaks, MoneyRuleError, NotFoundError, reversePayout } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { OpsRefusal, opsWrite, type OpsContext } from './serve';

/** The anomalies a reversal answers: the payout should not have stood. */
const ANSWERED_BY_REVERSAL: readonly AnomalyCheck[] = ['refund_after_payout', 'payout_exceeds_receipts'];

export function mountMoneyActions(ctx: OpsContext): void {
  opsWrite(ctx, 'deskReversePayout', async ({ scope, principal, params, body, now }) => {
    const payoutId = params.payoutId ?? '';
    if (!isUuid(payoutId)) throw new OpsRefusal(404, 'not_found');
    const by = partyActor(principal.partyId);
    const { reason } = body as { reason: Parameters<typeof reversePayout>[1]['reason'] };
    let result: Awaited<ReturnType<typeof reversePayout>>;
    try {
      result = await reversePayout(scope, { payoutId, reason, by, at: now });
    } catch (error) {
      if (error instanceof NotFoundError) throw new OpsRefusal(404, 'not_found');
      if (error instanceof MoneyRuleError) throw new OpsRefusal(422, 'not_paid');
      throw error;
    }
    const [payout] = await scope.tx
      .select({ jobId: schema.payouts.jobId })
      .from(schema.payouts)
      .where(and(eq(schema.payouts.businessId, scope.businessId), eq(schema.payouts.id, payoutId)));
    // Only alerts still open are handled. Another paid payout of the job may still break the same rule: such an
    // alert is re-pointed at a payout that is still paid, and one the job's money no longer triggers closes.
    if (result.reversed && payout?.jobId) {
      const stands = await jobMoneyBreaks(scope, payout.jobId);
      for (const card of await listOpenExceptions(scope)) {
        if (card.kind !== 'anomaly' || card.jobId !== payout.jobId) continue;
        if (!ANSWERED_BY_REVERSAL.includes(card.context.check)) continue;
        const still = stands.find((item) => item.check === card.context.check);
        if (still)
          await retargetAnomaly(scope, { jobId: payout.jobId, ...still, cardId: card.id, by, at: now });
        else
          await resolveException(scope, { key: card.key, id: card.id, resolution: 'reversed', by, at: now });
      }
    }
    return { payoutId, reversed: result.reversed, netPence: result.netPence };
  });
}

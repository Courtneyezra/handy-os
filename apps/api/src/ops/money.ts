/**
 * The ops console (WP9): reversing a paid payout (PRD section 6 requirements 25 and 26;
 * non-negotiable 8). Only a person reverses one: the route asks `can` for `approvals.decide`, and
 * `reversePayout` (@handy-os/money) refuses any actor that is not a party. The reversal posts
 * through the ledger's `postEntry` and nothing else. After a first reversal the job's money is read again
 * in the same transaction: an open anomaly card of the job closes as `reversed` only when no paid
 * payout of the job still breaks its rule. A retried reversal changes nothing and reads nothing again,
 * so it cannot reopen an alert someone marked done.
 *
 * Proved by apps/api/src/ops/money.test.ts.
 */
import { isUuid, partyActor, type AnomalyCheck } from '@handy-os/contracts';
import { schema } from '@handy-os/db';
import { listOpenExceptions, resolveException } from '@handy-os/desk';
import { checkJobMoney, MoneyRuleError, NotFoundError, reversePayout } from '@handy-os/money';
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
    // Another paid payout of the job may still break the same rule: only an alert the job's money no longer
    // triggers closes, and one that stands is re-pointed at a payout that is still paid.
    const stillBroken =
      result.reversed && payout?.jobId
        ? await checkJobMoney(scope, { jobId: payout.jobId, by, at: now })
        : [];
    for (const card of await listOpenExceptions(scope))
      if (
        card.kind === 'anomaly' &&
        result.reversed &&
        !!payout?.jobId &&
        card.jobId === payout.jobId &&
        ANSWERED_BY_REVERSAL.includes(card.context.check) &&
        !stillBroken.includes(card.context.check)
      )
        await resolveException(scope, { key: card.key, resolution: 'reversed', by, at: now });
    return { payoutId, reversed: result.reversed, netPence: result.netPence };
  });
}

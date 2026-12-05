/**
 * A handyman's pay for a finished home visit: a fixed sum for the visit and its small fixes, paid
 * through the same payouts, ledger accounts, weekly run and statements as a job's.
 *
 * What differs from a job: the visit is not a job, so there is no quote to work the pay from, no
 * customer invoice to wait for (the landlord pays a monthly fee, not per visit) and nothing repaid
 * for materials. The completion photos are the visit's own gate: it cannot be finished without
 * them, and a photo erased since does not take back pay already earned.
 *
 * Proved by packages/money/src/visit-payouts.test.ts.
 */
import { isUuid, type Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { HOME_VISIT_PAY_PENCE } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { jobWithinCis } from './cis';
import { MoneyRuleError, NotFoundError } from './errors';
import type { PayoutAmounts } from './payout-rules';
import { approvedBefore, payoutTerms, writePayout, type ApprovedPayout } from './payouts';

const { homeVisits, payouts } = schema;

/**
 * Every visit's terms include small repairs, and a contract with any construction operation in it
 * is wholly within the scheme, so the deduction applies whether or not he fixed anything this time.
 * PROVISIONAL with the rest of the scheme's reading (README.md): the tax adviser has yet to confirm it.
 */
export const HOME_VISIT_WITHIN_CIS = jobWithinCis([{ category: 'general_repairs' }]);

export interface ApproveVisitPayout {
  visitId: string;
  signedOffAt: Date;
  by: Actor;
}

/**
 * What a finished visit owes and to whom: the handyman who finished it, at the pay fixed when he
 * did. A visit finished before pay was fixed on it is owed today's figure.
 */
export function visitPayOwed(visit: {
  status: typeof homeVisits.$inferSelect.status;
  finishedBy: string | null;
  payPence: number | null;
}): { contractorPartyId: string; payPence: number } {
  if (visit.status !== 'done' || !visit.finishedBy)
    throw new MoneyRuleError('a home visit is paid once it is finished');
  return { contractorPartyId: visit.finishedBy, payPence: visit.payPence ?? HOME_VISIT_PAY_PENCE };
}

async function loadVisit(scope: BusinessScope, visitId: string, lock: boolean) {
  if (!isUuid(visitId)) throw new NotFoundError('home visit', String(visitId));
  const query = scope.tx
    .select()
    .from(homeVisits)
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visitId)));
  const [visit] = await (lock ? query.for('update') : query);
  if (!visit) throw new NotFoundError('home visit', visitId);
  return visit;
}

async function prepare(scope: BusinessScope, input: ApproveVisitPayout, lock: boolean) {
  const owed = visitPayOwed(await loadVisit(scope, input.visitId, lock));
  const about = {
    contractorPartyId: owed.contractorPartyId,
    labourPence: owed.payPence,
    materialsPence: 0,
  };
  const terms = await payoutTerms(scope, {
    ...about,
    cisInScope: HOME_VISIT_WITHIN_CIS,
    signedOffAt: input.signedOffAt,
  });
  return { ...about, ...terms };
}

/**
 * Approve the payout for a finished home visit: it falls due in the ledger, owed to the handyman
 * who finished it, and the next weekly run or a recorded bank transfer pays it. Approving it again
 * changes nothing.
 */
export async function approveVisitPayout(
  scope: BusinessScope,
  input: ApproveVisitPayout,
): Promise<ApprovedPayout> {
  await loadVisit(scope, input.visitId, true);
  const [existing] = await scope.tx
    .select()
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.homeVisitId, input.visitId)));
  if (existing) return approvedBefore(existing);
  const prepared = await prepare(scope, input, true);
  return writePayout(scope, {
    homeVisitId: input.visitId,
    signedOffAt: input.signedOffAt,
    by: input.by,
    ...prepared,
  });
}

/** The same gates and figures as approval, with nothing posted and no lock taken. */
export async function previewVisitPayout(
  scope: BusinessScope,
  input: ApproveVisitPayout,
): Promise<PayoutAmounts> {
  return (await prepare(scope, input, false)).amounts;
}

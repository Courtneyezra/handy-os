import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { NotFoundError } from './errors';

export async function lockJobMoney(scope: BusinessScope, jobId: string): Promise<void> {
  if (!isUuid(jobId)) throw new NotFoundError('job', String(jobId));
  const [job] = await scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', jobId);
}

/** A home visit's money is locked on the visit, as a job's is on the job. */
export async function lockVisitMoney(scope: BusinessScope, visitId: string): Promise<void> {
  if (!isUuid(visitId)) throw new NotFoundError('home visit', String(visitId));
  const [visit] = await scope.tx
    .select({ id: schema.homeVisits.id })
    .from(schema.homeVisits)
    .where(and(eq(schema.homeVisits.businessId, scope.businessId), eq(schema.homeVisits.id, visitId)))
    .for('update');
  if (!visit) throw new NotFoundError('home visit', visitId);
}

export async function lockPayoutForMoney(scope: BusinessScope, payoutId: string) {
  if (!isUuid(payoutId)) throw new NotFoundError('payout', String(payoutId));
  const [about] = await scope.tx
    .select({ jobId: schema.payouts.jobId, homeVisitId: schema.payouts.homeVisitId })
    .from(schema.payouts)
    .where(and(eq(schema.payouts.businessId, scope.businessId), eq(schema.payouts.id, payoutId)));
  if (!about) throw new NotFoundError('payout', payoutId);
  if (about.jobId) await lockJobMoney(scope, about.jobId);
  else await lockVisitMoney(scope, about.homeVisitId!);
  const [payout] = await scope.tx
    .select()
    .from(schema.payouts)
    .where(and(eq(schema.payouts.businessId, scope.businessId), eq(schema.payouts.id, payoutId)))
    .for('update');
  if (!payout) throw new NotFoundError('payout', payoutId);
  return payout;
}

/**
 * The night duty: the commitment an urgent night report opens, so one named seat owns it until a
 * person has taken it and it is closed by proof. It replaces the prototype owner of Revision 15
 * (`r15-incumbent*.ts`), which reached the worker's poll query, the inbound path, the night make-safe
 * hooks and `addHome` through hooks: here the night make-safe owner calls this file directly, and
 * nothing else reaches into it.
 *
 * Desk rulebook E4 and E5 (signed by the captain):
 * - the first response is due `NIGHT_FIRST_RESPONSE_MINUTES` after the report; the chain behind it
 *   (two on-call handymen, then Ben, ten minutes each) is night-make-safe.ts's, unchanged, so a
 *   window that passes unanswered never moves the deadline;
 * - the report closes on a made-safe visit, or with no visit only by Ben after he spoke to the tenant,
 *   under a scoped grant naming this report, and never for a danger-now report.
 */
import {
  CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION,
  commitmentEvidence,
  commitmentSource,
  NIGHT_FIRST_RESPONSE_MINUTES,
  NIGHT_NO_VISIT_REASONS,
  partyActor,
  systemActor,
  type NightNoVisitReason,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { requireGrant } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import {
  closeCommitment,
  CommitmentRuleError,
  holdCommitment,
  openCommitment,
  type Commitment,
} from './commitments';
import { emergencyReadingOf } from './landlord-booking';

const { commitments, jobs } = schema;

export const NIGHT_DUTY_ACTOR = systemActor('night_duty');
export const NIGHT_DUTY_SEAT = 'seat:night_duty' as const;

const where = (scope: BusinessScope, jobId: string) =>
  and(eq(commitments.businessId, scope.businessId), eq(commitments.sourceKey, commitmentSource.job(jobId)));

/** The duty of one repair, or null when the report opened none. */
export async function nightDutyOf(scope: BusinessScope, jobId: string): Promise<Commitment | null> {
  const [row] = await scope.tx.select().from(commitments).where(where(scope, jobId));
  return row ?? null;
}

/**
 * Open the duty of an urgent night report, held by the night duty seat until a person takes it, due
 * `NIGHT_FIRST_RESPONSE_MINUTES` after the report (`reportedAt`, else `at`, when it was opened). A report
 * that reaches the night path after its ten minutes opens overdue. The same report again changes
 * nothing and answers the one there, with its first deadline.
 */
export async function openNightDuty(
  scope: BusinessScope,
  input: { jobId: string; reportedAt?: Date | null; at: Date },
): Promise<{ commitmentId: string; opened: boolean }> {
  return openCommitment(scope, {
    sourceKey: commitmentSource.job(input.jobId),
    kind: 'night_report',
    jobId: input.jobId,
    accountableRole: 'operator',
    holder: NIGHT_DUTY_SEAT,
    dueAt: new Date((input.reportedAt ?? input.at).getTime() + NIGHT_FIRST_RESPONSE_MINUTES * 60_000),
    dueBasis: 'agreed',
    nextAction: 'make_safe',
    by: NIGHT_DUTY_ACTOR,
    at: input.at,
  });
}

/** A handyman accepted the visit: he has the report, and his yes is the first response. */
export async function takeNightDuty(
  scope: BusinessScope,
  input: { jobId: string; partyId: string; at: Date },
): Promise<void> {
  const duty = await nightDutyOf(scope, input.jobId);
  if (!duty || duty.state === 'closed') return;
  await holdCommitment(scope, {
    commitmentId: duty.id,
    holder: NIGHT_DUTY_SEAT,
    holderPartyId: input.partyId,
    by: partyActor(input.partyId),
    at: input.at,
  });
}

/** The visit is off after a handyman had it: the report goes back to the seat, which must say it has it. */
export async function returnNightDuty(
  scope: BusinessScope,
  input: { jobId: string; at: Date },
): Promise<void> {
  const duty = await nightDutyOf(scope, input.jobId);
  if (!duty || duty.state === 'closed' || !duty.holderPartyId) return;
  await holdCommitment(scope, {
    commitmentId: duty.id,
    holder: NIGHT_DUTY_SEAT,
    by: NIGHT_DUTY_ACTOR,
    at: input.at,
  });
}

/** The visit made the home safe: the visit is the proof that closes the duty. */
export async function closeNightDutyMadeSafe(
  scope: BusinessScope,
  input: { jobId: string; visitId: string; partyId: string; at: Date },
): Promise<void> {
  const duty = await nightDutyOf(scope, input.jobId);
  if (!duty) return;
  await closeCommitment(scope, {
    commitmentId: duty.id,
    evidence: commitmentEvidence.madeSafe(input.visitId),
    by: partyActor(input.partyId),
    at: input.at,
  });
}

export type NoVisitClose =
  | { outcome: 'closed' }
  | { outcome: 'already_closed' }
  | { outcome: 'refused'; reason: 'not_spoken_to_tenant' | 'danger_now' | 'no_duty' | 'no_reason' };

/**
 * Close an urgent night report with no visit (rulebook E5). The party needs a scoped grant that names
 * this report, read now: a role, even the owner's, is refused. Ben records that he spoke to the tenant and
 * why it needs no visit; a report the desk noted as danger-now (E1) is never closed this way.
 */
export async function closeNightDutyWithoutVisit(
  scope: BusinessScope,
  input: {
    jobId: string;
    partyId: string;
    spokeToTenant: boolean;
    reason: NightNoVisitReason;
    at: Date;
  },
): Promise<NoVisitClose> {
  await requireGrant(scope, input.partyId, {
    operation: CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION,
    subject: input.jobId,
    at: input.at,
  });
  if (!(NIGHT_NO_VISIT_REASONS as readonly string[]).includes(input.reason))
    return { outcome: 'refused', reason: 'no_reason' };
  if (!input.spokeToTenant) return { outcome: 'refused', reason: 'not_spoken_to_tenant' };
  const duty = await nightDutyOf(scope, input.jobId);
  if (!duty) return { outcome: 'refused', reason: 'no_duty' };
  if (duty.state === 'closed') return { outcome: 'already_closed' };
  const [repair] = await scope.tx
    .select({ id: jobs.id, tenantPartyId: jobs.tenantPartyId, createdAt: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!repair) throw new CommitmentRuleError(`no job ${input.jobId}`);
  if (
    repair.tenantPartyId &&
    (await emergencyReadingOf(scope, { ...repair, tenantPartyId: repair.tenantPartyId }))
  )
    return { outcome: 'refused', reason: 'danger_now' };
  await closeCommitment(scope, {
    commitmentId: duty.id,
    evidence: commitmentEvidence.closedNoVisit(input.jobId, input.reason),
    by: partyActor(input.partyId),
    at: input.at,
  });
  return { outcome: 'closed' };
}

/**
 * The one write of a job's stage (TECHNICAL-DECISIONS.md 14, PRD.md section 7 rule 4): the move is
 * validated against the state machine in @handy-os/domain before the row and its event are written,
 * in the caller's transaction. Every package that moves a job calls this; nothing else sets `stage`.
 *
 * A move to the stage the job is already at is not an error: it is the same change retried, and
 * changes nothing. A move the machine refuses throws `JobStageRefusedError` with the reason, so the
 * transaction it was asked in rolls back.
 */
import { exceptionKey, JOB_STAGES, type Actor, type JobStage, type ProgressStep } from '@handy-os/contracts';
import { endJobMaskedSession } from '@handy-os/comms';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { transition, type TransitionRefusal } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { resolveException } from './exceptions';

const { jobs, events } = schema;

/** The stages a job does not come back from: its masked number starts its grace. */
const ENDED_STAGES: readonly JobStage[] = ['done', 'closed', 'cancelled', 'not_serviceable'];

export class JobStageRefusedError extends Error {
  constructor(
    readonly jobId: string,
    readonly from: JobStage | null,
    readonly to: JobStage,
    readonly reason: TransitionRefusal | 'no_such_job',
    message: string,
  ) {
    super(message);
    this.name = 'JobStageRefusedError';
  }
}

export interface TransitionInput {
  jobId: string;
  to: JobStage;
  by: Actor;
  /** What justified the move, as `<kind>:<id>`: the row or event, ids only. */
  evidence: string;
  /** When it happened; now when not given. */
  at?: Date;
  /** Columns of the job that move with its stage: the handyman's last tap, the day it closed. */
  columns?: Partial<{ progressStep: ProgressStep; closedAt: Date | null }>;
}

export interface TransitionResult {
  /** False when the job was already at the stage, and nothing was written. */
  moved: boolean;
  from: JobStage;
  to: JobStage;
}

/**
 * Move a job to a stage. Locks the row, validates the move, writes the row and `job.stage_changed`
 * with an idempotency key of the job and the stage, so a retried command records the move once.
 */
export async function transitionJobStage(
  scope: BusinessScope,
  input: TransitionInput,
): Promise<TransitionResult> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // FOR UPDATE would also refuse the share lock an event naming the job takes on it, and Ben placing a
  // paid job moves its stage holding the customer's row: a send settling on the job, waiting on that
  // row, would close a deadlock.
  const [job] = await scope.tx
    .select({ stage: jobs.stage, customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(mine)
    .for('no key update');
  if (!job)
    throw new JobStageRefusedError(input.jobId, null, input.to, 'no_such_job', `no job ${input.jobId}`);
  if (!(JOB_STAGES as readonly string[]).includes(input.to))
    throw new JobStageRefusedError(
      input.jobId,
      job.stage,
      input.to,
      'move_not_allowed',
      `${input.to} is not a stage`,
    );
  if (job.stage === input.to) return { moved: false, from: job.stage, to: input.to };
  const verdict = transition({ stage: job.stage }, input.to, input.by, input.evidence);
  if (!verdict.ok)
    throw new JobStageRefusedError(input.jobId, job.stage, input.to, verdict.reason, verdict.message);
  await scope.tx
    .update(jobs)
    .set({ stage: input.to, ...(input.columns ?? {}) })
    .where(mine);
  // A job re-enters a stage after a return visit, a wasted visit or a handyman's day off: that move is its own event.
  const baseKey = `job.stage_changed:${input.jobId}:${input.to}`;
  const [earlier] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, baseKey)))
    .limit(1);
  await appendEvent(scope, {
    type: 'job.stage_changed',
    actor: input.by,
    subjectId: input.jobId,
    payload: { from: verdict.change.from as JobStage, to: input.to, evidence: input.evidence },
    idempotencyKey: earlier ? `${baseKey}:${input.evidence}` : baseKey,
    ...(input.at ? { occurredAt: input.at } : {}),
    jobId: input.jobId,
    partyId: job.customerPartyId,
  });
  if (ENDED_STAGES.includes(input.to)) {
    // A job that is over keeps its masked number relaying for the grace, then it stops (PRD 18).
    await endJobMaskedSession(scope, { jobId: input.jobId, by: input.by }, input.at ?? new Date());
    // A price held for a check must not be sent for it, and its card has no Close of its own. Nor is
    // anybody waiting for a price on a job that is over.
    for (const key of [exceptionKey.quoteReview(input.jobId), exceptionKey.quoteWait(input.jobId)])
      await resolveException(scope, {
        key,
        resolution: 'cleared',
        by: input.by,
        ...(input.at ? { at: input.at } : {}),
      });
  }
  return { moved: true, from: job.stage, to: input.to };
}

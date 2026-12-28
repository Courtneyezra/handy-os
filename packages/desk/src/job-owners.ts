/**
 * The owner of every live job, kept on the event record (HAO-1117, the foundation of HAO-1113's plan).
 *
 * A job's owner is the skill its stage picks (the rules while that skill is not built), or the seat of
 * people while a card only a person keeps is open on it (`jobOwner`, @handy-os/contracts). `recordJobOwner` writes a `job.owner_set` event
 * when the owner is not the one last recorded; the worker sweeps every live job on a clock, so a
 * stage change or a card raised anywhere reaches the record without each writer remembering to say
 * so.
 */
import { jobOwner, systemActor, type ExceptionKind, type JobOwner } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, isNull, notInArray, sql } from 'drizzle-orm';

const { events, exceptions, jobs } = schema;

export const JOB_OWNERS_ACTOR = systemActor('job_owners');

/** The stages where a job is over: nobody owns it. Kept beside `STAGE_SKILL`, which says the same. */
const OVER = ['closed', 'cancelled', 'not_serviceable'] as const;

/** The live jobs, oldest first. */
export async function liveJobIds(scope: BusinessScope): Promise<string[]> {
  const rows = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), notInArray(jobs.stage, [...OVER])))
    .orderBy(jobs.createdAt);
  return rows.map((row) => row.id);
}

/**
 * The owner last recorded for a job, and how many owners it has had. It reads by `jobId`, which
 * `events_job_idx` covers, so a sweep over many jobs never scans the event record.
 */
async function recorded(scope: BusinessScope, jobId: string) {
  const rows = await scope.tx
    .select({ owner: sql<string>`${events.payload}->>'owner'` })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), eq(events.jobId, jobId), eq(events.type, 'job.owner_set')),
    )
    .orderBy(desc(events.seq));
  return { last: (rows[0]?.owner as JobOwner | undefined) ?? null, count: rows.length };
}

/**
 * Record the job's owner if it changed. Answers the new owner, or null when nothing was written
 * (the job is over, or its owner is the one on record). A concurrent writer of the same change
 * makes this one refuse as a duplicate; the caller's next sweep finds the job settled.
 */
export async function recordJobOwner(
  scope: BusinessScope,
  jobId: string,
  at?: Date,
): Promise<JobOwner | null> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  const open = await scope.tx
    .select({ kind: exceptions.kind, reason: exceptions.reason })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        isNull(exceptions.resolvedAt),
      ),
    )
    // The desk's own order: the most urgent card first, then the oldest, so the same card wins whichever was raised first.
    .orderBy(desc(exceptions.urgency), asc(exceptions.raisedAt), asc(exceptions.id));
  const owner = jobOwner({
    stage: job.stage,
    openCardKinds: open.map((row) => row.kind as ExceptionKind),
    openCardReasons: open.map((row) => row.reason),
  });
  const { last, count } = await recorded(scope, jobId);
  if (!owner || owner === last) return null;
  try {
    await appendEvent(scope, {
      type: 'job.owner_set',
      actor: JOB_OWNERS_ACTOR,
      subjectId: jobId,
      jobId,
      payload: { owner, previous: last },
      // The count makes a job that returns to an earlier owner a new event, and a retry of one the same.
      idempotencyKey: `job.owner_set:${jobId}:${count + 1}`,
      ...(at ? { occurredAt: at } : {}),
    });
  } catch (error) {
    // The other writer recorded this very change first, so the job is settled.
    if (error instanceof DuplicateEventError) return null;
    throw error;
  }
  return owner;
}

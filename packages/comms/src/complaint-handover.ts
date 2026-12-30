/**
 * A complaint about work done goes to the handyman who did the job (the founder, 26 Nov 2026).
 *
 * The desk reads a complaint on a finished job's work. That job's handyman deals with it: her
 * message is put on the job's thread in his app, where he reads her words and replies to her, he is
 * told it is there (`handyman.notify`, kind `complaint`, a link and never her words), and Ben is told
 * on a card that holds nothing (`held`, reason `complaint_with_handyman`). The handover is on the
 * record as `turn.complaint_passed`, whose payload carries ids only: her words stay in the turn's row.
 *
 * The job is her most recent finished one that a handyman held: signed off by him and waiting on
 * her (`verifying`), done, or closed once he was paid. With none (a Handy AI booking no handyman has
 * claimed yet, or no job done at all) nothing is passed and the caller puts the complaint on Ben's
 * desk as before. Nor is it passed while a later job of hers that a handyman holds is booked or
 * under way: the complaint may be about that one (a no-show, damage on the day), and no words tell
 * which, so Ben has it. A complaint about us rather than the work is the caller's to tell apart; this
 * only finds who did the job.
 *
 * Runs in the caller's `withBusiness`: the turn's move, its events, the card and the queued notice
 * commit together or not at all. The same complaint passed again changes nothing.
 */
import { greetingFirstName, type Actor, type JobStage } from '@handy-os/contracts';
import { jobContactPartyId, appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { raiseComplaintWithHandyman } from '@handy-os/desk';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { inboundDocumentIds } from './inbound-media';

const { assignments, documents, events, jobs, parties, turns } = schema;

/** Who has the complaint: the job it is about, his party, and his first name as she knows it (ruling 276). */
export interface ComplaintHandover {
  jobId: string;
  contractorPartyId: string;
  /** From his acceptance she was told his first name (ruling 276), so the reply may use it. */
  firstName: string | null;
}

/** A held job whose work he has finished. */
const FINISHED: readonly JobStage[] = ['verifying', 'done', 'closed'];
/** A held job booked or under way, which a complaint may be about instead. */
const UNDER_WAY: readonly JobStage[] = ['accepted', 'scheduled', 'in_progress'];

/**
 * Her most recent finished job a handyman held, with him; null when there is none, or when a later
 * job a handyman holds is still booked or under way.
 */
export async function handymanWhoDidTheWork(
  scope: BusinessScope,
  customerPartyId: string,
  /** The finished job the complaint's own conversation is about, when it is one: it is the job, whatever she has booked since. */
  identifiedJobId?: string | null,
): Promise<(Omit<ComplaintHandover, 'firstName'> & { name: string | null }) | null> {
  const [row] = await scope.tx
    .select({
      jobId: jobs.id,
      stage: jobs.stage,
      contractorPartyId: assignments.contractorPartyId,
      name: parties.displayName,
    })
    .from(jobs)
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, jobs.businessId),
        eq(assignments.jobId, jobs.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobContactPartyId, customerPartyId),
        identifiedJobId ? eq(jobs.id, identifiedJobId) : inArray(jobs.stage, [...FINISHED, ...UNDER_WAY]),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  if (!row || !FINISHED.includes(row.stage)) return null;
  return { jobId: row.jobId, contractorPartyId: row.contractorPartyId, name: row.name };
}

/**
 * Pass her complaint to the handyman who did the job: her turns go on that job's thread, he is told,
 * and Ben is told. Null when no handyman did a job of hers, and nothing is changed.
 */
export async function passComplaintToHandyman(
  scope: BusinessScope,
  input: {
    customerPartyId: string;
    /** The complaint's turns: one message, or the burst it was answered as. */
    turnIds: readonly string[];
    conversationId: string | null;
    /** The job her conversation is about, kept when it is a finished one a handyman held. */
    jobId?: string | null;
    by: Actor;
    now: Date;
  },
): Promise<ComplaintHandover | null> {
  const turnIds = [...new Set(input.turnIds)];
  if (!turnIds.length) return null;
  const did = await handymanWhoDidTheWork(scope, input.customerPartyId, input.jobId);
  if (!did) return null;
  const rows = await scope.tx
    .select({ id: turns.id, jobId: turns.jobId, media: turns.media, direction: turns.direction })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, turnIds)));
  const inbound = rows.filter((row) => row.direction === 'inbound');
  if (!inbound.length) return null;
  const already = new Set(
    (
      await scope.tx
        .select({ subjectId: events.subjectId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'turn.complaint_passed'),
            inArray(
              events.subjectId,
              inbound.map((row) => row.id),
            ),
          ),
        )
    ).map((row) => row.subjectId),
  );
  // The burst's first message is the first she sent, as the caller listed them, not the first row the database returns.
  const first = turnIds.find((id) => inbound.some((row) => row.id === id))!;
  for (const row of inbound) {
    if (already.has(row.id)) continue;
    if (row.jobId !== did.jobId) {
      // Her photos of the work go with her words, as an attribution moves them.
      const documentIds = inboundDocumentIds(row.media);
      const moved = documentIds.length
        ? await scope.tx
            .update(documents)
            .set({ jobId: did.jobId })
            .where(
              and(
                eq(documents.businessId, scope.businessId),
                inArray(documents.id, documentIds),
                row.jobId
                  ? or(isNull(documents.jobId), eq(documents.jobId, row.jobId))
                  : isNull(documents.jobId),
              ),
            )
            .returning({ id: documents.id })
        : [];
      for (const document of moved)
        await appendEvent(scope, {
          type: 'document.job_attributed',
          actor: input.by,
          subjectId: document.id,
          payload: { jobId: did.jobId },
          idempotencyKey: `document.job_attributed:${document.id}:${did.jobId}:complaint`,
          jobId: did.jobId,
          occurredAt: input.now,
        });
      await scope.tx
        .update(turns)
        .set({ jobId: did.jobId })
        .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, row.id)));
      await appendEvent(scope, {
        type: 'turn.job_attributed',
        actor: input.by,
        subjectId: row.id,
        payload: { jobId: did.jobId },
        idempotencyKey: `turn.job_attributed:${row.id}:${did.jobId}:complaint`,
        jobId: did.jobId,
        occurredAt: input.now,
      });
    }
    await appendEvent(scope, {
      type: 'turn.complaint_passed',
      actor: input.by,
      subjectId: row.id,
      payload: { jobId: did.jobId, contractorPartyId: did.contractorPartyId, burstFirstTurnId: first },
      idempotencyKey: `turn.complaint_passed:${row.id}`,
      jobId: did.jobId,
      occurredAt: input.now,
    });
  }
  await raiseComplaintWithHandyman(scope, {
    turnId: first,
    conversationId: input.conversationId,
    jobId: did.jobId,
    by: input.by,
    at: input.now,
  });
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: did.jobId,
        contractorPartyId: did.contractorPartyId,
        kind: 'complaint',
        subjectId: first,
      },
      dedupeKey: `handyman.complaint:${first}`,
    },
    input.now,
  );
  return {
    jobId: did.jobId,
    contractorPartyId: did.contractorPartyId,
    firstName: greetingFirstName(did.name),
  };
}

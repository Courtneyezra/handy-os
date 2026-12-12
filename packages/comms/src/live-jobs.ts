import { inboundDocumentIds } from './inbound-media';
/**
 * Which job a customer's message is about, and when her desk file opens and closes.
 *
 * One desk file is open per job; a customer may have several enquiries. It opens with a new enquiry, and it closes when that job is
 * done, closed, or cancelled ({@link openFileOfUnendedJob}). Her next message then opens another
 * file and another enquiry. The close is applied here, the next time a message of hers is taken in:
 * the job's stage changes in the lane that owns it, and this is the one place that reads that stage
 * and writes the file.
 *
 * A turn is put on a job in three ways, and never on one that has ended:
 *
 * - The enquiry's own turns name the job the file was opened for until contact transfers to a lead.
 * - A live job (a handyman holds it, stage in {@link LIVE_JOB_STAGES}) takes a turn only when she
 *   has exactly one, or the turn already names that one. It is his. An open file for a different
 *   job is left as it is.
 * - More than one live job, and a turn that names none, is held for Ben with no file and no job
 *   (`turn.held_for_job`), listed once per live job. He puts it on a job that is still live, or
 *   closes the card and the turn stays on no job. Nothing is sent and no model is asked.
 *
 * A turn that names a job which ended before it was read is never left unread there. It is moved:
 * onto her one live job, for that handyman, or, with none or more than one, to the desk, which
 * reads it as a new enquiry.
 */
import { type Actor, type Channel, type JobStage } from '@handy-os/contracts';
import { jobContactPartyId, appendEvent, schema, type BusinessScope } from '@handy-os/db';
import {
  turnWords,
  closeFile,
  openCaseFilesOf,
  saveCaseFile,
  restrictedScopeReview,
  requiresScopeReview,
  scopeReadPending,
  anyScopeReadPending,
  approvedScopeJobIds,
  raiseCommunicationRecovery,
  resolveCommunicationRecovery,
  STARTED_AT_DESK,
  type StoredCaseFile,
} from '@handy-os/desk';
import { and, asc, eq, exists, gte, inArray, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';
import { conversationOf } from './conversations';

const { assignments, caseFiles, documents, events, jobs, turns } = schema;

/** Candidate live stages; liveJobsOf also checks transfer evidence and Ben takeover. */
export const LIVE_JOB_STAGES = [
  'enquiry',
  'scoping',
  'chat_scoping',
  'quoted',
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
] as const satisfies readonly JobStage[];

/** Stages from the customer's acceptance on: a handyman who leads such a job holds it, however he came to it. */
export const ACCEPTED_JOB_STAGES = [
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
] as const satisfies readonly JobStage[];

/** Stages a job has ended in. A turn is never put on such a job, and its desk file is closed. */
export const ENDED_JOB_STAGES = [
  'done',
  'closed',
  'cancelled',
  'not_serviceable',
] as const satisfies readonly JobStage[];

export { turnWords } from '@handy-os/desk';

/**
 * The channels whose sender's address proves who wrote a "Book again". A web form's typed address
 * proves nothing (ruling 126): one that starts with the words is an ordinary enquiry, the reference a
 * note for the desk to confirm. Only the "Book again" turn itself is read this way: what follows it is
 * routed as any other message.
 */
const REPEAT_CHANNELS: readonly Channel[] = ['whatsapp', 'sms', 'email'];

/**
 * The completed job a "Book again" message names (`bookAgainMessage`, @handy-os/contracts), or null.
 * The id is only a hint: the enquiry it opens checks the sender owns that job (`openEnquiryJob`).
 */
export function repeatJobIdOf(turn: {
  channel: Channel;
  subject?: string | null;
  body: string;
}): string | null {
  if (!REPEAT_CHANNELS.includes(turn.channel)) return null;
  return /^Book again with [^\n]*?\(job ([0-9a-f-]{36})\)/i.exec(turnWords(turn))?.[1] ?? null;
}

/** The job, while it has not ended; null when there is none or it is done, closed or cancelled. */
export async function unendedJob(scope: BusinessScope, jobId: string | null): Promise<string | null> {
  if (!jobId) return null;
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, jobId),
        notInArray(jobs.stage, [...ENDED_JOB_STAGES]),
      ),
    );
  return job?.id ?? null;
}

/**
 * The person's open desk file, while its job has not ended. A file whose job has ended is closed as
 * done, so her next message opens a new one, and none is returned.
 */
export async function openFileOfUnendedJob(
  scope: BusinessScope,
  partyId: string,
  about: { by: Actor; now: Date },
): Promise<StoredCaseFile | null> {
  const files = await openCaseFilesOf(scope, partyId, true);
  let first: StoredCaseFile | null = null;
  for (const stored of files) {
    // A landlord's account conversation is no piece of work: nothing new lands on it by default.
    if (stored.file.landlordAccount) continue;
    if (!stored.jobId || (await unendedJob(scope, stored.jobId))) {
      first ??= stored;
      continue;
    }
    const closed = closeFile(stored.file, 'done', { why: 'the job ended' }, { now: () => about.now });
    if (!closed.ok) throw new Error(`the desk file of an ended job could not be closed: ${closed.reason}`);
    await saveCaseFile(scope, stored, about);
  }
  return first;
}

/**
 * Jobs Ben opened for them from the desk that no conversation stands for yet (`startDeskQuote`): what
 * their first message or call is about, where it is not something new.
 */
export async function deskStartedJobsOf(scope: BusinessScope, partyId: string): Promise<{ jobId: string }[]> {
  return scope.tx
    .select({ jobId: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobContactPartyId, partyId),
        notInArray(jobs.stage, [...ENDED_JOB_STAGES]),
        sql`${jobs.scope} @> ${JSON.stringify({ [STARTED_AT_DESK]: true })}::jsonb`,
        notExists(
          scope.tx
            .select({ id: caseFiles.id })
            .from(caseFiles)
            .where(and(eq(caseFiles.businessId, jobs.businessId), eq(caseFiles.jobId, jobs.id))),
        ),
      ),
    );
}

/**
 * Her live jobs, one row each: a live lead, and a stage in {@link LIVE_JOB_STAGES}.
 * Two of them are not a guess about which message is which.
 */
export async function liveJobsOf(
  scope: BusinessScope,
  customerPartyId: string,
  includeHuman = false,
): Promise<{ jobId: string; contractorPartyId: string }[]> {
  // Ben can take over without removing the job's lead assignment.
  if (!includeHuman && (await conversationOf(scope, customerPartyId))?.control === 'human') return [];
  const rows = await scope.tx
    .select({ jobId: jobs.id, contractorPartyId: assignments.contractorPartyId })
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
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobContactPartyId, customerPartyId),
        inArray(jobs.stage, [...LIVE_JOB_STAGES]),
        // A lead from the retired one-at-a-time offers, on a job the customer has not accepted, holds
        // nothing: nobody offers any more, and the desk answers her.
        or(isNull(assignments.offerId), inArray(jobs.stage, [...ACCEPTED_JOB_STAGES])),
        or(
          inArray(jobs.stage, [...ACCEPTED_JOB_STAGES]),
          exists(
            scope.tx
              .select({ id: events.id })
              .from(events)
              .where(
                and(
                  eq(events.businessId, jobs.businessId),
                  eq(events.jobId, jobs.id),
                  eq(events.type, 'conversation.control_changed'),
                  sql`${events.payload}->>'to' = 'handyman'`,
                  gte(events.occurredAt, assignments.assignedAt),
                ),
              ),
          ),
        ),
      ),
    );
  const byJob = new Map<string, { jobId: string; contractorPartyId: string }>();
  for (const row of rows) if (!byJob.has(row.jobId)) byJob.set(row.jobId, row);
  return [...byJob.values()];
}

/**
 * Attribute a turn to a job, once, with the documents it brought that name no job or the job it is
 * moved off. A turn on a job that has not ended is left there, one on a job that has ended is moved,
 * and a job that has ended takes no turn. The event is the same key on a retry, so the row change is
 * not recorded twice.
 */
export async function attributeTurnToJob(
  scope: BusinessScope,
  input: { turnId: string; jobId: string; by: Actor; selected?: boolean },
): Promise<void> {
  const hold = await holdOf(scope, input.turnId);
  const attributionKey = input.selected && hold ? `:hold:${hold.seq}` : '';
  if (!input.by.startsWith('party:')) {
    if (await scopeReadPending(scope, input.turnId)) return;
    if (
      hold &&
      !(await holdDone(scope, hold.turnId)) &&
      (hold.materialReviewRequired || (await requiresScopeReview(scope, hold.turnIds)))
    )
      return;
  }
  const [row] = await scope.tx
    .select({ jobId: turns.jobId, media: turns.media })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  if (
    !row ||
    row.jobId === input.jobId ||
    (!input.selected && (await unendedJob(scope, row.jobId))) ||
    !(await unendedJob(scope, input.jobId))
  )
    return;
  const documentIds = inboundDocumentIds(row.media);
  const moved = documentIds.length
    ? await scope.tx
        .update(documents)
        .set({ jobId: input.jobId })
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.id, documentIds),
            input.selected
              ? undefined
              : row.jobId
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
      payload: { jobId: input.jobId },
      idempotencyKey: `document.job_attributed:${document.id}:${input.jobId}${attributionKey}`,
      jobId: input.jobId,
    });
  await scope.tx
    .update(turns)
    .set({ jobId: input.jobId })
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  await appendEvent(scope, {
    type: 'turn.job_attributed',
    actor: input.by,
    subjectId: input.turnId,
    payload: { jobId: input.jobId },
    idempotencyKey: `turn.job_attributed:${input.turnId}:${input.jobId}${attributionKey}`,
    jobId: input.jobId,
  });
}

/** The hold of the turns a message held for Ben is made of, if any of them is held: its first turn names it. */
async function holdOf(
  scope: BusinessScope,
  turnId: string,
): Promise<{
  turnId: string;
  jobIds: string[];
  turnIds: string[];
  since: Date;
  seq: number;
  materialReviewRequired?: boolean;
} | null> {
  const [row] = await scope.tx
    .select({
      subjectId: events.subjectId,
      payload: events.payload,
      occurredAt: events.occurredAt,
      seq: events.seq,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.held_for_job'),
        sql`${events.payload}->'turnIds' ? ${turnId}`,
      ),
    )
    .orderBy(sql`${events.seq} desc`)
    .limit(1);
  if (!row) return null;
  const payload = row.payload as { jobIds: string[]; turnIds: string[]; materialReviewRequired?: boolean };
  return {
    turnId: row.subjectId,
    jobIds: payload.jobIds,
    turnIds: payload.turnIds,
    since: row.occurredAt,
    seq: row.seq,
    materialReviewRequired: payload.materialReviewRequired,
  };
}

/** Whether a turn is held for Ben, or was and has been put on a job: either way the desk does not read it. */
export async function heldForJob(scope: BusinessScope, turnId: string): Promise<boolean> {
  return !!(await holdOf(scope, turnId));
}

/**
 * Hold turns that name no job, for Ben, between her live jobs. Nothing is kept but the turns, with
 * no job, and the event that says so: no desk file is opened. The first turn names the hold.
 */
export async function holdForWhichJob(
  scope: BusinessScope,
  input: { turnIds: readonly string[]; jobIds?: readonly string[]; by: Actor },
): Promise<boolean> {
  const [first] = input.turnIds;
  if (!first) return false;
  const previous = await holdOf(scope, first);
  if (previous && (await readHeldTurn(scope, first))?.attributedJobId) {
    const selections = await scope.tx
      .select({ actor: events.actor })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, previous.turnId),
          eq(events.type, 'turn.job_attributed'),
        ),
      );
    if (selections.some((row) => row.actor.startsWith('party:'))) return false;
  }
  const materialReviewRequired = await requiresScopeReview(scope, input.turnIds);
  if (previous && !materialReviewRequired) return true;
  if (previous && (await holdDone(scope, previous.turnId))) return false;
  if (previous?.materialReviewRequired && input.turnIds.every((id) => previous.turnIds.includes(id))) {
    const sources = await scope.tx
      .select({ jobId: turns.jobId, media: turns.media })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, [...input.turnIds])));
    const ids = sources.flatMap((row) => inboundDocumentIds(row.media));
    const attached = ids.length
      ? await scope.tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              eq(documents.businessId, scope.businessId),
              inArray(documents.id, ids),
              sql`${documents.jobId} is not null`,
            ),
          )
      : [];
    if (sources.every((row) => !row.jobId) && !attached.length) return true;
  }
  if (!input.jobIds && !materialReviewRequired) return false;
  let jobIds = [...new Set([...(input.jobIds ?? []), ...(previous?.jobIds ?? [])])];
  if (materialReviewRequired) {
    const [source] = await scope.tx
      .select({ partyId: schema.conversations.partyId })
      .from(turns)
      .innerJoin(
        schema.conversations,
        and(
          eq(schema.conversations.businessId, turns.businessId),
          eq(schema.conversations.id, turns.conversationId),
        ),
      )
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, first)));
    if (!source) return false;
    const live = await liveJobsOf(scope, source.partyId, true);
    const multipleJobs = live.length > 1 || jobIds.length > 1;
    if (!input.jobIds && !multipleJobs) return false;
    if (multipleJobs) {
      const approved = await approvedScopeJobIds(scope, first);
      jobIds = [...new Set([...jobIds, ...live.map((job) => job.jobId), ...approved])];
    }
  }
  const attributed = await scope.tx
    .select({ id: turns.id, jobId: turns.jobId, media: turns.media })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(turns.id, [...input.turnIds]),
        sql`${turns.jobId} is not null`,
      ),
    );
  const mediaRows = await scope.tx
    .select({ media: turns.media })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, [...input.turnIds])));
  const documentIds = mediaRows.flatMap((row) => inboundDocumentIds(row.media));
  if (documentIds.length) {
    const attached = await scope.tx
      .select({ id: documents.id, jobId: documents.jobId })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          inArray(documents.id, documentIds),
          sql`${documents.jobId} is not null`,
        ),
      );
    for (const document of attached) {
      await scope.tx
        .update(documents)
        .set({ jobId: null })
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
      await appendEvent(scope, {
        type: 'document.job_unattributed',
        actor: input.by,
        subjectId: document.id,
        payload: { jobId: document.jobId! },
        idempotencyKey: `document.job_unattributed:${first}:${document.id}`,
      });
    }
  }
  for (const turn of attributed) {
    await scope.tx
      .update(turns)
      .set({ jobId: null })
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turn.id)));
    await appendEvent(scope, {
      type: 'turn.job_unattributed',
      actor: input.by,
      subjectId: turn.id,
      payload: { jobId: turn.jobId! },
      idempotencyKey: `turn.job_unattributed:scope-review:${turn.id}`,
    });
  }
  await appendEvent(scope, {
    type: 'turn.held_for_job',
    actor: input.by,
    subjectId: first,
    payload: { jobIds, turnIds: [...input.turnIds], materialReviewRequired },
    idempotencyKey: previous
      ? `turn.held_for_job:scope:${first}:${input.turnIds.at(-1)}:${previous.seq}`
      : `turn.held_for_job:${first}`,
  });
  return true;
}

/** The idempotency key's stem for a burst joined to a hold still waiting for Ben (`joinWhichJobHold`). */
const JOINED_HOLD = 'turn.held_for_job:join:';

/**
 * Join later turns to a message held for Ben that is still waiting, unplaced: they wait with it, one
 * hold, and land with it on the job he or the customer picks. False, and nothing joined, when the
 * hold is no longer waiting or a turn is already on a job.
 */
export async function joinWhichJobHold(
  scope: BusinessScope,
  input: { heldTurnId: string; turnIds: readonly string[]; jobIds?: readonly string[]; by: Actor },
): Promise<boolean> {
  const hold = await holdOf(scope, input.heldTurnId);
  if (!hold) return false;
  const held = await readHeldTurn(scope, hold.turnId);
  if (!held || held.attributedJobId) return false;
  const added = input.turnIds.filter((id) => !hold.turnIds.includes(id));
  if (!added.length) return true;
  const rows = await scope.tx
    .select({ id: turns.id, jobId: turns.jobId })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, added)));
  if (rows.length !== added.length || rows.some((row) => row.jobId)) return false;
  for (const id of added) if (await holdOf(scope, id)) return false;
  await appendEvent(scope, {
    type: 'turn.held_for_job',
    actor: input.by,
    subjectId: hold.turnId,
    payload: {
      jobIds: [...new Set([...hold.jobIds, ...(input.jobIds ?? [])])],
      turnIds: [...hold.turnIds, ...added],
      ...(hold.materialReviewRequired !== undefined
        ? { materialReviewRequired: hold.materialReviewRequired }
        : {}),
    },
    idempotencyKey: `${JOINED_HOLD}${hold.turnId}:${added.at(-1)}`,
  });
  return true;
}

/**
 * The turns a hold was raised with, before any later burst joined it (`joinWhichJobHold`): the
 * message its reply answered. Null when nothing has joined it.
 */
export async function holdBeforeJoins(scope: BusinessScope, heldTurnId: string): Promise<string[] | null> {
  const hold = await holdOf(scope, heldTurnId);
  if (!hold) return null;
  const rows = await scope.tx
    .select({ payload: events.payload, key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.held_for_job'),
        eq(events.subjectId, hold.turnId),
      ),
    )
    .orderBy(sql`${events.seq} desc`);
  if (!rows.some((row) => row.key.startsWith(JOINED_HOLD))) return null;
  const raised = rows.find((row) => !row.key.startsWith(JOINED_HOLD));
  return raised ? (raised.payload as { turnIds: string[] }).turnIds : null;
}

/** Whether Ben has closed the card of the hold its first turn names, without putting it on a job. */
async function holdDone(scope: BusinessScope, turnId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.hold_done'),
        eq(events.subjectId, turnId),
      ),
    )
    .limit(1);
  return !!row;
}

/** Every message held for Ben, not yet put on a job nor closed by him: one row per live job it was held between. */
export async function whichJobHolds(
  scope: BusinessScope,
): Promise<{ jobId: string; turnId: string; since: string }[]> {
  const rows = await scope.tx
    .select({
      turnId: events.subjectId,
      payload: events.payload,
      occurredAt: events.occurredAt,
      jobId: turns.jobId,
    })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.held_for_job')))
    .orderBy(asc(events.seq));
  const latest = [...new Map(rows.map((row) => [row.turnId, row])).values()];
  const open = [];
  for (const row of latest) {
    if (await holdDone(scope, row.turnId)) continue;
    if (row.jobId) {
      const held = await readHeldTurn(scope, row.turnId);
      if (!held) continue;
      if (!held.attributedJobId) {
        open.push({ ...row, payload: { jobIds: held.jobIds } });
        continue;
      }
      const [recovery] = await scope.tx
        .select({ id: schema.exceptions.id })
        .from(schema.exceptions)
        .where(
          and(
            eq(schema.exceptions.businessId, scope.businessId),
            eq(schema.exceptions.publicKey, `held:communication:unresolved_hold:which-job:${row.turnId}`),
          ),
        )
        .limit(1);
      if (recovery) continue;
      open.push({ ...row, payload: { jobIds: [row.jobId] } });
    } else {
      const held = await readHeldTurn(scope, row.turnId);
      if (held) open.push({ ...row, payload: { jobIds: held.jobIds } });
    }
  }
  return open.flatMap(({ turnId, payload, occurredAt }) =>
    (payload as { jobIds: string[] }).jobIds.map((jobId) => ({
      jobId,
      turnId,
      since: occurredAt.toISOString(),
    })),
  );
}

/**
 * A message held for Ben, as the desk reads it to decide: her words, oldest first, with how many
 * photos each brought, the jobs it was held between, and which of them are still live and so can
 * take it. Null when the turn names no hold still waiting. For the desk only: a handyman is never
 * shown it until it is put on his job.
 */
export async function readHeldTurn(
  scope: BusinessScope,
  turnId: string,
): Promise<{
  turnId: string;
  jobIds: string[];
  liveJobIds: string[];
  attributedJobId?: string;
  materialReviewRequired: boolean;
  messages: { id: string; at: Date; channel: string; body: string; photos: number }[];
} | null> {
  const hold = await holdOf(scope, turnId);
  if (!hold || hold.turnId !== turnId || (await holdDone(scope, turnId))) return null;
  const rows = await scope.tx
    .select({
      id: turns.id,
      at: turns.occurredAt,
      channel: turns.channel,
      body: turns.body,
      subject: turns.subject,
      media: turns.media,
      jobId: turns.jobId,
    })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, hold.turnIds)))
    .orderBy(asc(turns.occurredAt), asc(turns.id));
  let attributedJobId = rows.find((row) => row.id === turnId)?.jobId;
  if (attributedJobId && (await anyScopeReadPending(scope, hold.turnIds))) {
    const selections = await scope.tx
      .select({ actor: events.actor })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, turnId),
          eq(events.type, 'turn.job_attributed'),
        ),
      );
    if (!selections.some((row) => row.actor.startsWith('party:'))) attributedJobId = null;
  }
  if (attributedJobId === undefined) return null;
  const materialReviewRequired =
    hold.materialReviewRequired ||
    (await requiresScopeReview(scope, hold.turnIds)) ||
    (!!attributedJobId &&
      (await materialReviewForJob(scope, attributedJobId, rows.map(turnWords).join('\n'))));
  if (attributedJobId && !materialReviewRequired && !(await anyScopeReadPending(scope, hold.turnIds)))
    return null;
  const jobIds = attributedJobId
    ? [attributedJobId]
    : [
        ...new Set([
          ...hold.jobIds,
          ...(materialReviewRequired && hold.jobIds.length > 1
            ? await approvedScopeJobIds(scope, turnId)
            : []),
        ]),
      ];
  const live = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(jobs.id, jobIds),
        inArray(jobs.stage, [...LIVE_JOB_STAGES]),
      ),
    );
  return {
    turnId,
    ...(attributedJobId ? { attributedJobId } : {}),
    materialReviewRequired,
    jobIds,
    liveJobIds: (attributedJobId ? [] : jobIds).filter((jobId) => live.some((job) => job.id === jobId)),
    messages: rows.map((row) => ({
      id: row.id,
      at: row.at,
      channel: row.channel,
      body: turnWords(row),
      photos: inboundDocumentIds(row.media).length,
    })),
  };
}

export async function unresolvedJobHolds(scope: BusinessScope, conversationId: string, channel: Channel) {
  const rows = await scope.tx
    .select({ turnId: events.subjectId, payload: events.payload })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.held_for_job'),
        eq(turns.conversationId, conversationId),
        eq(turns.channel, channel),
      ),
    )
    .orderBy(sql`${events.seq} desc`);
  const held = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.turnId)) continue;
    seen.add(row.turnId);
    const item = await readHeldTurn(scope, row.turnId);
    if (item && !item.attributedJobId)
      held.push({ ...item, turnIds: (row.payload as { turnIds: string[] }).turnIds });
  }
  return held;
}

async function materialReviewForJob(scope: BusinessScope, jobId: string, words: string): Promise<boolean> {
  const { quoteLines, quoteVersions, quotes } = schema;
  const titles = await scope.tx
    .select({ title: quoteLines.description })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(jobs.id, jobId),
        eq(quoteVersions.scopeVersion, jobs.scopeVersion),
        inArray(quoteVersions.status, ['draft', 'approved', 'held', 'offered']),
      ),
    );
  return (
    restrictedScopeReview(
      words,
      titles.map((row) => row.title),
    ) !== null
  );
}

export type RouteHeldTurnResult = 'routed' | 'absent' | 'not_listed';

/**
 * Ben's answer to a held message: its turns, and their documents, go on the job he picked, and the
 * routing obligation ends. Material review remains for the current human owner. A job the hold did
 * not list, or one no longer live, is refused. Nothing is sent to the customer.
 */
export async function routeHeldTurn(
  scope: BusinessScope,
  input: { turnId: string; jobId: string; by: Actor },
): Promise<RouteHeldTurnResult> {
  const [job] = await scope.tx
    .select({ customerPartyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('no key update');
  if (!job) return 'not_listed';
  await scope.tx
    .select({ id: schema.parties.id })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)))
    .for('update');
  const held = await readHeldTurn(scope, input.turnId);
  if (!held || held.attributedJobId) return 'absent';
  if (!held.liveJobIds.includes(input.jobId)) return 'not_listed';
  if (
    !input.by.startsWith('party:') &&
    (held.materialReviewRequired ||
      (await anyScopeReadPending(
        scope,
        held.messages.map((message) => message.id),
      )))
  )
    return 'absent';
  for (const message of held.messages)
    await attributeTurnToJob(scope, { turnId: message.id, jobId: input.jobId, by: input.by, selected: true });
  if (
    held.materialReviewRequired ||
    (await materialReviewForJob(scope, input.jobId, held.messages.map((message) => message.body).join('\n')))
  ) {
    const [source] = await scope.tx
      .select({ conversationId: turns.conversationId })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
    if (source)
      await raiseCommunicationRecovery(scope, {
        conversationId: source.conversationId,
        jobId: input.jobId,
        turnId: input.turnId,
        sourceId: `which-job:${input.turnId}`,
        failureKind: 'unresolved_hold',
        by: input.by,
      });
  }
  if (input.by.startsWith('party:'))
    await appendEvent(scope, {
      type: 'turn.job_attributed',
      actor: input.by,
      subjectId: input.turnId,
      payload: {
        jobId: input.jobId,
        scopeReadPending: await anyScopeReadPending(
          scope,
          held.messages.map((message) => message.id),
        ),
      },
      idempotencyKey: `turn.job_attributed:owner:${input.turnId}:${input.jobId}`,
      jobId: input.jobId,
    });
  return 'routed';
}

/**
 * Closing an unassigned hold leaves its turns on no job. An attributed material hold instead
 * requires the current owner's disposition note through recovery. Nothing is sent to the customer.
 */
export async function closeHeldTurn(
  scope: BusinessScope,
  input: { turnId: string; by: Actor; note?: string },
): Promise<'done' | 'absent'> {
  let held = await readHeldTurn(scope, input.turnId);
  if (!held) return 'absent';
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, held.jobIds)))
    .orderBy(asc(jobs.id))
    .for('no key update');
  const [conversation] = await scope.tx
    .select({ partyId: schema.conversations.partyId })
    .from(schema.conversations)
    .innerJoin(
      turns,
      and(
        eq(turns.businessId, schema.conversations.businessId),
        eq(turns.conversationId, schema.conversations.id),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  if (!conversation) return 'absent';
  await scope.tx
    .select({ id: schema.parties.id })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, conversation.partyId)))
    .for('update');
  held = await readHeldTurn(scope, input.turnId);
  if (!held) return 'absent';
  const [source] = await scope.tx
    .select({ jobId: turns.jobId, conversationId: turns.conversationId })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  if (source?.jobId) {
    if (!input.note?.trim()) return 'absent';
    const recovery = await raiseCommunicationRecovery(scope, {
      conversationId: source.conversationId,
      jobId: source.jobId,
      turnId: input.turnId,
      sourceId: `which-job:${input.turnId}`,
      failureKind: 'unresolved_hold',
      by: input.by,
    });
    return (await resolveCommunicationRecovery(scope, {
      row: recovery,
      by: input.by,
      note: input.note,
      at: new Date(),
    }))
      ? 'done'
      : 'absent';
  }
  await appendEvent(scope, {
    type: 'turn.hold_done',
    actor: input.by,
    subjectId: input.turnId,
    payload: {},
    idempotencyKey: `turn.hold_done:${input.turnId}`,
  });
  return 'done';
}

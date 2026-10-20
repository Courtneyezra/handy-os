import { and, eq, gt, min, inArray, isNull } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';
import { coveredByReply, upgradeCaseFile, type CaseFile } from './case-file';
import { restrictedScopeReview, turnWords } from './requests';

export async function hasPendingQuoteInput(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
): Promise<boolean> {
  const { jobs, parties, conversations, turns, events, caseFiles } = schema;
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) return true;
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.customerPartyId)))
    .for('update');
  const [boundary] = await scope.tx
    .select({ seq: min(events.seq) })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.subjectId, versionId)));
  if (!boundary?.seq) return true;
  const inbound = await scope.tx
    .select({
      id: turns.id,
      conversationId: turns.conversationId,
      jobId: turns.jobId,
      conversationJobId: conversations.jobId,
      payload: events.payload,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        eq(conversations.partyId, job.customerPartyId),
        gt(events.seq, boundary.seq),
      ),
    );
  const records = await scope.tx
    .select({ conversationId: caseFiles.conversationId, record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)));
  if (
    records.some((record) => {
      const file = upgradeCaseFile(record.record as unknown as CaseFile);
      return file.held.some((item) => item.reason.startsWith('scope_changed:'));
    })
  )
    return true;
  const recoveries = await scope.tx
    .select({ context: schema.exceptions.context })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        eq(schema.exceptions.jobId, jobId),
        isNull(schema.exceptions.resolvedAt),
      ),
    );
  if (
    recoveries.some((row) =>
      (row.context as { recovery?: { sourceId: string } }).recovery?.sourceId.startsWith('which-job:'),
    )
  )
    return true;
  const holds = await scope.tx
    .select({ id: events.subjectId, payload: events.payload })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.held_for_job')));
  const done = await scope.tx
    .select({ id: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.hold_done')));
  const heldIds = holds.flatMap((hold) => (hold.payload as { turnIds: string[] }).turnIds);
  const heldTurns = heldIds.length
    ? await scope.tx
        .select({ id: turns.id, body: turns.body, subject: turns.subject, channel: turns.channel })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, heldIds)))
    : [];
  // A turn the intake held for its opt-out or preference reading had its scope reviewed there: a
  // material change is a scope_changed hold above, so the turn is no longer pending quote input.
  const diverted = new Set(
    (inbound.length
      ? await scope.tx
          .select({ id: events.subjectId, payload: events.payload })
          .from(events)
          .where(
            and(
              eq(events.businessId, scope.businessId),
              eq(events.type, 'router.decided'),
              inArray(
                events.subjectId,
                inbound.map((input) => input.id),
              ),
            ),
          )
      : []
    )
      .filter((decision) => {
        const payload = decision.payload as { action?: string; arguments?: { blocked?: boolean } };
        return payload.action === 'communication.classified' && payload.arguments?.blocked === true;
      })
      .map((decision) => decision.id),
  );
  return inbound.some((input) => {
    if (diverted.has(input.id)) return false;
    const hold = holds.find((hold) => (hold.payload as { turnIds: string[] }).turnIds.includes(input.id));
    if (hold) {
      if (done.some((closed) => closed.id === hold.id)) return false;
      if (input.jobId) {
        const ids = (hold.payload as { turnIds: string[] }).turnIds;
        return (
          input.jobId === jobId &&
          ((hold.payload as { materialReviewRequired?: boolean }).materialReviewRequired ??
            restrictedScopeReview(
              heldTurns
                .filter((turn) => ids.includes(turn.id))
                .map(turnWords)
                .join('\n'),
            ) !== null)
        );
      }
      return (hold.payload as { jobIds: string[] }).jobIds.includes(jobId);
    }
    const candidates = (input.payload as { candidateJobIds?: string[] }).candidateJobIds;
    const relevant = input.jobId
      ? input.jobId === jobId
      : candidates?.length
        ? candidates.includes(jobId)
        : input.conversationJobId === jobId;
    return (
      relevant &&
      !records.some((record) => {
        const file = upgradeCaseFile(record.record as unknown as CaseFile);
        const turn = file.turns.find((turn) => turn.id === input.id);
        return !!turn && (!!turn.handledBy || coveredByReply(file, turn));
      })
    );
  });
}

export async function unresolvedAttributionPreflight(scope: BusinessScope): Promise<
  {
    turnId: string;
    conversationId: string;
    status: 'UNKNOWN';
    requiredEvidence: 'explicit_attribution_or_recorded_candidates_or_hold_and_owner_disposition';
  }[]
> {
  const { turns, events, caseFiles } = schema;
  const inbound = await scope.tx
    .select({ id: turns.id, conversationId: turns.conversationId, payload: events.payload })
    .from(turns)
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.direction, 'inbound')));
  const rows = await scope.tx
    .select({ id: turns.id, jobId: turns.jobId })
    .from(turns)
    .where(eq(turns.businessId, scope.businessId));
  const holds = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.held_for_job')));
  const records = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(eq(caseFiles.businessId, scope.businessId));
  return inbound
    .filter((input) => {
      if (rows.some((row) => row.id === input.id && row.jobId)) return false;
      if ((input.payload as { candidateJobIds?: string[] }).candidateJobIds?.length) return false;
      if (holds.some((hold) => (hold.payload as { turnIds: string[] }).turnIds.includes(input.id)))
        return false;
      return !records.some((record) =>
        upgradeCaseFile(record.record as unknown as CaseFile).turns.some(
          (turn) =>
            turn.id === input.id &&
            (!!turn.handledBy || coveredByReply(upgradeCaseFile(record.record as unknown as CaseFile), turn)),
        ),
      );
    })
    .map((input) => ({
      turnId: input.id,
      conversationId: input.conversationId,
      status: 'UNKNOWN' as const,
      requiredEvidence: 'explicit_attribution_or_recorded_candidates_or_hold_and_owner_disposition' as const,
    }));
}

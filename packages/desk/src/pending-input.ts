import { and, asc, eq, exists, gt, min, inArray, isNull, or, sql } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';
import { coveredByReply, upgradeCaseFile, type CaseFile } from './case-file';
import { restrictedScopeReview, turnWords } from './requests';
import { recordAgentDecision } from './decision-log';

export async function approvedScopeJobIds(scope: BusinessScope, turnId: string): Promise<string[]> {
  const { turns, conversations, jobs, quotes, quoteVersions } = schema;
  const rows = await scope.tx
    .select({ id: jobs.id })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.businessId, conversations.businessId), eq(jobs.customerPartyId, conversations.partyId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.id, turnId),
        exists(
          scope.tx
            .select({ id: quotes.id })
            .from(quotes)
            .innerJoin(
              quoteVersions,
              and(eq(quoteVersions.businessId, quotes.businessId), eq(quoteVersions.quoteId, quotes.id)),
            )
            .where(
              and(
                eq(quotes.businessId, jobs.businessId),
                eq(quotes.jobId, jobs.id),
                eq(quoteVersions.scopeVersion, jobs.scopeVersion),
                inArray(quoteVersions.status, ['approved', 'offered']),
              ),
            ),
        ),
      ),
    );
  return rows.map((row) => row.id);
}

export async function scopeReadPending(scope: BusinessScope, turnId: string): Promise<boolean> {
  const rows = await scope.tx
    .select({ type: schema.events.type, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, turnId),
        inArray(schema.events.type, ['turn.recorded', 'router.decided']),
      ),
    );
  return (
    rows.some(
      (row) =>
        row.type === 'turn.recorded' &&
        (row.payload as { scopeReadersRequired?: boolean }).scopeReadersRequired === true,
    ) &&
    !rows.some(
      (row) =>
        (row.payload as { arguments?: { scopeReadComplete?: boolean } }).arguments?.scopeReadComplete ===
        true,
    )
  );
}

export async function completeScopeRead(scope: BusinessScope, turnIds: readonly string[]): Promise<void> {
  for (const turnId of turnIds) {
    if (!(await scopeReadPending(scope, turnId))) continue;
    await recordAgentDecision(scope, {
      turnId,
      agent: 'router',
      action: 'scope.read',
      autonomy: 'auto',
      arguments: { scopeReadComplete: true },
      rationale: 'both scope readers completed the source reading',
      idempotencyKey: `scope-read:${turnId}`,
    });
  }
}

export async function recordScopeAmendment(scope: BusinessScope, turnIds: readonly string[]): Promise<void> {
  for (const turnId of turnIds) {
    const key = `scope-amendment:${turnId}`;
    const [existing] = await scope.tx
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.idempotencyKey, `agent.decided:${key}`),
        ),
      );
    if (existing) continue;
    await recordAgentDecision(scope, {
      turnId,
      agent: 'router',
      action: 'scope.amendment',
      autonomy: 'auto',
      arguments: { scopeAmendment: true },
      rationale: 'a reader identified changed or withdrawn work requiring scope review',
      idempotencyKey: key,
    });
  }
}

export async function requiresScopeReview(
  scope: BusinessScope,
  turnIds: readonly string[],
): Promise<boolean> {
  if (!turnIds.length) return false;
  const sources = await scope.tx
    .select({ channel: schema.turns.channel, subject: schema.turns.subject, body: schema.turns.body })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), inArray(schema.turns.id, [...turnIds])))
    .orderBy(asc(schema.turns.occurredAt), asc(schema.turns.id));
  if (restrictedScopeReview(sources.map(turnWords).join('\n')) !== null) return true;
  const readings = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'router.decided'),
        inArray(schema.events.subjectId, [...turnIds]),
      ),
    );
  return readings.some(
    (row) => (row.payload as { arguments?: { scopeAmendment?: boolean } }).arguments?.scopeAmendment === true,
  );
}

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
  const boundarySeq = boundary?.seq;
  if (boundarySeq == null) return true;
  const inbound = await scope.tx
    .select({
      id: turns.id,
      seq: events.seq,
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
        or(gt(events.seq, boundarySeq), sql`${events.payload}->>'scopeReadersRequired' = 'true'`),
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
  const holdRows = await scope.tx
    .select({ id: events.subjectId, payload: events.payload })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.held_for_job')))
    .orderBy(asc(events.seq));
  const holds = [...new Map(holdRows.map((row) => [row.id, row])).values()];
  const done = await scope.tx
    .select({ id: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.hold_done')));
  const heldIds = holds.flatMap((hold) => (hold.payload as { turnIds: string[] }).turnIds);
  const heldTurns = heldIds.length
    ? await scope.tx
        .select({ id: turns.id, jobId: turns.jobId })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, heldIds)))
    : [];
  const selections = await scope.tx
    .select({ turnId: events.subjectId, actor: events.actor })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'turn.job_attributed')));
  const ownerSelections = new Set(
    selections.filter((row) => row.actor.startsWith('party:')).map((row) => row.turnId),
  );
  const materialHolds = new Set<string>();
  const scopeJobIds = new Map<string, string[]>();
  for (const hold of holds) {
    const payload = hold.payload as { jobIds: string[]; turnIds: string[]; materialReviewRequired?: boolean };
    if (payload.materialReviewRequired || (await requiresScopeReview(scope, payload.turnIds))) {
      materialHolds.add(hold.id);
      if (payload.jobIds.length > 1) scopeJobIds.set(hold.id, await approvedScopeJobIds(scope, hold.id));
    }
  }
  if (
    holds.some((hold) => {
      if (!materialHolds.has(hold.id) || done.some((closed) => closed.id === hold.id)) return false;
      const payload = hold.payload as { jobIds: string[]; turnIds: string[] };
      const attributed = heldTurns.find((turn) => turn.id === hold.id)?.jobId;
      return attributed
        ? attributed === jobId
        : payload.jobIds.includes(jobId) || scopeJobIds.get(hold.id)?.includes(jobId);
    })
  )
    return true;
  const scopeReadsDone = new Set<string>();
  const pendingJobIds = new Map<string, string[]>();
  for (const input of inbound) {
    if (!(await scopeReadPending(scope, input.id))) scopeReadsDone.add(input.id);
    else pendingJobIds.set(input.id, await approvedScopeJobIds(scope, input.id));
  }
  return inbound.some((input) => {
    const hold = holds.find((hold) => (hold.payload as { turnIds: string[] }).turnIds.includes(input.id));
    if (hold) {
      if (done.some((closed) => closed.id === hold.id)) return false;
      if (input.jobId) {
        if (!scopeReadsDone.has(input.id) && !ownerSelections.has(hold.id))
          return (
            (hold.payload as { jobIds: string[] }).jobIds.includes(jobId) ||
            scopeJobIds.get(hold.id)?.includes(jobId)
          );
        return input.jobId === jobId && (!scopeReadsDone.has(input.id) || materialHolds.has(hold.id));
      }
      return (hold.payload as { jobIds: string[] }).jobIds.includes(jobId);
    }
    const candidates = (input.payload as { candidateJobIds?: string[] }).candidateJobIds;
    if (
      (input.payload as { scopeReadersRequired?: boolean }).scopeReadersRequired &&
      !scopeReadsDone.has(input.id)
    )
      return (
        ((input.payload as { candidateJobIds?: string[] }).candidateJobIds ?? []).includes(jobId) ||
        pendingJobIds.get(input.id)?.includes(jobId)
      );
    if (input.seq <= boundarySeq) return false;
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

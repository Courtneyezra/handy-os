import {
  and,
  asc,
  eq,
  exists,
  gt,
  gte,
  min,
  inArray,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { DESK_INBOUND_TOPIC } from '@handy-os/contracts';
import { contactOfJob, jobInvolves, notLandlordJoin, schema, type BusinessScope } from '@handy-os/db';
import { coveredByReply, SCOPE_CHANGED_HOLD, upgradeCaseFile, type CaseFile } from './case-file';
import { restrictedScopeReview, turnWords } from './requests';
import { recordAgentDecision } from './decision-log';

export async function approvedScopeJobIds(scope: BusinessScope, turnId: string): Promise<string[]> {
  return (await approvedScopeJobs(scope, [turnId])).map((row) => row.id);
}

async function approvedScopeJobs(scope: BusinessScope, turnIds: readonly string[]) {
  if (!turnIds.length) return [];
  const { turns, conversations, jobs, quotes, quoteVersions } = schema;
  const rows = await scope.tx
    .select({ id: jobs.id, turnId: turns.id })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, conversations.businessId), jobInvolves(conversations.partyId)))
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(turns.id, [...turnIds]),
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
  return rows;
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

/** Whether any of the turns still waits for its scope read. One query at a time: they share one transaction. */
export async function anyScopeReadPending(
  scope: BusinessScope,
  turnIds: readonly string[],
): Promise<boolean> {
  for (const turnId of turnIds) if (await scopeReadPending(scope, turnId)) return true;
  return false;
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

/**
 * Whether a person is checking a change to this job's quoted work: a `scope_changed:` item is held
 * on one of its conversations. While one is, the quote is hidden from the customer and cannot be
 * paid (`hasPendingQuoteInput`), and Ben has the `quote_frozen` card for it (`raiseConversationHolds`).
 */
export async function quoteHeldForPerson(scope: BusinessScope, jobId: string): Promise<boolean> {
  const records = await scope.tx
    .select({ record: schema.caseFiles.record })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, jobId)));
  return records.some((row) =>
    upgradeCaseFile(row.record as unknown as CaseFile).held.some((item) =>
      item.reason.startsWith(SCOPE_CHANGED_HOLD),
    ),
  );
}

/**
 * Whether a customer on this job has been asked whether to update the price approved at `approvedAt` and
 * has not written since (`CaseFile.requoteAskedTurnId`). A price approved after what the question answers
 * is not the one asked about.
 */
export async function quoteUpdateAsked(
  scope: BusinessScope,
  jobId: string,
  approvedAt: Date,
): Promise<boolean> {
  const { caseFiles, turns } = schema;
  const records = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)));
  const askedAt = records.flatMap(
    (row) => upgradeCaseFile(row.record as unknown as CaseFile).requoteAskedTurnId ?? [],
  );
  if (!askedAt.length) return false;
  const asked = await scope.tx
    .select({ conversationId: turns.conversationId, occurredAt: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(turns.id, askedAt),
        gte(turns.occurredAt, approvedAt),
      ),
    );
  // The question stays open until her yes or no (two days), so "has not written since" is checked here:
  // her unrelated message must not hold an unsent price behind a question she may never answer.
  for (const question of asked) {
    const wrote = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, question.conversationId),
          eq(turns.direction, 'inbound'),
          notLandlordJoin,
          gt(turns.occurredAt, question.occurredAt),
        ),
      )
      .limit(1);
    if (!wrote.length) return true;
  }
  return false;
}

/**
 * Whether a turn is a call that asked for nothing: no words are on record, and none are awaited. A call of
 * no length has none to come; any other counts until the desk stops waiting for its transcript, which takes
 * it off the queue. Once a quote has gone nothing answers a silent call or marks it handled, so counted as
 * a message it would hide the quote until our next reply.
 */
function silentCall(scope: BusinessScope): SQL<boolean> {
  const { turns, events, eventOutbox, bridgeCalls } = schema;
  const noLength = scope.tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, turns.businessId),
        eq(bridgeCalls.turnId, turns.id),
        eq(bridgeCalls.durationSeconds, 0),
      ),
    );
  const onTheQueue = scope.tx
    .select({ id: eventOutbox.id })
    .from(eventOutbox)
    .innerJoin(events, and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)))
    .where(
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectTable, 'turns'),
        eq(events.subjectId, turns.id),
        eq(eventOutbox.topic, DESK_INBOUND_TOPIC),
        eq(eventOutbox.status, 'pending'),
      ),
    );
  return sql<boolean>`${and(
    eq(turns.channel, 'call'),
    eq(turns.body, ''),
    or(exists(noLength), notExists(onTheQueue)),
  )}`;
}

/**
 * Whether anything the customer sent still stands between this version and a decision on it: an
 * unread or unanswered message, a possible change of scope held for a person, a message nobody has
 * placed on a job. True hides the version from the customer's page, stops its checkout, its
 * handyman notices and every decision the price writer takes on it.
 *
 * It locks the job and then the customer, the lock inbound recording takes, so the answer holds
 * until the caller's transaction ends. A caller that writes on the answer needs this one; a caller
 * that only shows it reads `pendingQuoteInputs`.
 *
 * `answering` names the customer turns the desk is answering right now. They are left out of the
 * reading, so the desk can tell the customer where her link will stand once its reply has gone. A
 * turn that is held, for a job or for a person, still counts whatever is passed.
 */
export async function hasPendingQuoteInput(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
  options: { answering?: readonly string[] } = {},
): Promise<boolean> {
  const { jobs, parties } = schema;
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) return true;
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, peopleOf(job))))
    .orderBy(parties.id)
    .for('update');
  return (await pendingQuoteInputs(scope, [{ jobId, versionId }], options)).has(versionId);
}

/**
 * `hasPendingQuoteInput` for many versions at once, as a reading that locks nothing: the ids of the
 * versions with something standing in their way. For what a screen shows. A screen that locked its
 * jobs and customers in its own order deadlocked with the other reads of the same page, and the
 * number of queries here does not grow with the number of versions.
 */
export async function pendingQuoteInputs(
  scope: BusinessScope,
  asked: readonly { jobId: string; versionId: string }[],
  options: { answering?: readonly string[] } = {},
): Promise<Set<string>> {
  const pending = new Set<string>();
  if (!asked.length) return pending;
  const { jobs, conversations, turns, events, caseFiles } = schema;
  const customers = new Map(
    (
      await scope.tx
        .select({ id: jobs.id, customerPartyId: jobs.customerPartyId, tenantPartyId: jobs.tenantPartyId })
        .from(jobs)
        .where(
          and(
            eq(jobs.businessId, scope.businessId),
            inArray(
              jobs.id,
              asked.map((one) => one.jobId),
            ),
          ),
        )
    ).map((job) => [job.id, peopleOf(job)]),
  );
  const boundaries = new Map(
    (
      await scope.tx
        .select({ id: events.subjectId, seq: min(events.seq) })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(
              events.subjectId,
              asked.map((one) => one.versionId),
            ),
          ),
        )
        .groupBy(events.subjectId)
    ).map((row) => [row.id, row.seq]),
  );
  let open: Asked[] = [];
  for (const { jobId, versionId } of asked) {
    const people = customers.get(jobId);
    const boundarySeq = boundaries.get(versionId);
    if (people === undefined || boundarySeq == null) pending.add(versionId);
    else open.push({ jobId, versionId, people, boundarySeq });
  }
  if (!open.length) return pending;
  const openJobIds = () => open.map((one) => one.jobId);
  const records = (
    await scope.tx
      .select({ jobId: caseFiles.jobId, record: caseFiles.record })
      .from(caseFiles)
      .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.jobId, openJobIds())))
  ).map((row) => ({ jobId: row.jobId, file: upgradeCaseFile(row.record as unknown as CaseFile) }));
  const recoveries = await scope.tx
    .select({ jobId: schema.exceptions.jobId, context: schema.exceptions.context })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        inArray(schema.exceptions.jobId, openJobIds()),
        isNull(schema.exceptions.resolvedAt),
      ),
    );
  open = open.filter(({ jobId, versionId }) => {
    const stopped =
      records.some(
        (record) =>
          record.jobId === jobId &&
          (record.file.gateReopen?.versionId === versionId ||
            record.file.held.some((item) => item.reason.startsWith(SCOPE_CHANGED_HOLD))),
      ) ||
      recoveries.some(
        (row) =>
          row.jobId === jobId &&
          (row.context as { recovery?: { sourceId: string } }).recovery?.sourceId.startsWith('which-job:'),
      );
    if (stopped) pending.add(versionId);
    return !stopped;
  });
  if (!open.length) return pending;
  const partyIds = [...new Set(open.flatMap((one) => one.people))];
  const earliest = Math.min(...open.map((one) => one.boundarySeq));
  const requiresReaders = sql<boolean>`coalesce(${events.payload}->>'scopeReadersRequired' = 'true', false)`;
  const received = await scope.tx
    .select({
      id: turns.id,
      seq: events.seq,
      conversationId: turns.conversationId,
      jobId: turns.jobId,
      conversationJobId: conversations.jobId,
      partyId: conversations.partyId,
      payload: events.payload,
      requiresReaders,
      silent: silentCall(scope),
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
        notLandlordJoin,
        inArray(conversations.partyId, partyIds),
        or(gt(events.seq, earliest), requiresReaders),
      ),
    );
  const holdRows = await scope.tx
    .select({ id: events.subjectId, payload: events.payload, partyId: conversations.partyId })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.held_for_job'),
        inArray(conversations.partyId, partyIds),
      ),
    )
    .orderBy(asc(events.seq));
  const holds = [...new Map(holdRows.map((row) => [row.id, row])).values()];
  const done = await scope.tx
    .select({ id: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.hold_done'),
        inArray(
          events.subjectId,
          holds.map((hold) => hold.id),
        ),
      ),
    );
  const doneIds = new Set(done.map((row) => row.id));
  const openHolds = holds.filter((hold) => !doneIds.has(hold.id));
  const heldIds = openHolds.flatMap((hold) => (hold.payload as { turnIds: string[] }).turnIds);
  const heldTurns = heldIds.length
    ? await scope.tx
        .select({ id: turns.id, jobId: turns.jobId })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, heldIds)))
    : [];
  const selections = await scope.tx
    .select({ turnId: events.subjectId, actor: events.actor })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.job_attributed'),
        inArray(
          events.subjectId,
          openHolds.map((hold) => hold.id),
        ),
      ),
    );
  const ownerSelections = new Set(
    selections.filter((row) => row.actor.startsWith('party:')).map((row) => row.turnId),
  );
  const answering = new Set(options.answering ?? []);
  const isActive = (turnId: string) => {
    const hold = holds.find((hold) => (hold.payload as { turnIds: string[] }).turnIds.includes(turnId));
    return !hold || !doneIds.has(hold.id);
  };
  /** What each version's customer sent since it was made, and what any version still waits to be read. */
  const sinceVersion = (one: Asked) =>
    received.filter(
      (input) => one.people.includes(input.partyId) && (input.seq > one.boundarySeq || input.requiresReaders),
    );
  const evidenceIds = [
    ...new Set([
      ...heldIds,
      ...open.flatMap((one) =>
        sinceVersion(one)
          .filter((input) => !answering.has(input.id) && isActive(input.id))
          .map((input) => input.id),
      ),
    ]),
  ];
  const sources = evidenceIds.length
    ? await scope.tx
        .select({ id: turns.id, channel: turns.channel, subject: turns.subject, body: turns.body })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, evidenceIds)))
        .orderBy(asc(turns.occurredAt), asc(turns.id))
    : [];
  const readings = evidenceIds.length
    ? await scope.tx
        .select({ id: events.subjectId, type: events.type, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.subjectId, evidenceIds),
            inArray(events.type, ['turn.recorded', 'router.decided']),
          ),
        )
    : [];
  const amendments = new Set(
    readings
      .filter(
        (row) =>
          row.type === 'router.decided' &&
          (row.payload as { arguments?: { scopeAmendment?: boolean } }).arguments?.scopeAmendment === true,
      )
      .map((row) => row.id),
  );
  const required = new Set(
    readings
      .filter(
        (row) =>
          row.type === 'turn.recorded' &&
          (row.payload as { scopeReadersRequired?: boolean }).scopeReadersRequired === true,
      )
      .map((row) => row.id),
  );
  const completed = new Set(
    readings
      .filter(
        (row) =>
          (row.payload as { arguments?: { scopeReadComplete?: boolean } }).arguments?.scopeReadComplete ===
          true,
      )
      .map((row) => row.id),
  );
  const materialHolds = new Set<string>();
  for (const hold of openHolds) {
    const payload = hold.payload as { turnIds: string[]; materialReviewRequired?: boolean };
    if (
      payload.materialReviewRequired ||
      payload.turnIds.some((id) => amendments.has(id)) ||
      restrictedScopeReview(
        sources
          .filter((row) => payload.turnIds.includes(row.id))
          .map(turnWords)
          .join('\n'),
      ) !== null
    )
      materialHolds.add(hold.id);
  }
  const states = open.map((one) => {
    const since = sinceVersion(one);
    const inbound = since.filter((input) => !answering.has(input.id) && !input.silent);
    const mine = holds.filter((hold) => one.people.includes(hold.partyId));
    const materialScopeIds = new Set(
      mine
        .filter(
          (hold) =>
            !doneIds.has(hold.id) &&
            materialHolds.has(hold.id) &&
            (hold.payload as { jobIds: string[] }).jobIds.length > 1,
        )
        .map((hold) => hold.id),
    );
    const pendingInputs = inbound.filter(
      (input) => isActive(input.id) && required.has(input.id) && !completed.has(input.id),
    );
    return { ...one, since, inbound, holds: mine, materialScopeIds, pendingInputs };
  });
  const scopeJobs = await approvedScopeJobs(scope, [
    ...new Set(
      states.flatMap((state) => [...state.materialScopeIds, ...state.pendingInputs.map((input) => input.id)]),
    ),
  ]);
  const pendingJobIds = new Map<string, string[]>();
  for (const row of scopeJobs) {
    const ids = pendingJobIds.get(row.turnId) ?? [];
    ids.push(row.id);
    pendingJobIds.set(row.turnId, ids);
  }
  for (const state of states) {
    const { jobId, boundarySeq, since, inbound, holds, materialScopeIds } = state;
    const scopeJobsOf = (holdId: string) =>
      materialScopeIds.has(holdId) ? pendingJobIds.get(holdId) : undefined;
    if (
      holds.some((hold) => {
        if (!materialHolds.has(hold.id) || doneIds.has(hold.id)) return false;
        const payload = hold.payload as { jobIds: string[]; turnIds: string[] };
        const attributed = heldTurns.find((turn) => turn.id === hold.id)?.jobId;
        return attributed
          ? attributed === jobId
          : payload.jobIds.includes(jobId) || scopeJobsOf(hold.id)?.includes(jobId);
      })
    ) {
      pending.add(state.versionId);
      continue;
    }
    const files = records.filter((record) => record.jobId === jobId).map((record) => record.file);
    /** Handled, or covered by a reply, on a conversation of this job. */
    const settled = (turnId: string) =>
      files.some((file) => {
        const turn = file.turns.find((turn) => turn.id === turnId);
        return !!turn && (!!turn.handledBy || coveredByReply(file, turn));
      });
    /**
     * A message no conversation of the job ever carried (a STOP the channel layer took, answered with
     * silence) is answered by position as any other is, once we have replied to a later message of the
     * same conversation: a reply goes only when the stop has been lifted, so the withdrawal no longer
     * stands. While it stands nothing is sent, nothing later is replied to, and its fence holds. Without
     * this a quote stayed hidden for good behind a message nobody could ever answer.
     */
    const overtaken = (input: { id: string; seq: number; conversationId: string }) =>
      !files.some((file) => file.turns.some((turn) => turn.id === input.id)) &&
      since.some(
        (later) =>
          later.conversationId === input.conversationId &&
          later.seq > input.seq &&
          files.some((file) => {
            const turn = file.turns.find((turn) => turn.id === later.id);
            return !!turn && coveredByReply(file, turn);
          }),
      );
    const scopeReadsDone = new Set(
      inbound.filter((input) => !required.has(input.id) || completed.has(input.id)).map((input) => input.id),
    );
    const stands = inbound.some((input) => {
      const hold = holds.find((hold) => (hold.payload as { turnIds: string[] }).turnIds.includes(input.id));
      if (hold) {
        if (doneIds.has(hold.id)) return false;
        if (input.jobId) {
          if (!scopeReadsDone.has(input.id) && !ownerSelections.has(hold.id))
            return (
              (hold.payload as { jobIds: string[] }).jobIds.includes(jobId) ||
              scopeJobsOf(hold.id)?.includes(jobId)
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
      return relevant && !settled(input.id) && !overtaken(input);
    });
    if (stands) pending.add(state.versionId);
  }
  return pending;
}

interface Asked {
  jobId: string;
  versionId: string;
  /** Whose messages stand in the way of its price: the customer's, and on a tenant's repair the tenant's. */
  people: string[];
  /** The version's first event: what the customer sent after it has not been weighed against it. */
  boundarySeq: number;
}

const peopleOf = (job: { customerPartyId: string; tenantPartyId: string | null }): string[] => [
  ...new Set([job.customerPartyId, contactOfJob(job)]),
];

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
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.direction, 'inbound'), notLandlordJoin));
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

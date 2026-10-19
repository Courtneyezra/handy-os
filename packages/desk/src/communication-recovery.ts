/** The existing desk's recovery card, enriched from erasable conversation records. */
import type { Actor, HeldException } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { holdItem, optOutItem, releaseItem } from './case-file';
import { loadCaseFile, saveCaseFile } from './database-store';
import {
  INBOUND_EXHAUSTED_HOLD,
  raiseCommunicationRecovery,
  resolveException,
  type CommunicationRecoveryRecord,
  type OpenException,
} from './exceptions';
import { BEN } from './guards';
import { can, loadPrincipal } from '@handy-os/identity';
import { turnWords } from './requests';

function recoveryDiagnostic(value: string | undefined, originalMessage: string): string | null {
  if (!value?.trim()) return null;
  const text = value.slice(0, 4096).normalize('NFKC');
  if (
    /[^a-zA-Z0-9 .,()_-]/.test(text) ||
    /authorization|bearer|basic|password|passwd|pwd|secret|credential|token|api[_ -]?key|private[_ -]?key|cookie|payload|request|response|customer|body|header/i.test(
      text,
    ) ||
    (originalMessage.trim().length > 0 && text.includes(originalMessage.normalize('NFKC'))) ||
    /\b(?:sk|rk|pk|bt)[_-]|[a-zA-Z0-9_-]{24,}|\d{4,}/i.test(text)
  )
    return '[redacted diagnostic]';
  const bounded = text.length > 500 ? text.slice(0, 500).replace(/\s+\S*$/, '') : text;
  return bounded.trim();
}

export async function eraseCommunicationRecoveryDiagnostic(
  scope: BusinessScope,
  input: { turnId: string; by: Actor; at?: Date },
): Promise<boolean> {
  const changed = await scope.tx
    .update(schema.turns)
    .set({ recoveryDiagnostic: null })
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.id, input.turnId),
        isNotNull(schema.turns.recoveryDiagnostic),
      ),
    )
    .returning({ id: schema.turns.id });
  if (!changed.length) return false;
  await appendEvent(scope, {
    type: 'turn.recovery_diagnostic_changed',
    actor: input.by,
    subjectId: input.turnId,
    payload: { retained: false },
    idempotencyKey: `turn.recovery_diagnostic_erased:${input.turnId}`,
    occurredAt: input.at,
  });
  return true;
}

/** Called in the queue's terminal transaction, never by its logging callback. */
export async function raiseInboundRecovery(
  scope: BusinessScope,
  input: {
    turnId: string;
    attempts: number;
    failureCode: string;
    failureEvidence?: string;
    by: Actor;
    at?: Date;
  },
): Promise<CommunicationRecoveryRecord | null> {
  const [turn] = await scope.tx
    .select()
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.id, input.turnId),
        eq(schema.turns.direction, 'inbound'),
      ),
    );
  if (!turn) return null;
  const [row] = await scope.tx
    .select({ id: schema.caseFiles.id, jobId: schema.caseFiles.jobId })
    .from(schema.caseFiles)
    .where(
      and(
        eq(schema.caseFiles.businessId, scope.businessId),
        eq(schema.caseFiles.conversationId, turn.conversationId),
        turn.jobId
          ? eq(schema.caseFiles.jobId, turn.jobId)
          : sql`${schema.caseFiles.record}->'turns' @> ${JSON.stringify([{ id: turn.id }])}::jsonb`,
      ),
    )
    .orderBy(
      desc(sql`${schema.caseFiles.record}->'turns' @> ${JSON.stringify([{ id: turn.id }])}::jsonb`),
      desc(schema.caseFiles.openedAt),
    )
    .limit(1);
  const base = {
    ...input,
    sourceId: input.turnId,
    failureKind: 'inbound_exhausted' as const,
    failureCode: /^[a-zA-Z][a-zA-Z0-9_]*$/.test(input.failureCode) ? input.failureCode : 'Error',
    conversationId: turn.conversationId,
    jobId: turn.jobId ?? row?.jobId ?? null,
    caseFileId: row?.id,
  };
  const [prior] = await scope.tx
    .select({ id: schema.exceptions.id })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        eq(schema.exceptions.publicKey, `held:communication:inbound_exhausted:${input.turnId}`),
      ),
    )
    .limit(1);
  if (prior) return raiseCommunicationRecovery(scope, base);
  const diagnostic = recoveryDiagnostic(input.failureEvidence, turn.body);
  if (diagnostic) {
    await scope.tx
      .update(schema.turns)
      .set({ recoveryDiagnostic: diagnostic })
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turn.id)));
    await appendEvent(scope, {
      type: 'turn.recovery_diagnostic_changed',
      actor: input.by,
      subjectId: turn.id,
      payload: { retained: true },
      idempotencyKey: `turn.recovery_diagnostic_recorded:${turn.id}`,
      occurredAt: input.at,
    });
  }
  if (!row) return raiseCommunicationRecovery(scope, base);
  const stored = (await loadCaseFile(scope, row.id))!;
  const held = holdItem(
    stored.file,
    {
      approver: BEN,
      asked: turn.body || 'Inbound message with no text',
      reason: `${INBOUND_EXHAUSTED_HOLD} ${input.turnId}: ${base.failureCode}`,
      missing: { kind: 'tool', name: 'inbound turn processing' },
      turnId: input.turnId,
      failures: [base.failureCode],
    },
    { now: () => input.at ?? new Date() },
  );
  if (!held.ok) throw new TypeError(held.reason);
  const recovery = await raiseCommunicationRecovery(scope, { ...base, itemId: held.value.id });
  await saveCaseFile(scope, stored, { by: input.by, now: input.at });
  return recovery;
}

export async function readCommunicationRecovery(
  scope: BusinessScope,
  row: OpenException<'held'>,
): Promise<HeldException['recovery'] | undefined> {
  const recovery = row.context.recovery;
  if (!recovery || !row.conversationId) return undefined;
  const [conversation] = await scope.tx
    .select()
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.businessId, scope.businessId),
        eq(schema.conversations.id, row.conversationId),
      ),
    );
  if (!conversation) return undefined;
  const file = recovery.caseFileId ? await loadCaseFile(scope, recovery.caseFileId) : null;
  const item = file?.file.held.find((held) => held.id === recovery.itemId);
  const released = file?.file.releases.find((held) => held.itemId === recovery.itemId);
  const [source] = recovery.turnId
    ? await scope.tx
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            eq(schema.turns.id, recovery.turnId),
            eq(schema.turns.conversationId, conversation.id),
          ),
        )
    : [];
  const [sourceEvent] = source
    ? await scope.tx
        .select({ seq: schema.events.seq })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, source.id),
            eq(schema.events.type, 'turn.recorded'),
          ),
        )
        .orderBy(asc(schema.events.seq))
        .limit(1)
    : [];
  const [incoming] =
    source?.direction === 'inbound'
      ? [source]
      : !sourceEvent
        ? []
        : await scope.tx
            .select({ body: schema.turns.body })
            .from(schema.turns)
            .innerJoin(
              schema.events,
              and(
                eq(schema.events.businessId, schema.turns.businessId),
                eq(schema.events.subjectId, schema.turns.id),
                eq(schema.events.type, 'turn.recorded'),
              ),
            )
            .where(
              and(
                eq(schema.turns.businessId, scope.businessId),
                eq(schema.turns.conversationId, conversation.id),
                eq(schema.turns.direction, 'inbound'),
                ...(sourceEvent ? [lt(schema.events.seq, sourceEvent.seq)] : []),
              ),
            )
            .orderBy(desc(schema.events.seq))
            .limit(1);
  const [hold] =
    recovery.turnId && recovery.sourceId === `which-job:${recovery.turnId}`
      ? await scope.tx
          .select({ payload: schema.events.payload })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.subjectId, recovery.turnId),
              eq(schema.events.type, 'turn.held_for_job'),
            ),
          )
          .limit(1)
      : [];
  const heldIds = hold ? (hold.payload as { turnIds: string[] }).turnIds : [];
  const heldMessages = heldIds.length
    ? await scope.tx
        .select({ body: schema.turns.body, subject: schema.turns.subject, channel: schema.turns.channel })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), inArray(schema.turns.id, heldIds)))
        .orderBy(asc(schema.turns.occurredAt), asc(schema.turns.id))
    : [];
  const failures =
    file?.file.runs
      ?.filter((run) => run.turnId === recovery.turnId)
      .flatMap(
        (run) => run.failures?.map((failure) => `${failure.role} (${failure.kind}): ${failure.error}`) ?? [],
      ) ?? [];
  return {
    ...recovery,
    conversationId: conversation.id,
    customerPartyId: conversation.partyId,
    request:
      item?.asked ??
      released?.asked ??
      (heldMessages.length ? heldMessages.map(turnWords).join('\n') : incoming?.body) ??
      '',
    originalMessage: incoming?.body ?? null,
    outgoingMessage: source?.direction === 'outbound' ? source.body : null,
    outgoingStatus: source?.direction === 'outbound' ? source.status : null,
    reason:
      recovery.failureKind === 'inbound_exhausted'
        ? (source?.recoveryDiagnostic ?? null)
        : (item?.reason ?? released?.reason ?? null),
    evidence: [
      ...new Set([
        ...(item?.failures ?? []),
        ...failures,
        ...(recovery.failureCode ? [recovery.failureCode] : []),
      ]),
    ],
    control: conversation.control,
    contactStopped: file ? Boolean(optOutItem(file.file)) : false,
    // Assignment and reading this card establish neither notification nor human acknowledgement.
    notification: 'not_recorded',
    acknowledgement: 'not_recorded',
  };
}

/** Record a person's actual disposition. No reply is invented, and contact control never changes. */
export async function resolveCommunicationRecovery(
  scope: BusinessScope,
  input: { row: OpenException<'held'>; by: Actor; note: string; at: Date },
): Promise<boolean> {
  if (!input.note.trim() || !input.by.startsWith('party:'))
    throw new TypeError('communication recovery needs a human disposition');
  const recovery = input.row.context.recovery;
  if (!recovery) throw new TypeError('not a communication recovery');
  const attributedHold = recovery.turnId && recovery.sourceId === `which-job:${recovery.turnId}`;
  if (attributedHold) {
    const [job] = await scope.tx
      .select({ customerPartyId: schema.jobs.customerPartyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.row.jobId!)))
      .for('no key update');
    if (!job) throw new TypeError('the attributed job is missing');
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)))
      .for('update');
    const [source] = await scope.tx
      .select({ jobId: schema.turns.jobId })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, recovery.turnId!)));
    if (source?.jobId !== input.row.jobId) throw new TypeError('the hold attribution changed');
    const [attribution] = await scope.tx
      .select({ actor: schema.events.actor })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, recovery.turnId!),
          eq(schema.events.type, 'turn.job_attributed'),
        ),
      )
      .orderBy(desc(schema.events.seq))
      .limit(1);
    const [conversation] = await scope.tx
      .select({ control: schema.conversations.control })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, input.row.conversationId!),
        ),
      )
      .for('update');
    const [control] = await scope.tx
      .select({ actor: schema.events.actor })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, input.row.conversationId!),
          eq(schema.events.type, 'conversation.control_changed'),
        ),
      )
      .orderBy(desc(schema.events.seq))
      .limit(1);
    const owner = conversation?.control === 'human' ? control?.actor : attribution?.actor;
    const principal = owner?.startsWith('system:')
      ? await loadPrincipal(scope, input.by.slice('party:'.length))
      : null;
    if (owner !== input.by && !(principal && can(principal, 'desk.reply')))
      throw new TypeError('the hold still needs its current owner');
  }
  const closed = await resolveException(scope, {
    key: input.row.key,
    resolution: 'cleared',
    by: input.by,
    at: input.at,
    note: input.note.trim(),
  });
  if (!closed) return false;
  if (attributedHold)
    await appendEvent(scope, {
      type: 'turn.hold_done',
      actor: input.by,
      subjectId: recovery.turnId!,
      payload: {},
      idempotencyKey: `turn.hold_done:${recovery.turnId}`,
      occurredAt: input.at,
    });

  if (recovery.caseFileId && recovery.itemId) {
    const stored = await loadCaseFile(scope, recovery.caseFileId);
    const item = stored?.file.held.find((held) => held.id === recovery.itemId);
    if (stored && item) {
      if (
        item.approver.kind !== 'human' ||
        (item.approver.id !== BEN.id &&
          item.approver.id.replace(/^party:/, '') !== input.by.slice('party:'.length))
      )
        throw new TypeError('the held item still needs its named approver');
      // The route's permission check authorizes the operator; preserve the held item's approver
      // slot in its release, and the actual deciding party on exception.resolved.
      const release = releaseItem(stored.file, item.id, item.approver, input.note, { now: () => input.at });
      if (!release.ok) throw new TypeError(release.reason);
      await saveCaseFile(scope, stored, { by: input.by, now: input.at });
    }
  }
  return true;
}

/** The existing desk's recovery card, enriched from erasable conversation records. */
import { PREFERENCE_CONFIRMATIONS, type Actor, type HeldException } from '@handy-os/contracts';
import { recordOffer } from './call-offer';
import { jobContactPartyId, appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import {
  coveredByReply,
  holdItem,
  optOutItem,
  partyOf,
  releaseItem,
  type HeldItem,
  type ReplyChannel,
  type SendProposal,
} from './case-file';
import { loadCaseFile, saveCaseFile, openCaseFilesOf } from './database-store';
import { latestTake, lockedHold } from './thread-hold';
import { replyAfter, turnJob } from './staff-return';
import { landPersonMessage } from './person-reply';
import {
  changesFrozenWith,
  CUSTOMER_WAITING_MS,
  INBOUND_EXHAUSTED_HOLD,
  QUOTE_FROZEN,
  listOpenExceptions,
  raiseCommunicationRecovery,
  resolveException,
  openException,
  type CommunicationRecoveryRecord,
  type OpenException,
} from './exceptions';
import { BEN } from './guards';
import { missingFor } from './hold-reasons';
import { spamSenderOf } from './spam-sender';
import { can, loadPrincipal } from '@handy-os/identity';
import { turnWords, applyCommunicationPreference } from './requests';
import { conversationControl, setConversationControl, recordClassifiedOptOut } from '@handy-os/comms';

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

/** The redacted diagnostic of a failed inbound turn, kept on the turn itself, where it can be erased. */
async function keepDiagnostic(
  scope: BusinessScope,
  turn: { id: string; body: string },
  input: { failureEvidence?: string; by: Actor; at?: Date },
): Promise<void> {
  const diagnostic = recoveryDiagnostic(input.failureEvidence, turn.body);
  if (!diagnostic) return;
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

/**
 * The evidence of an inbound turn that ran out of attempts, kept when it gives up: Ben's card is
 * raised later, from the queue (`desk.inbound_recovery_due`), whose payload carries no error text,
 * and reads the diagnostic from the turn.
 */
export async function recordInboundFailureEvidence(
  scope: BusinessScope,
  input: { turnId: string; failureEvidence?: string; by: Actor; at?: Date },
): Promise<void> {
  const [turn] = await scope.tx
    .select({ id: schema.turns.id, body: schema.turns.body })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.id, input.turnId),
        eq(schema.turns.direction, 'inbound'),
      ),
    );
  if (turn) await keepDiagnostic(scope, turn, input);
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
  await keepDiagnostic(scope, turn, input);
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

/**
 * The queue gave up on a rule's run of a held item (`case.model_retry`, `case.draft_retry`): Ben's
 * card, in the transaction that ends the job or later recovers one an older worker discarded. A run
 * that released the item before dying cleared the item's own card, so that card has its own source and
 * names no item: naming one no longer held would let the file's next save clear it.
 */
export async function raiseDeadRetryRecovery(
  scope: BusinessScope,
  input: {
    job: 'case.model_retry' | 'case.draft_retry';
    caseFileId: string;
    itemId: string;
    attempts: number;
    by: Actor;
    at: Date;
  },
): Promise<CommunicationRecoveryRecord | null> {
  const stored = await loadCaseFile(scope, input.caseFileId);
  if (!stored) return null;
  const held = stored.file.held.find((item) => item.id === input.itemId);
  const turnId =
    held?.turnId ??
    stored.file.releases.find((release) => release.itemId === input.itemId)?.turnId ??
    stored.file.flags.find((flag) => flag.itemId === input.itemId)?.turnId;
  return raiseCommunicationRecovery(scope, {
    conversationId: stored.conversationId,
    jobId: stored.jobId,
    caseFileId: input.caseFileId,
    sourceId: held ? held.id : `${input.job}:${input.itemId}`,
    failureKind: held?.modelFailure ? 'model_failure' : 'unresolved_hold',
    itemId: held?.id,
    turnId: turnId ?? undefined,
    attempts: input.attempts,
    by: input.by,
    at: input.at,
  });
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
  const [preference] = recovery.sourceId.startsWith('communication_preference:')
    ? await scope.tx
        .select({ kind: schema.consents.kind })
        .from(schema.consents)
        .where(
          and(
            eq(schema.consents.businessId, scope.businessId),
            eq(schema.consents.id, recovery.sourceId.slice('communication_preference:'.length)),
          ),
        )
    : [];
  const confirmation = preference
    ? PREFERENCE_CONFIRMATIONS[preference.kind === 'opt_out' ? 'call_only' : 'calls_allowed']
    : null;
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
          .orderBy(desc(schema.events.seq))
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
  const kept = recovery.failureKind === 'inbound_not_recorded' ? await keptMessage(scope, recovery) : null;
  const failures =
    file?.file.runs
      ?.filter((run) => run.turnId === recovery.turnId)
      .flatMap(
        (run) => run.failures?.map((failure) => `${failure.role} (${failure.kind}): ${failure.error}`) ?? [],
      ) ?? [];
  // What closing a frozen-quote card settles besides its own change, so the person reads it first.
  const alsoAsked =
    row.reason === QUOTE_FROZEN.reason && row.jobId && item && !item.proposal
      ? (await changesFrozenWith(scope, row.jobId, item.id)).map((other) => other.asked)
      : [];
  const senderToIgnore = await spamSenderOf(scope, row);
  return {
    ...recovery,
    ...(senderToIgnore ? { senderToIgnore } : {}),
    ...(alsoAsked.length ? { alsoAsked } : {}),
    conversationId: conversation.id,
    customerPartyId: conversation.partyId,
    request:
      kept?.words ??
      item?.asked ??
      released?.asked ??
      (heldMessages.length ? heldMessages.map(turnWords).join('\n') : incoming?.body) ??
      '',
    originalMessage: kept?.words ?? incoming?.body ?? null,
    outgoingMessage: source?.direction === 'outbound' ? source.body : (item?.proposal?.body ?? confirmation),
    outgoingStatus: source?.direction === 'outbound' ? source.status : null,
    reason: kept
      ? kept.reason
      : recovery.sourceId.startsWith('case.')
        ? 'The desk tried to run this again by itself and every try failed.'
        : recovery.failureKind === 'inbound_exhausted'
          ? (source?.recoveryDiagnostic ?? null)
          : recovery.failureKind === 'customer_waiting'
            ? recovery.failureCode === 'with_the_handyman'
              ? 'The handyman did not reply within two working hours of being told, nor after a reminder, within offer hours (08:00 to 20:00 UK time).'
              : `No reply was sent and no card raised within ${CUSTOMER_WAITING_MS / 60_000} minutes. Last known reason: ${(recovery.failureCode ?? 'unknown').replaceAll('_', ' ')}.`
            : (item?.reason ?? released?.reason ?? null),
    evidence: [
      ...new Set([
        ...(item?.failures ?? []),
        ...failures,
        // The stall watch's code is already said in words in `reason`.
        ...(recovery.failureCode && recovery.failureKind !== 'customer_waiting'
          ? [recovery.failureCode]
          : []),
      ]),
    ],
    control: conversation.control,
    contactStopped: file ? Boolean(optOutItem(file.file)) : false,
    closureProposed:
      item?.missing.kind === 'rule' && item.missing.name === missingFor('not_serviceable_proposed').name,
    sendProposed: item ? isSendProposal(item) : false,
    ...(item && isSendProposal(item) ? { sendChannel: item.proposal.channel } : {}),
    // Assignment and reading this card establish neither notification nor human acknowledgement.
    notification: 'not_recorded',
    acknowledgement: 'not_recorded',
  };
}

/** The words of a message that never became a turn, from the row they were kept on. */
async function keptMessage(scope: BusinessScope, recovery: { sourceId: string }) {
  const [row] = await scope.tx
    .select()
    .from(schema.inboundReceipts)
    .where(
      and(
        eq(schema.inboundReceipts.businessId, scope.businessId),
        eq(schema.inboundReceipts.id, recovery.sourceId),
      ),
    );
  if (!row) return null;
  const channel = row.channel === 'sms' ? 'text message' : 'WhatsApp message';
  const files = row.media.length;
  return {
    words: row.body,
    reason: row.redactedAt
      ? `This ${channel} could not be recorded and its words have since been removed.`
      : `This ${channel} could not be recorded, so it is not on the conversation.${
          files ? ` It came with ${files} ${files === 1 ? 'attachment' : 'attachments'}.` : ''
        }`,
  };
}

const isSendProposal = (item: HeldItem): item is HeldItem & { proposal: SendProposal } =>
  !!item.proposal && item.missing.kind === 'rule' && item.missing.name === missingFor('send_proposed').name;

/** A reply the ladder holds for a person, as its card's approval sends it (`sendProposedReply`, @handy-os/comms). */
export interface ProposedSend {
  caseFileId: string;
  itemId: string;
  /** The customer it is for. */
  partyId: string;
  jobId: string | null;
  proposal: SendProposal;
}

async function lockRecovery(scope: BusinessScope, row: OpenException<'held'>): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: schema.exceptions.id })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        eq(schema.exceptions.id, row.id),
        isNull(schema.exceptions.resolvedAt),
      ),
    )
    .for('update');
  return !!open;
}

/**
 * A reply drafted for a staff hold goes only while that hold stands and the customer message it
 * answers is still unanswered: after a handback or a staff reply it is no longer the right words.
 */
async function stillTheDraftOf(
  scope: BusinessScope,
  stored: NonNullable<Awaited<ReturnType<typeof loadCaseFile>>>,
  item: HeldItem,
  own?: string,
): Promise<boolean> {
  const hold = await lockedHold(scope, stored.conversationId);
  const take = await latestTake(scope, stored.conversationId);
  if (!hold.held || !take || take.id !== item.staffSuggestion?.holdId) return false;
  const source = stored.file.turns.find((turn) => turn.id === item.turnId);
  if (!source || coveredByReply(stored.file, source)) return false;
  // The case learns of a staff reply after the gate has confirmed it: the send record, read under the
  // contact lock, is what says the customer has been answered since.
  // The approval's own reservation is on the record by now; only another reply since the message counts.
  const reply = await replyAfter(scope, stored.conversationId, new Date(source.at), {
    jobId: await turnJob(scope, source.id),
    ...(own ? { except: own } : {}),
  });
  return reply === 'none';
}

/** Whether an approved proposal's words still stand: a draft for a staff hold only while that hold and its unanswered message do. */
export async function proposedSendStillStands(
  scope: BusinessScope,
  proposed: { caseFileId: string; itemId: string },
  own?: string,
): Promise<boolean> {
  const stored = await loadCaseFile(scope, proposed.caseFileId);
  const item = stored?.file.held.find((held) => held.id === proposed.itemId);
  if (!stored || !item) return false;
  return item.staffSuggestion ? stillTheDraftOf(scope, stored, item, own) : true;
}

/** The send a card holds for approval, while its item is open; null for any other card. */
export async function readProposedSend(
  scope: BusinessScope,
  row: OpenException<'held'>,
): Promise<ProposedSend | null> {
  const recovery = row.context.recovery;
  if (!recovery?.caseFileId || !recovery.itemId) return null;
  // A staff suggestion takes the contact's lock before the card's, as `returnToDesk` does, so an
  // approval and a return cannot wait on each other.
  const probe = await loadCaseFile(scope, recovery.caseFileId);
  if (probe?.file.held.some((held) => held.id === recovery.itemId && held.staffSuggestion))
    await lockedHold(scope, probe.conversationId);
  if (!(await lockRecovery(scope, row))) return null;
  const stored = await loadCaseFile(scope, recovery.caseFileId);
  const item = stored?.file.held.find((held) => held.id === recovery.itemId);
  if (!stored || !item || !isSendProposal(item)) return null;
  if (item.staffSuggestion && !(await stillTheDraftOf(scope, stored, item))) return null;
  return {
    caseFileId: stored.file.id,
    itemId: item.id,
    partyId: stored.partyId,
    jobId: stored.file.contactJobId ?? stored.jobId,
    proposal: item.proposal,
  };
}

async function setProposedSendClaim(
  scope: BusinessScope,
  row: OpenException<'held'>,
  itemId: string,
  active: boolean,
  by: Actor,
  at: Date,
): Promise<boolean> {
  if (!(await lockRecovery(scope, row))) return false;
  const current = await openException(scope, row.key);
  if (current?.kind !== 'held' || current.id !== row.id || current.context.recovery?.itemId !== itemId)
    return false;
  const recovery = { ...current.context.recovery };
  if (active ? recovery.approvalInProgress === itemId : !recovery.approvalInProgress) return true;
  if (active) recovery.approvalInProgress = itemId;
  else delete recovery.approvalInProgress;
  const [changes] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, row.id),
        eq(schema.events.type, 'exception.context_changed'),
      ),
    );
  await scope.tx
    .update(schema.exceptions)
    .set({ context: { ...current.context, recovery } })
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, row.id)));
  await appendEvent(scope, {
    type: 'exception.context_changed',
    actor: by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `exception.context_changed:${row.id}:${changes?.n ?? 0}`,
    occurredAt: at,
  });
  return true;
}

export async function claimProposedSend(
  scope: BusinessScope,
  row: OpenException<'held'>,
  by: Actor,
  at: Date,
): Promise<ProposedSend | null> {
  const proposed = await readProposedSend(scope, row);
  if (!proposed || !(await setProposedSendClaim(scope, row, proposed.itemId, true, by, at))) return null;
  return proposed;
}

export async function releaseProposedSendClaim(
  scope: BusinessScope,
  row: OpenException<'held'>,
  itemId: string,
  by: Actor,
  at: Date,
): Promise<boolean> {
  return setProposedSendClaim(scope, row, itemId, false, by, at);
}

/** What the gate sent for an approved proposal: landed on the conversation as the approver's. */
export interface ApprovedSend {
  turnId: string;
  channel: ReplyChannel;
  body: string;
}

/**
 * Record a person's actual disposition. No reply is invented, and contact control never changes.
 * A closure or a send the ladder proposed may be approved or declined; an approved send is closed
 * with what the gate sent (`sent`), which lands on the conversation in the approver's name.
 */
export async function resolveCommunicationRecovery(
  scope: BusinessScope,
  input: {
    row: OpenException<'held'>;
    by: Actor;
    note: string;
    at: Date;
    resolution?: 'cleared' | 'approved' | 'declined';
    sent?: ApprovedSend;
    decision?: 'confirm_opt_out' | 'decline_opt_out';
    /** The note is Ben's answer and the desk replies with it; without it nothing is sent (`resolveException`). */
    reply?: boolean;
  },
): Promise<boolean> {
  if (!input.note.trim() || !input.by.startsWith('party:'))
    throw new TypeError('communication recovery needs a human disposition');
  const attributedHold =
    input.row.context.recovery?.turnId &&
    input.row.context.recovery?.sourceId === `which-job:${input.row.context.recovery?.turnId}`;
  if (attributedHold) {
    const [job] = await scope.tx
      .select({ customerPartyId: jobContactPartyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.row.jobId!)))
      .for('no key update');
    if (!job) throw new TypeError('the attributed job is missing');
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)))
      .for('update');
  }
  if (input.row.context.recovery?.communicationReview && input.row.conversationId) {
    const [contact] = await scope.tx
      .select({ partyId: schema.conversations.partyId })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, input.row.conversationId),
        ),
      );
    if (contact) {
      const files = await openCaseFilesOf(scope, contact.partyId, true);
      const linked = input.row.context.recovery.caseFileId
        ? await loadCaseFile(scope, input.row.context.recovery.caseFileId)
        : null;
      const jobIds = [
        ...new Set([
          ...files.flatMap((file) => (file.jobId ? [file.jobId] : [])),
          ...(input.row.jobId ? [input.row.jobId] : []),
          ...(linked?.jobId ? [linked.jobId] : []),
        ]),
      ].sort();
      for (const jobId of jobIds)
        await scope.tx
          .select({ id: schema.jobs.id })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
          .for('no key update');
      await scope.tx
        .select({ id: schema.parties.id })
        .from(schema.parties)
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, contact.partyId)))
        .for('update');
      const current = await openCaseFilesOf(scope, contact.partyId, true);
      if (current.some((file) => file.jobId && !jobIds.includes(file.jobId)))
        throw new TypeError('the customer jobs changed; retry the review');
    }
  }
  if (input.row.context.recovery?.communicationReview) {
    const [locked] = await scope.tx
      .select({ resolvedAt: schema.exceptions.resolvedAt })
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, input.row.id)))
      .for('update');
    if (!locked) return false;
    if (locked.resolvedAt) {
      const [event] = await scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, input.row.id),
            eq(schema.events.type, 'exception.resolved'),
          ),
        );
      return (
        !!input.decision &&
        (event?.payload as { communicationDecision?: string } | undefined)?.communicationDecision ===
          input.decision
      );
    }
  }
  if (!input.row.context.recovery?.communicationReview && !(await lockRecovery(scope, input.row)))
    return false;
  const recovery = input.row.context.recovery;
  if (!recovery) throw new TypeError('not a communication recovery');
  const resolution = input.resolution ?? 'cleared';
  if (resolution !== 'cleared') {
    if (input.decision) throw new TypeError('an opt-out review decision clears its row');
    const view = await readCommunicationRecovery(scope, input.row);
    if (!view?.closureProposed && !view?.sendProposed)
      throw new TypeError('only a closure or a send proposal accepts approval or decline');
    if (view.sendProposed && resolution === 'approved' && !input.sent)
      throw new TypeError('an approved send is closed with what the gate sent');
  }
  if (input.sent && resolution !== 'approved') throw new TypeError('only an approved send carries a send');
  const review = recovery.communicationReview;
  let confirmed: { partyId: string; kind: 'call_only' | 'all_contact' | 'calls_allowed' } | null = null;
  let restore: { conversationId: string; control: 'desk' | 'handyman'; partyId: string } | null = null;
  if (review?.requiresConfirmation || input.decision) {
    if (!review?.requiresConfirmation || !input.decision || !input.row.conversationId)
      throw new TypeError('an explicit opt-out review decision is required');
    const principal = await loadPrincipal(scope, input.by.slice('party:'.length));
    if (!principal || !can(principal, 'approvals.decide'))
      throw new TypeError('opt-out review needs an approver');
    const [contact] = await scope.tx
      .select()
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, input.row.conversationId),
        ),
      );
    if (!contact) throw new TypeError('the conversation is missing');
    await scope.tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(eq(schema.conversations.businessId, scope.businessId), eq(schema.conversations.id, contact.id)),
      )
      .for('update');
    const current = await conversationControl(scope, contact.id);
    if (input.decision === 'confirm_opt_out') {
      if (
        review.proposedKind !== 'call_only' &&
        review.proposedKind !== 'calls_allowed' &&
        review.proposedKind !== 'all_contact'
      )
        throw new TypeError('the model did not propose a communication preference change');
      confirmed = { partyId: contact.partyId, kind: review.proposedKind };
    }
    if (
      current.revision === review.reviewRevision &&
      review.previousControl !== 'human' &&
      (input.decision === 'decline_opt_out' || review.proposedKind !== 'all_contact')
    )
      restore = { conversationId: contact.id, control: review.previousControl, partyId: contact.partyId };
  }
  if (attributedHold) {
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
    resolution,
    communicationDecision: input.decision,
    by: input.by,
    at: input.at,
    note: input.note.trim(),
    ...(input.sent ? { approvalItemId: recovery.itemId } : {}),
    ...(input.reply ? { reply: true } : {}),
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
      if (input.sent && item.proposal && !stored.file.turns.some((t) => t.id === input.sent!.turnId)) {
        const landed = landPersonMessage(
          {
            file: stored.file,
            partyId: stored.partyId,
            approver: input.by,
            channel: input.sent.channel,
            window: { state: 'open', reason: 'a send the autonomy ladder held, approved', opensUntil: null },
            bubbles: input.sent.body.split(/\n{2,}/).map((text) => ({ text, gapMs: 0 })),
            turnId: input.sent.turnId,
            sendId: `approved:${item.id}`,
            approvedItemId: item.id,
          },
          { now: () => input.at },
        );
        if (!landed.ok) throw new TypeError(landed.reason);
        const send = stored.file.sends.find((s) => s.turnId === input.sent!.turnId);
        if (send && item.proposal.template) send.templateId = item.proposal.template.id;
        if (item.proposal.offer) {
          recordOffer(stored.file, {
            at: input.at,
            turnId: input.sent.turnId,
            nowOffered: item.proposal.offer === 'now',
          });
          const party = partyOf(stored.file, stored.partyId);
          if (party) party.callOffered = true;
        }
      }
      // The route's permission check authorizes the operator; preserve the held item's approver
      // slot in its release, and the actual deciding party on exception.resolved.
      const release = releaseItem(stored.file, item.id, item.approver, input.note, { now: () => input.at });
      if (!release.ok) throw new TypeError(release.reason);
      await saveCaseFile(scope, stored, { by: input.by, now: input.at });
      if (input.sent && item.proposal)
        await enqueueJob(
          scope,
          {
            type: 'lead.nudges.start',
            payload: {
              caseFileId: stored.file.id,
              fromTurnId: input.sent.turnId,
              ...(item.proposal.nudge ? { afterNudge: item.proposal.nudge } : {}),
              ...(item.proposal.answers ? { answers: true as const } : {}),
              ...(item.proposal.sources?.length ? { sourceTurnIds: item.proposal.sources } : {}),
            },
            dedupeKey: `lead.nudges.start:${input.sent.turnId}`,
          },
          input.at,
        );
    }
  }
  if (restore) {
    const files = await openCaseFilesOf(scope, restore.partyId, true);
    const pending = (await listOpenExceptions(scope)).some(
      (row) =>
        row.conversationId === restore.conversationId ||
        (row.jobId && files.some((file) => file.jobId === row.jobId)),
    );
    const held = files.some((stored) =>
      stored.file.held.some((item) => !stored.file.releases.some((release) => release.itemId === item.id)),
    );
    if (!pending && !held)
      await setConversationControl(scope, {
        conversationId: restore.conversationId,
        control: restore.control,
        by: input.by,
        at: input.at,
      });
  }
  if (confirmed) {
    const current = await recordClassifiedOptOut(scope, {
      ...confirmed,
      turnIds: review!.sourceTurnIds,
      at: input.at,
    });
    // A stop Ben confirms from a review holds the conversation, as a sure stop does at intake: the
    // review itself no longer hands it over (the captain, 23 Oct 2026, Q16).
    if (current && confirmed.kind === 'all_contact' && input.row.conversationId)
      await setConversationControl(scope, {
        conversationId: input.row.conversationId,
        control: 'human',
        by: input.by,
        at: input.at,
      });
    if (current && confirmed.kind !== 'all_contact')
      for (const stored of await openCaseFilesOf(scope, confirmed.partyId, true)) {
        for (const id of review!.sourceTurnIds) {
          const source = stored.file.turns.find((turn) => turn.id === id) ?? {
            id,
            partyId: confirmed.partyId,
          };
          applyCommunicationPreference(stored.file, source, confirmed.kind === 'call_only');
        }
        await saveCaseFile(scope, stored, { by: input.by, now: input.at });
      }
  }
  return true;
}

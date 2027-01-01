/**
 * The commitment record's owner: the only writer of `commitments`. Every command writes the row and
 * its typed event in one `withBusiness` transaction.
 *
 * Ported from the incumbent's `job_obligations` (Revision 15's owner commands): one row per promise,
 * recorded once and idempotent on its source, an original deadline that never moves, and a closing
 * that needs evidence. Reworked: the holder is the job owners' vocabulary (HAO-1117, `JOB_OWNERS`),
 * the fields are `ScreenObligation`'s, and a card of Ben's queue is a commitment (`syncCommitments`),
 * so there is one list. The incumbent's lease, right-revoked and terms version belong to the
 * scoped-grants slice and are not carried.
 */
import { randomUUID } from 'node:crypto';
import {
  COMMITMENT_EVIDENCE_PATTERN,
  COMMITMENT_NEXT_ACTIONS,
  COMMITMENT_SOURCE_PATTERN,
  ScreenObligation,
  systemActor,
  type Actor,
  type CommitmentKind,
  type CommitmentDueBasis,
  type CommitmentNextAction,
  type CommitmentState,
  type JobOwner,
  type Role,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray } from 'drizzle-orm';

const { commitments, events, exceptions, nightVisits } = schema;

export const COMMITMENTS_ACTOR = systemActor('commitments');

export class CommitmentRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommitmentRuleError';
  }
}

export type Commitment = typeof commitments.$inferSelect;

export interface CommitmentInput {
  /** What it is opened from; one commitment per source. */
  sourceKey: string;
  /** Set for a callback: every card of one missed callback names the same key, so the database holds one commitment for it. */
  callbackKey?: string;
  kind: CommitmentKind;
  jobId?: string | null;
  conversationId?: string | null;
  homeVisitId?: string | null;
  accountableRole: Role;
  holder: JobOwner;
  /** A person who already has it. */
  holderPartyId?: string | null;
  /** The deadline it was made with. It never moves. */
  dueAt: Date;
  /** Whether that time was promised or is the desk's own review target. */
  dueBasis: CommitmentDueBasis;
  nextAction: CommitmentNextAction;
  by?: Actor;
  at: Date;
}

const isSeat = (holder: JobOwner) => holder.startsWith('seat:');

const where = (scope: BusinessScope, id: string) =>
  and(eq(commitments.businessId, scope.businessId), eq(commitments.id, id));

/**
 * Open a commitment once. The same source, or the same callback, again changes nothing and answers the one
 * already there, so a retried or concurrent sweep never makes a second.
 */
export async function openCommitment(
  scope: BusinessScope,
  input: CommitmentInput,
): Promise<{ commitmentId: string; opened: boolean }> {
  if (Number.isNaN(input.dueAt.getTime())) throw new CommitmentRuleError('a due time is a real time');
  if (!input.jobId && !input.conversationId && !input.homeVisitId)
    throw new CommitmentRuleError('a commitment is about a job, a conversation or a home visit');
  if (!COMMITMENT_SOURCE_PATTERN.test(input.sourceKey))
    throw new CommitmentRuleError('a commitment is opened from a record, named by its kind and id');
  const commitmentId = randomUUID();
  const by = input.by ?? COMMITMENTS_ACTOR;
  const person = input.holderPartyId ?? null;
  // Two sweeps can reach the same source together: the insert that loses answers the one that won.
  const [inserted] = await scope.tx
    .insert(commitments)
    .values({
      id: commitmentId,
      businessId: scope.businessId,
      kind: input.kind,
      sourceKey: input.sourceKey,
      callbackKey: input.callbackKey ?? null,
      jobId: input.jobId ?? null,
      conversationId: input.conversationId ?? null,
      homeVisitId: input.homeVisitId ?? null,
      accountableRole: input.accountableRole,
      holder: input.holder,
      holderPartyId: person,
      originalDueAt: input.dueAt,
      dueAt: input.dueAt,
      dueBasis: input.dueBasis,
      nextActionId: input.nextAction,
      // A seat keeps it for people, so someone must still say they have it; a skill needs no yes.
      acknowledgement: isSeat(input.holder) && !person ? 'pending' : 'none',
      state: person ? 'taken' : 'open',
      openedBy: by,
      openedAt: input.at,
      updatedAt: input.at,
    })
    .onConflictDoNothing()
    .returning({ id: commitments.id });
  if (!inserted) {
    const [prior] = await scope.tx
      .select({ id: commitments.id })
      .from(commitments)
      .where(
        and(
          eq(commitments.businessId, scope.businessId),
          input.callbackKey
            ? eq(commitments.callbackKey, input.callbackKey)
            : eq(commitments.sourceKey, input.sourceKey),
        ),
      );
    if (!prior) throw new CommitmentRuleError(`commitment for ${input.sourceKey} vanished`);
    return { commitmentId: prior.id, opened: false };
  }
  await appendEvent(scope, {
    type: 'commitment.opened',
    actor: by,
    subjectId: commitmentId,
    ...(input.jobId ? { jobId: input.jobId } : {}),
    payload: {
      kind: input.kind,
      sourceKey: input.sourceKey,
      holder: input.holder,
      dueAt: input.dueAt.toISOString(),
      dueBasis: input.dueBasis,
    },
    idempotencyKey: `commitment.opened:${commitmentId}`,
    occurredAt: input.at,
  });
  return { commitmentId, opened: true };
}

const lock = async (scope: BusinessScope, id: string): Promise<Commitment> => {
  const [row] = await scope.tx.select().from(commitments).where(where(scope, id)).for('update');
  if (!row) throw new CommitmentRuleError(`no commitment ${id}`);
  return row;
};

/** Hand the commitment to another holder, or to the person who took it. Answers false when it already is theirs. */
export async function holdCommitment(
  scope: BusinessScope,
  input: {
    commitmentId: string;
    holder: JobOwner;
    holderPartyId?: string | null;
    /** A handoff the owners' record asked for: it never takes a commitment a person already has. */
    automatic?: boolean;
    by?: Actor;
    at: Date;
  },
): Promise<{ held: boolean }> {
  const row = await lock(scope, input.commitmentId);
  if (row.state === 'closed') {
    if (input.automatic) return { held: false };
    throw new CommitmentRuleError('a closed commitment has no holder to change');
  }
  if (input.automatic && row.holderPartyId) return { held: false };
  const person = input.holderPartyId ?? null;
  if (row.holder === input.holder && row.holderPartyId === person) return { held: false };
  const by = input.by ?? COMMITMENTS_ACTOR;
  const needsYes = isSeat(input.holder) && !person;
  await scope.tx
    .update(commitments)
    .set({
      holder: input.holder,
      holderPartyId: person,
      // A new seat must say it has it; a skill, or a person who took it, needs no second yes.
      acknowledgement: needsYes ? 'pending' : person ? 'acknowledged' : 'none',
      acknowledgedBy: person ? `party:${person}` : null,
      acknowledgedAt: person ? input.at : null,
      state: person ? 'taken' : row.state === 'taken' ? 'open' : row.state,
      updatedAt: input.at,
    })
    .where(where(scope, row.id));
  await appendEvent(scope, {
    type: 'commitment.held',
    actor: by,
    subjectId: row.id,
    ...(row.jobId ? { jobId: row.jobId } : {}),
    payload: { from: row.holder, to: input.holder, holderPartyId: person },
    idempotencyKey: `commitment.held:${row.id}:${row.holder}:${input.holder}:${person ?? ''}:${input.at.getTime()}`,
    occurredAt: input.at,
  });
  return { held: true };
}

/** The holder says they have it. A party who acknowledges becomes the holder. */
export async function acknowledgeCommitment(
  scope: BusinessScope,
  input: { commitmentId: string; by: Actor; at: Date },
): Promise<{ acknowledged: boolean }> {
  const row = await lock(scope, input.commitmentId);
  if (row.state === 'closed') throw new CommitmentRuleError('a closed commitment needs no yes');
  if (row.acknowledgement === 'acknowledged') return { acknowledged: false };
  const partyId = input.by.startsWith('party:') ? input.by.slice('party:'.length) : null;
  const [handoff] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, row.id),
        inArray(events.type, ['commitment.opened', 'commitment.held']),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  await scope.tx
    .update(commitments)
    .set({
      acknowledgement: 'acknowledged',
      acknowledgedBy: input.by,
      acknowledgedAt: input.at,
      ...(partyId ? { holderPartyId: partyId, state: 'taken' as const } : {}),
      updatedAt: input.at,
    })
    .where(where(scope, row.id));
  await appendEvent(scope, {
    type: 'commitment.acknowledged',
    actor: input.by,
    subjectId: row.id,
    ...(row.jobId ? { jobId: row.jobId } : {}),
    payload: { by: input.by, holder: row.holder as JobOwner },
    // One yes for each handoff: the key is the opening or handover event this yes answers, so a seat
    // that hands the commitment back and takes it again in one clock tick still says it afresh.
    idempotencyKey: `commitment.acknowledged:${row.id}:${handoff!.seq}`,
    occurredAt: input.at,
  });
  return { acknowledged: true };
}

/** Move the commitment between open states (waiting on the customer, paused). Closing is `closeCommitment`'s. */
export async function moveCommitment(
  scope: BusinessScope,
  input: { commitmentId: string; to: Exclude<CommitmentState, 'closed'>; by?: Actor; at: Date },
): Promise<{ moved: boolean }> {
  const row = await lock(scope, input.commitmentId);
  if (row.state === 'closed') throw new CommitmentRuleError('a closed commitment does not move');
  if (row.state === input.to) return { moved: false };
  await scope.tx
    .update(commitments)
    .set({ state: input.to, updatedAt: input.at })
    .where(where(scope, row.id));
  await appendEvent(scope, {
    type: 'commitment.moved',
    actor: input.by ?? COMMITMENTS_ACTOR,
    subjectId: row.id,
    ...(row.jobId ? { jobId: row.jobId } : {}),
    payload: { from: row.state, to: input.to },
    idempotencyKey: `commitment.moved:${row.id}:${row.state}:${input.to}:${input.at.getTime()}`,
    occurredAt: input.at,
  });
  return { moved: true };
}

/**
 * The source's facts changed under an open commitment: bring the commitment's accountable role, next
 * step, subject or source in line. The deadline and the holder are never touched here.
 */
export async function reviseCommitment(
  scope: BusinessScope,
  input: {
    commitmentId: string;
    accountableRole?: Role;
    nextAction?: CommitmentNextAction;
    jobId?: string;
    sourceKey?: string;
    at: Date;
  },
): Promise<{ revised: boolean }> {
  const row = await lock(scope, input.commitmentId);
  if (row.state === 'closed') return { revised: false };
  const change: Record<string, string> = {};
  if (input.accountableRole && input.accountableRole !== row.accountableRole)
    change.accountableRole = input.accountableRole;
  if (input.nextAction && input.nextAction !== row.nextActionId) change.nextAction = input.nextAction;
  if (input.jobId && input.jobId !== row.jobId) change.jobId = input.jobId;
  if (input.sourceKey && input.sourceKey !== row.sourceKey) change.sourceKey = input.sourceKey;
  if (!Object.keys(change).length) return { revised: false };
  await scope.tx
    .update(commitments)
    .set({
      ...(change.accountableRole ? { accountableRole: change.accountableRole as Role } : {}),
      ...(change.nextAction ? { nextActionId: change.nextAction as CommitmentNextAction } : {}),
      ...(change.jobId ? { jobId: change.jobId } : {}),
      ...(change.sourceKey ? { sourceKey: change.sourceKey } : {}),
      updatedAt: input.at,
    })
    .where(where(scope, row.id));
  await appendEvent(scope, {
    type: 'commitment.revised',
    actor: COMMITMENTS_ACTOR,
    subjectId: row.id,
    ...((change.jobId ?? row.jobId) ? { jobId: change.jobId ?? row.jobId! } : {}),
    payload: change,
    idempotencyKey: `commitment.revised:${row.id}:${Object.values(change).join(':')}:${row.updatedAt.getTime()}`,
    occurredAt: input.at,
  });
  return { revised: true };
}

/**
 * The evidence is a record of this business that really closed this commitment: its own card with the
 * resolution it was closed with, or the night visit of its own report that is recorded safe. Ben's
 * close with no visit is checked by its only caller (`closeNightDutyWithoutVisit`), which reads the grant.
 */
async function requireEvidenceOf(scope: BusinessScope, row: Commitment, evidence: string): Promise<void> {
  const card = /^card:([^:]+):resolved:(.+)$/.exec(evidence);
  if (card) {
    const [found] = await scope.tx
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.id, card[1]!),
          eq(exceptions.resolution, card[2]! as (typeof exceptions.$inferSelect)['resolution'] & string),
        ),
      );
    if (!found || row.sourceKey !== `card:${found.id}`)
      throw new CommitmentRuleError(`${evidence} is not the resolution of this commitment's card`);
    return;
  }
  const safe = /^night_visit:([^:]+):made_safe$/.exec(evidence);
  if (safe) {
    const [visit] = await scope.tx
      .select({ jobId: nightVisits.jobId, status: nightVisits.status })
      .from(nightVisits)
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, safe[1]!)));
    if (!visit || visit.status !== 'safe' || row.sourceKey !== `job:${visit.jobId}`)
      throw new CommitmentRuleError(`${evidence} is not a visit that made this report's home safe`);
    return;
  }
  const none = /^job:([^:]+):closed_no_visit:/.exec(evidence);
  if (none && row.sourceKey !== `job:${none[1]}`)
    throw new CommitmentRuleError(`${evidence} does not close this commitment's report`);
}

/** Close the commitment with the record that closed it. A closing with no evidence is refused. */
export async function closeCommitment(
  scope: BusinessScope,
  input: { commitmentId: string; evidence: string; by?: Actor; at: Date },
): Promise<{ closed: boolean }> {
  if (!COMMITMENT_EVIDENCE_PATTERN.test(input.evidence))
    throw new CommitmentRuleError(
      "a commitment closes on a record: a card resolution, a visit that made the home safe, or Ben's close with no visit",
    );
  const row = await lock(scope, input.commitmentId);
  if (row.state === 'closed') return { closed: false };
  await requireEvidenceOf(scope, row, input.evidence);
  await scope.tx
    .update(commitments)
    .set({ state: 'closed', closingEvidence: input.evidence, closedAt: input.at, updatedAt: input.at })
    .where(where(scope, row.id));
  await appendEvent(scope, {
    type: 'commitment.closed',
    actor: input.by ?? COMMITMENTS_ACTOR,
    subjectId: row.id,
    ...(row.jobId ? { jobId: row.jobId } : {}),
    payload: { evidence: input.evidence },
    idempotencyKey: `commitment.closed:${row.id}`,
    occurredAt: input.at,
  });
  return { closed: true };
}

/** Every commitment of the business, oldest first. */
export async function readCommitments(scope: BusinessScope): Promise<Commitment[]> {
  const rows = await scope.tx.select().from(commitments).where(eq(commitments.businessId, scope.businessId));
  return rows.sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * The row as a screen reads it. A seat that keeps the commitment for people shows as a system holder
 * named by the seat; a person who took it shows as that party.
 */
export function toScreenObligation(row: Commitment): ScreenObligation {
  const holder = row.holderPartyId
    ? { kind: 'party' as const, id: row.holderPartyId }
    : isSeat(row.holder as JobOwner) || row.holder === 'rules'
      ? { kind: 'system' as const, id: row.holder }
      : { kind: 'agent' as const, id: row.holder };
  const subject = row.jobId ?? row.conversationId ?? row.homeVisitId!;
  const acknowledgedBy = row.acknowledgedBy;
  const ackHolder = acknowledgedBy
    ? acknowledgedBy.startsWith('party:')
      ? { kind: 'party' as const, id: acknowledgedBy.slice('party:'.length) }
      : acknowledgedBy.startsWith('agent:')
        ? { kind: 'agent' as const, id: acknowledgedBy.slice('agent:'.length) }
        : { kind: 'system' as const, id: acknowledgedBy.slice('system:'.length) }
    : undefined;
  return ScreenObligation.parse({
    subjects: [{ business: row.businessId, id: subject }],
    accountableRole: row.accountableRole,
    holder,
    dueAt: row.dueAt.toISOString(),
    nextAction: {
      id: row.nextActionId,
      label: COMMITMENT_NEXT_ACTIONS[row.nextActionId as CommitmentNextAction],
    },
    ...(row.closingEvidence ? { closingEvidence: row.closingEvidence } : {}),
    acknowledgement: {
      state: row.acknowledgement,
      ...(ackHolder ? { by: ackHolder } : {}),
      ...(row.acknowledgedAt ? { at: row.acknowledgedAt.toISOString() } : {}),
    },
    state: row.state,
  });
}

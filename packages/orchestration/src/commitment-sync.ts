/**
 * Keeps one list: every card of Ben's queue that asks something of a person is a commitment, held by
 * the owner of its job (HAO-1117's `job.owner_set`), and a commitment whose card closed is closed
 * with the card's resolution as its evidence. The worker runs it after the job-owner sweep, so a
 * stage change or a card raised anywhere reaches the record without each writer remembering to say so.
 */
import {
  cardOwner,
  commitmentEvidence,
  commitmentNextAction,
  commitmentSource,
  CALLBACK_REASONS,
  isNoteItem,
  SKILLS,
  type CommitmentDueBasis,
  type CommitmentKind,
  type ExceptionKind,
  type JobOwner,
  type Role,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, gte, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { syncComplaintPauses } from './complaint-pause';
import { closeCommitment, holdCommitment, openCommitment, reviseCommitment } from './commitments';

const { commitments, events, exceptions } = schema;

/**
 * How long a card stands before it is overdue when it names no time of its own. A card of high
 * urgency (a refund, a complaint) is due within the hour; any other the next day.
 */
export const CARD_DUE_MINUTES = { urgent: 60, ordinary: 24 * 60 } as const;
export const URGENT_FROM = 80;
/**
 * The first moment the record tracks cards. A card still standing then, or raised since, has a
 * commitment however long the sweep was down before it saw the card, if it resolved from then on; one
 * that resolved earlier is history and gets none unless it already has one.
 */
export const COMMITMENTS_ACTIVE_FROM = new Date('2026-12-28T00:00:00.000Z');

type CardRow = typeof exceptions.$inferSelect;

/** The role accountable for a card: the founder's, or the desk's (Ben). */
const roleOf = (row: CardRow): Role => (row.assignee === 'founder' ? 'owner' : 'operator');

/**
 * When a card is due. Only a booked callback's slot was promised, so it is `agreed`. A call task's
 * time is the desk's own target even when the card names it, and any other card gets one by urgency:
 * both are `review_target`, never promised to anyone.
 */
export function cardDue(row: CardRow): { at: Date; basis: CommitmentDueBasis } {
  const context = row.context as {
    callTask?: { dueAt?: string };
    callback?: { startsAt?: string };
  };
  const promised = context.callback?.startsAt;
  if (promised && !Number.isNaN(Date.parse(promised))) return { at: new Date(promised), basis: 'agreed' };
  const target = context.callTask?.dueAt;
  if (target && !Number.isNaN(Date.parse(target))) return { at: new Date(target), basis: 'review_target' };
  const minutes = row.urgency >= URGENT_FROM ? CARD_DUE_MINUTES.urgent : CARD_DUE_MINUTES.ordinary;
  return { at: new Date(row.raisedAt.getTime() + minutes * 60_000), basis: 'review_target' };
}

/** The owner last recorded for a job (`job.owner_set`), or null when none is. */
async function jobOwnerOf(scope: BusinessScope, jobId: string): Promise<JobOwner | null> {
  const [row] = await scope.tx
    .select({ owner: sql<string>`${events.payload}->>'owner'` })
    .from(events)
    .where(
      and(eq(events.businessId, scope.businessId), eq(events.jobId, jobId), eq(events.type, 'job.owner_set')),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return (row?.owner as JobOwner | undefined) ?? null;
}

/** Who holds a card's commitment: its job's recorded owner, else the owner its kind has. */
async function holderOf(scope: BusinessScope, row: CardRow): Promise<JobOwner> {
  if (row.jobId) {
    const owner = await jobOwnerOf(scope, row.jobId);
    if (owner) return owner;
  }
  const owner = cardOwner({ kind: row.kind as ExceptionKind, reason: row.reason });
  if (owner.seat) return `seat:${owner.seat}`;
  return SKILLS[owner.skill].built ? owner.skill : `seat:${SKILLS[owner.skill].seat}`;
}

/**
 * The card is a note, which asks nothing of a person, or is about a Google review: a commitment is about a
 * job, a conversation or a home visit, and a review is none of them, so the complaints seat keeps its card in
 * its own queue and no commitment is opened or closed for it.
 */
const isNote = (row: CardRow) =>
  row.googleReviewId !== null ||
  isNoteItem({
    kind: row.kind,
    reason: row.reason,
    recovery: (row.context as { recovery?: unknown }).recovery,
    turnId: (row.context as { turnId?: unknown }).turnId,
  });

export interface CommitmentSyncResult {
  opened: number;
  held: number;
  closed: number;
}

const kindOf = (row: CardRow): CommitmentKind =>
  (CALLBACK_REASONS as readonly string[]).includes(row.reason) ? 'callback' : 'card';

/** The card a missed callback's card names as the one it replaces (`context.replaces`), if it is in this business. */
async function replacedCard(scope: BusinessScope, row: CardRow): Promise<CardRow | null> {
  const replaces = (row.context as { replaces?: string }).replaces;
  if (kindOf(row) !== 'callback' || !replaces) return null;
  const [older] = await scope.tx
    .select()
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, replaces)));
  return older ?? null;
}

/**
 * The first booking of a callback, found through the cards, never through a commitment: any sweep,
 * whatever it has already seen, names the same root, so the database's unique key holds one commitment.
 */
async function firstBooking(scope: BusinessScope, row: CardRow): Promise<CardRow> {
  let root = row;
  const seen = new Set([row.id]);
  for (
    let older = await replacedCard(scope, root);
    older && !seen.has(older.id);
    older = await replacedCard(scope, root)
  ) {
    seen.add(older.id);
    root = older;
  }
  return root;
}

/** One card's commitment brought in line: opened, carried from the card it replaced, revised, handed over. */
export async function foldCard(
  scope: BusinessScope,
  row: CardRow,
  at: Date,
  result: CommitmentSyncResult,
): Promise<string> {
  const sourceKey = commitmentSource.card(row.id);
  const older = await replacedCard(scope, row);
  const first = kindOf(row) === 'callback' ? await firstBooking(scope, row) : row;
  // The agreed time stays the deadline through a miss, whatever the next card says of its own.
  const due = cardDue(first);
  const holder = await holderOf(scope, row);
  const opened = await openCommitment(scope, {
    sourceKey,
    ...(kindOf(row) === 'callback' ? { callbackKey: `callback:${first.id}` } : {}),
    kind: kindOf(row),
    jobId: row.jobId,
    conversationId: row.conversationId,
    homeVisitId: row.homeVisitId,
    accountableRole: roleOf(row),
    holder,
    dueAt: due.at,
    dueBasis: due.basis,
    nextAction: commitmentNextAction(row.kind as ExceptionKind, row.reason),
    at,
  });
  if (opened.opened) {
    result.opened += 1;
    return opened.commitmentId;
  }
  await reviseCommitment(scope, {
    commitmentId: opened.commitmentId,
    accountableRole: roleOf(row),
    nextAction: commitmentNextAction(row.kind as ExceptionKind, row.reason),
    ...(row.jobId ? { jobId: row.jobId } : {}),
    // The source moves only forward, to the card that replaces: a sweep still holding the booking never moves it back.
    ...(older ? { sourceKey } : {}),
    at,
  });
  // A job whose owner changed hands its commitments over, unless a person already took the card.
  const { held } = await holdCommitment(scope, {
    commitmentId: opened.commitmentId,
    holder,
    automatic: true,
    at,
  });
  if (held) result.held += 1;
  return opened.commitmentId;
}

/** Make the commitments agree with the queue. Running it again with nothing changed changes nothing. */
export async function syncCommitments(
  scope: BusinessScope,
  at: Date,
  options: { activeFrom?: Date } = {},
): Promise<CommitmentSyncResult> {
  const result: CommitmentSyncResult = { opened: 0, held: 0, closed: 0 };
  const mine = eq(exceptions.businessId, scope.businessId);
  // Cards still standing, oldest first so a replacement meets the commitment it carries on.
  const open = await scope.tx
    .select()
    .from(exceptions)
    .where(and(mine, isNull(exceptions.resolvedAt)))
    .orderBy(exceptions.raisedAt, exceptions.id);
  for (const row of open) if (!isNote(row)) await foldCard(scope, row, at, result);

  // Cards that resolved: the commitment they had closes with them, whatever its age. A card raised and
  // resolved between two sweeps has none yet, so every card that resolved since the record began is
  // folded and closed too, however late the sweep comes; those closed before it are history.
  const since = options.activeFrom ?? COMMITMENTS_ACTIVE_FROM;
  const resolved = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        mine,
        isNotNull(exceptions.resolvedAt),
        isNotNull(exceptions.resolution),
        sql`not exists (select 1 from ${commitments} c where c.business_id = ${exceptions.businessId}
          and c.source_key = 'card:' || ${exceptions.id}::text and c.state = 'closed')`,
        or(
          gte(exceptions.resolvedAt, since),
          sql`exists (select 1 from ${commitments} c where c.business_id = ${exceptions.businessId}
            and c.source_key = 'card:' || ${exceptions.id}::text)`,
        ),
      ),
    )
    .orderBy(exceptions.resolvedAt, exceptions.id);
  for (const row of resolved) {
    if (isNote(row)) continue;
    const [have] = await scope.tx
      .select({ id: commitments.id, state: commitments.state })
      .from(commitments)
      .where(
        and(
          eq(commitments.businessId, scope.businessId),
          kindOf(row) === 'callback'
            ? eq(commitments.callbackKey, `callback:${(await firstBooking(scope, row)).id}`)
            : eq(commitments.sourceKey, commitmentSource.card(row.id)),
        ),
      );
    if (have?.state === 'closed') continue;
    // A booking a missed-call card replaced is that card's commitment, carried on by the replacement,
    // which closes it when it resolves: the booking's own closing is not the promise being kept.
    const [next] = await scope.tx
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(and(mine, sql`${exceptions.context}->>'replaces' = ${row.id}`));
    if (next) continue;
    // A replacement closes the commitment its booking opened, so the source moves to it first.
    const replaced = kindOf(row) === 'callback' && (row.context as { replaces?: string }).replaces;
    const commitmentId = have && !replaced ? have.id : await foldCard(scope, row, at, result);
    await closeCommitment(scope, {
      commitmentId,
      evidence: commitmentEvidence.card(row.id, row.resolution ?? 'resolved'),
      at: row.resolvedAt!,
    });
    result.closed += 1;
  }
  await syncComplaintPauses(scope, at);
  return result;
}

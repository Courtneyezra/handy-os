/**
 * Ben's Messages inbox (`GET /v1/desk/messages`): every customer conversation with a message in the
 * last fortnight whose job is still open (or that has no job yet), newest activity first, with its
 * last message, who sent it, and since when the customer has waited on us. A fixed read over the
 * rows; it decides and sends nothing.
 */
import {
  DESK_MESSAGE_PREVIEW_CHARS,
  DESK_MESSAGES_LIMIT,
  ROLE_CAPABILITIES,
  ROLES,
  type DeskMessagesRow,
  type DeskMessagesView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { OPEN_STAGES } from './jobs';
import { readSenders } from './senders';

const { assignments, conversations, jobs, objectives, parties, roleAssignments, turns } = schema;

/** How far back a conversation's last message may be and still be current. */
const CURRENT_WINDOW_MS = 14 * 24 * 60 * 60_000;

/** Roles that make a party one of us, not a customer: anyone who sees the desk or takes offers. */
const NOT_CUSTOMER_ROLES = ROLES.filter((role) =>
  ROLE_CAPABILITIES[role].some(
    (capability) => capability === 'desk.view_all' || capability === 'offers.respond',
  ),
);

/** A message's first words on one line. */
const preview = (body: string) => {
  const line = body.replace(/\s+/g, ' ').trim();
  return line.length > DESK_MESSAGE_PREVIEW_CHARS
    ? `${line.slice(0, DESK_MESSAGE_PREVIEW_CHARS - 1)}…`
    : line;
};

export async function deskMessages(scope: BusinessScope, now: Date): Promise<DeskMessagesView> {
  const empty = { at: now.toISOString(), rows: [] };
  const since = new Date(now.getTime() - CURRENT_WINDOW_MS);
  // Every turn of the fortnight, oldest first: the last of each conversation is its latest message,
  // and walking them in order says whether the customer still waits.
  const recent = await scope.tx
    .select({
      id: turns.id,
      conversationId: turns.conversationId,
      at: turns.occurredAt,
      direction: turns.direction,
      channel: turns.channel,
      status: turns.status,
      approver: turns.approver,
    })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), gte(turns.occurredAt, since)))
    // At the same instant her message comes before the reply to it.
    .orderBy(asc(turns.occurredAt), asc(turns.direction), asc(turns.id));
  if (!recent.length) return empty;

  const ids = [...new Set(recent.map((turn) => turn.conversationId))];
  const rows = await scope.tx
    .select({
      id: conversations.id,
      partyId: conversations.partyId,
      jobId: conversations.jobId,
      control: conversations.control,
      threadHeldBy: conversations.threadHeldBy,
      customerName: parties.displayName,
      jobTitle: objectives.title,
      jobStage: jobs.stage,
      jobClosedAt: jobs.closedAt,
    })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .leftJoin(jobs, and(eq(jobs.businessId, conversations.businessId), eq(jobs.id, conversations.jobId)))
    .leftJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(conversations.businessId, scope.businessId), inArray(conversations.id, ids)));

  // Handymen and staff write to us too; their threads are not customer conversations.
  const staff = new Set(
    (
      await scope.tx
        .select({ partyId: roleAssignments.partyId })
        .from(roleAssignments)
        .where(
          and(
            eq(roleAssignments.businessId, scope.businessId),
            inArray(roleAssignments.partyId, [...new Set(rows.map((row) => row.partyId))]),
            inArray(roleAssignments.role, NOT_CUSTOMER_ROLES),
            isNull(roleAssignments.revokedAt),
          ),
        )
    ).map((row) => row.partyId),
  );
  const current = rows.filter(
    (row) =>
      !staff.has(row.partyId) &&
      (row.jobId === null || (row.jobClosedAt === null && OPEN_STAGES.includes(row.jobStage!))),
  );
  if (!current.length) return empty;

  const last = new Map<string, (typeof recent)[number]>();
  const waiting = new Map<string, Date | null>();
  for (const turn of recent) {
    last.set(turn.conversationId, turn);
    if (turn.direction === 'outbound') {
      // Only words that left answer her: a message still sending, or one that failed, does not.
      if (turn.status === 'sent' || turn.status === 'delivered') waiting.set(turn.conversationId, null);
    } else if (turn.channel !== 'call' && !waiting.get(turn.conversationId)) {
      // A call is answered or it raises its own card; a written message is what waits here.
      waiting.set(turn.conversationId, turn.at);
    }
  }

  const jobIds = current.flatMap((row) => (row.jobId ? [row.jobId] : []));
  const leads = new Map(
    jobIds.length
      ? (
          await scope.tx
            .select({ jobId: assignments.jobId, name: parties.displayName })
            .from(assignments)
            .innerJoin(
              parties,
              and(
                eq(parties.businessId, assignments.businessId),
                eq(parties.id, assignments.contractorPartyId),
              ),
            )
            .where(
              and(
                eq(assignments.businessId, scope.businessId),
                inArray(assignments.jobId, jobIds),
                eq(assignments.role, 'lead'),
                isNull(assignments.releasedAt),
              ),
            )
        ).map((row) => [row.jobId, row.name])
      : [],
  );

  const shown = current
    .flatMap((row) => {
      const turn = last.get(row.id);
      return turn ? [{ row, turn }] : [];
    })
    .sort((a, b) => b.turn.at.getTime() - a.turn.at.getTime() || a.row.id.localeCompare(b.row.id))
    .slice(0, DESK_MESSAGES_LIMIT);
  const bodies = new Map(
    (
      await scope.tx
        .select({ id: turns.id, body: turns.body })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            inArray(
              turns.id,
              shown.map(({ turn }) => turn.id),
            ),
          ),
        )
    ).map((turn) => [turn.id, turn.body]),
  );
  const senderOf = await readSenders(scope, [
    ...shown.map(({ turn }) => turn.approver),
    ...shown.map(({ row }) => row.threadHeldBy),
  ]);

  const out: DeskMessagesRow[] = shown.map(({ row, turn }) => {
    const heldBy = row.threadHeldBy
      ? senderOf({ direction: 'outbound', approver: row.threadHeldBy }).fromName
      : null;
    const lead = row.jobId ? (leads.get(row.jobId) ?? null) : null;
    const holder = row.threadHeldBy ? 'person' : row.control === 'handyman' && lead ? 'handyman' : 'desk';
    return {
      conversationId: row.id,
      jobId: row.jobId,
      customerName: row.customerName,
      title: row.jobTitle ?? null,
      stage: row.jobStage ?? null,
      holder,
      holderName: holder === 'person' ? heldBy : holder === 'handyman' ? lead : null,
      last: {
        at: turn.at.toISOString(),
        ...senderOf(turn),
        channel: turn.channel,
        body: preview(bodies.get(turn.id) ?? ''),
      },
      waitingSince: waiting.get(row.id)?.toISOString() ?? null,
    };
  });
  return { at: now.toISOString(), rows: out };
}

/**
 * The live pipeline (`GET /v1/desk/live`): every customer conversation with a message in the last
 * fortnight whose job is still open (or that has no job yet), newest activity first, with how far it
 * has got and who is answering. A fixed read over the rows; it decides and sends nothing.
 */
import {
  DESK_LIVE_LIMIT,
  ROLE_CAPABILITIES,
  ROLES,
  type DeskLiveRow,
  type DeskLiveView,
  type LiveStage,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { quoteLinksWereSent } from '@handy-os/quoting';
import { and, desc, eq, gte, inArray, isNull, max, min } from 'drizzle-orm';
import { OPEN_STAGES } from './jobs';
import { londonDate } from './london';

const {
  assignments,
  conversations,
  jobs,
  objectives,
  parties,
  quotePriceLocks,
  quotes,
  quoteVersions,
  roleAssignments,
  turns,
} = schema;

/** How far back a conversation's last message may be and still be live. */
const LIVE_WINDOW_MS = 14 * 24 * 60 * 60_000;

/** Roles that make a party one of us, not a customer: anyone who sees the desk or takes offers. */
const NOT_CUSTOMER_ROLES = ROLES.filter((role) =>
  ROLE_CAPABILITIES[role].some(
    (capability) => capability === 'desk.view_all' || capability === 'offers.respond',
  ),
);

/** Job stages that are past the quote: the customer has accepted and booked. */
const ACCEPTED_STAGES = new Set(['accepted', 'scheduled', 'in_progress', 'verifying']);
/** Job stages still being scoped. */
const CHATTING_STAGES = new Set(['scoping', 'chat_scoping']);

const ukDay = (instant: Date) => {
  const { year, month, day } = londonDate(instant);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

export async function deskLive(scope: BusinessScope, now: Date): Promise<DeskLiveView> {
  const since = new Date(now.getTime() - LIVE_WINDOW_MS);
  const recent = await scope.tx
    .select({
      conversationId: turns.conversationId,
      last: max(turns.occurredAt),
    })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), gte(turns.occurredAt, since)))
    .groupBy(turns.conversationId);
  if (!recent.length) return { at: now.toISOString(), rows: [] };

  const ids = recent.map((row) => row.conversationId);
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

  // Handymen and staff write to us too; their threads are not the customer pipeline.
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
  const live = rows.filter(
    (row) =>
      !staff.has(row.partyId) &&
      (row.jobId === null || (row.jobClosedAt === null && OPEN_STAGES.includes(row.jobStage!))),
  );
  if (!live.length) return { at: now.toISOString(), rows: [] };
  const liveIds = live.map((row) => row.id);

  // The latest message each way, and when the customer first wrote.
  const lastBy = await scope.tx
    .select({ conversationId: turns.conversationId, direction: turns.direction, last: max(turns.occurredAt) })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.conversationId, liveIds)))
    .groupBy(turns.conversationId, turns.direction);
  const firstIn = new Map(
    (
      await scope.tx
        .select({ conversationId: turns.conversationId, first: min(turns.occurredAt) })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            inArray(turns.conversationId, liveIds),
            eq(turns.direction, 'inbound'),
          ),
        )
        .groupBy(turns.conversationId)
    ).map((row) => [row.conversationId, row.first]),
  );
  const lastIn = new Map<string, Date>();
  const lastOut = new Map<string, Date>();
  for (const row of lastBy)
    if (row.last) (row.direction === 'inbound' ? lastIn : lastOut).set(row.conversationId, row.last);

  // The quote on each job: its amount, whether its link went, and whether the customer opened it.
  const jobIds = live.flatMap((row) => (row.jobId ? [row.jobId] : []));
  // The latest standing version of each job's quote: drafted, approved or with Ben. A customer's
  // reply after it does not hide it here; the amount is still what is on the table.
  const versions = new Map<string, { id: string; status: string; totalPence: number }>();
  if (jobIds.length)
    for (const row of await scope.tx
      .select({
        jobId: quotes.jobId,
        id: quoteVersions.id,
        status: quoteVersions.status,
        totalPence: quoteVersions.totalPence,
      })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          inArray(quotes.jobId, jobIds),
          inArray(quoteVersions.status, ['draft', 'approved', 'held']),
        ),
      )
      .orderBy(desc(quoteVersions.versionNo)))
      if (!versions.has(row.jobId)) versions.set(row.jobId, row);
  const sent = await quoteLinksWereSent(
    scope,
    [...versions.values()].filter((version) => version.status === 'approved').map((version) => version.id),
  );
  const versionIds = [...versions.values()].map((version) => version.id);
  const opened = new Set(
    versionIds.length
      ? (
          await scope.tx
            .select({ id: quotePriceLocks.quoteVersionId })
            .from(quotePriceLocks)
            .where(
              and(
                eq(quotePriceLocks.businessId, scope.businessId),
                inArray(quotePriceLocks.quoteVersionId, versionIds),
              ),
            )
        ).map((row) => row.id)
      : [],
  );

  // Who is answering: the handyman who holds the job, or the person holding the thread.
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
  const holderIds = live.flatMap((row) =>
    row.threadHeldBy?.startsWith('party:') ? [row.threadHeldBy.slice('party:'.length)] : [],
  );
  const holders = new Map(
    holderIds.length
      ? (
          await scope.tx
            .select({ id: parties.id, name: parties.displayName })
            .from(parties)
            .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, holderIds)))
        ).map((row) => [row.id, row.name])
      : [],
  );

  const today = ukDay(now);
  const out: DeskLiveRow[] = live.flatMap((row) => {
    const inAt = lastIn.get(row.id);
    const outAt = lastOut.get(row.id);
    const lastAt = inAt && (!outAt || inAt >= outAt) ? inAt : outAt;
    if (!lastAt) return [];
    const version = row.jobId ? versions.get(row.jobId) : undefined;
    const stage: LiveStage =
      row.jobStage && ACCEPTED_STAGES.has(row.jobStage)
        ? 'accepted'
        : version && opened.has(version.id) && sent.has(version.id)
          ? 'quote_viewed'
          : version && sent.has(version.id)
            ? 'quote_sent'
            : version
              ? 'quote_drafted'
              : row.jobStage && CHATTING_STAGES.has(row.jobStage)
                ? 'chatting'
                : 'new';
    const heldBy = row.threadHeldBy?.startsWith('party:')
      ? holders.get(row.threadHeldBy.slice('party:'.length))
      : undefined;
    const lead = row.jobId ? leads.get(row.jobId) : undefined;
    const holder = heldBy ? 'ben' : row.control === 'handyman' && lead ? 'handyman' : 'desk';
    const first = firstIn.get(row.id);
    return [
      {
        conversationId: row.id,
        jobId: row.jobId,
        customerName: row.customerName,
        title: row.jobTitle ?? null,
        stage,
        quotePence: version ? version.totalPence : null,
        holder,
        holderName: holder === 'ben' ? (heldBy ?? null) : holder === 'handyman' ? (lead ?? null) : null,
        lastMessageAt: lastAt.toISOString(),
        lastFrom: lastAt === inAt ? 'customer' : 'us',
        newToday: first ? ukDay(first) === today : false,
      },
    ];
  });
  out.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  return { at: now.toISOString(), rows: out.slice(0, DESK_LIVE_LIMIT) };
}

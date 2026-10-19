/**
 * The ops console (WP9): one-tap takeover and release of a customer's thread (PRD.md requirement 11,
 * non-negotiable 7). Through the desk's `ThreadHolds` seam; today's implementation is the
 * conversation's control (`conversationThreadHolds`, @handy-os/comms), replaced by WP3's
 * `human_holds_thread` once it lands. Proved by apps/api/src/ops/threads.test.ts and the journey
 * `ben-takes-thread-agent-muted-releases`.
 */
import { conversationThreadHolds } from '@handy-os/comms';
import { isUuid, partyActor, type Actor, type ThreadView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { loadCaseFile, type ThreadHoldState, type ThreadHolds } from '@handy-os/desk';
import { and, desc, eq } from 'drizzle-orm';
import { OpsRefusal, opsRead, opsWrite, type OpsContext } from './serve';

const { conversations, jobs, parties, caseFiles } = schema;

/** The thread as the console shows it: who changed it last, by name when that was a person. */
async function viewOf(scope: BusinessScope, state: ThreadHoldState): Promise<ThreadView> {
  return {
    conversationId: state.conversationId,
    jobId: state.jobId,
    control: state.control,
    held: state.held,
    by: state.by ? await nameOf(scope, state.by) : null,
    since: state.since?.toISOString() ?? null,
  };
}

async function nameOf(scope: BusinessScope, actor: Actor): Promise<string> {
  const partyId = actor.startsWith('party:') ? actor.slice('party:'.length) : null;
  if (!partyId) return actor;
  const [row] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return row?.name ?? actor;
}

/** The conversation of the job's customer: the latest when there are several. */
async function conversationOfJob(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ id: conversations.id })
    .from(jobs)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, jobs.businessId), eq(conversations.partyId, jobs.customerPartyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);
  return row?.id ?? null;
}

export function mountThreads(ctx: OpsContext, holds: ThreadHolds = conversationThreadHolds): void {
  opsRead(ctx, 'deskThread', async ({ scope, params }) => {
    if (!isUuid(params.conversationId)) return null;
    const state = await holds.state(scope, params.conversationId!);
    if (!state) return null;
    const files = await scope.tx
      .select({ id: caseFiles.id })
      .from(caseFiles)
      .where(
        and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.conversationId, state.conversationId)),
      )
      .orderBy(caseFiles.openedAt, caseFiles.id);
    const stored = await Promise.all(files.map((file) => loadCaseFile(scope, file.id)));
    const channelTurns = await scope.tx
      .select({
        id: schema.turns.id,
        at: schema.turns.occurredAt,
        direction: schema.turns.direction,
        body: schema.turns.body,
      })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, state.conversationId),
        ),
      );
    const messages = [
      ...new Map(
        [
          ...channelTurns.map((turn) => ({ ...turn, at: turn.at.toISOString() })),
          ...stored.flatMap((file) => file?.file.turns ?? []),
        ].map((turn) => [turn.id, { id: turn.id, at: turn.at, direction: turn.direction, body: turn.body }]),
      ).values(),
    ].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return { ...(await viewOf(scope, state)), messages };
  });
  opsRead(ctx, 'deskJobThread', async ({ scope, params }) => {
    if (!isUuid(params.jobId)) return null;
    const conversationId = await conversationOfJob(scope, params.jobId!);
    const state = conversationId ? await holds.state(scope, conversationId) : null;
    return state ? viewOf(scope, state) : null;
  });
  for (const [key, change] of [
    ['deskTakeThread', holds.take.bind(holds)],
    ['deskReleaseThread', holds.release.bind(holds)],
  ] as const)
    opsWrite(ctx, key, async ({ scope, params, principal, now }) => {
      if (!isUuid(params.conversationId)) throw new OpsRefusal(404, 'not_found');
      const result = await change(scope, {
        conversationId: params.conversationId!,
        by: partyActor(principal.partyId),
        at: now,
      }).catch((error: unknown) => {
        if (error instanceof TypeError) throw new OpsRefusal(400, 'bad_request');
        throw error;
      });
      if (!result) throw new OpsRefusal(404, 'not_found');
      return { ...(await viewOf(scope, result.state)), changed: result.changed };
    });
}

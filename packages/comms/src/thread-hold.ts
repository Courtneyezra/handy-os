/**
 * The default implementation of the desk's `ThreadHolds` seam (@handy-os/desk, thread-hold.ts):
 * Ben's takeover is the conversation's control `human`, written only by `setConversationControl`.
 * While it is set the desk composes nothing and the gate sends nothing automated (gate.ts); Ben's
 * own reply still goes.
 *
 * Release hands the thread to the assigned handyman when the customer has a live job with a lead,
 * one change per job so each carries the job it is about (the transfer evidence `liveJobsOf` reads),
 * and to the desk otherwise. A job placed while Ben held the thread is handed over here, because
 * placement leaves his takeover standing (orchestration offers.ts).
 *
 * WP3's `human_holds_thread` flag and `human.took_thread` / `human.released_thread` events replace
 * this behind the same interface once they land.
 */
import {
  listOpenExceptions,
  resolveException,
  type ThreadHoldChange,
  type ThreadHoldState,
  type ThreadHolds,
} from '@handy-os/desk';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { conversationControl, setConversationControl } from './conversations';
import { lockContact } from './contact-lock';
import { LIVE_JOB_STAGES } from './live-jobs';

const { assignments, conversations, jobs } = schema;

async function stateOf(scope: BusinessScope, conversationId: string): Promise<ThreadHoldState | null> {
  const [row] = await scope.tx
    .select({ partyId: conversations.partyId, jobId: conversations.jobId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!row) return null;
  const { control, by, since } = await conversationControl(scope, conversationId);
  return {
    conversationId,
    jobId: row.jobId,
    partyId: row.partyId,
    control,
    held: control === 'human',
    by,
    since,
  };
}

/** The customer's live jobs with a lead on them, whoever holds the thread. */
async function ledJobs(scope: BusinessScope, partyId: string): Promise<string[]> {
  const rows = await scope.tx
    .selectDistinct({ jobId: jobs.id })
    .from(jobs)
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, jobs.businessId),
        eq(assignments.jobId, jobs.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        inArray(jobs.stage, [...LIVE_JOB_STAGES]),
      ),
    );
  return rows.map((row) => row.jobId).sort();
}

async function lock(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const [contact] = await scope.tx
    .select({ partyId: conversations.partyId, jobId: conversations.jobId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!contact) return false;
  await lockContact(scope, contact.partyId, contact.jobId);
  const [row] = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)))
    .for('update');
  return !!row;
}

export const conversationThreadHolds: ThreadHolds = {
  state: stateOf,

  async take(scope, { conversationId, by, at }: ThreadHoldChange) {
    if (!(await lock(scope, conversationId))) return null;
    const before = (await stateOf(scope, conversationId))!;
    if (before.held) return { changed: false, state: before };
    await setConversationControl(scope, {
      conversationId,
      control: 'human',
      by,
      at,
      ...(before.jobId ? { jobId: before.jobId } : {}),
    });
    return { changed: true, state: (await stateOf(scope, conversationId))! };
  },

  async release(scope, { conversationId, by, at }: ThreadHoldChange) {
    if (!(await lock(scope, conversationId))) return null;
    const before = (await stateOf(scope, conversationId))!;
    if (!before.held) return { changed: false, state: before };
    const escalations = await listOpenExceptions(scope);
    for (const row of escalations)
      if (row.kind === 'escalation' && row.conversationId === conversationId)
        await resolveException(scope, {
          key: row.key,
          resolution: 'cleared',
          by,
          at,
          note: 'Released thread',
        });
    const led = await ledJobs(scope, before.partyId);
    if (!led.length) await setConversationControl(scope, { conversationId, control: 'desk', by, at });
    for (const jobId of led)
      await setConversationControl(scope, { conversationId, control: 'handyman', by, at, jobId });
    return { changed: true, state: (await stateOf(scope, conversationId))! };
  },
};

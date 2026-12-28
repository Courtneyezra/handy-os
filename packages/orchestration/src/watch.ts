/**
 * THE WATCH SKILL: work nobody owns. The clock wakes it and it does two things, each as one of the one
 * Handy agent's tools (`SKILLS.watch`), each recorded as a decision with its reason for Ben to review.
 *
 *   close_quiet_chat   rule A11: a conversation that has quoted for 30 days with no
 *                      acceptance is closed as a stale quote, so a later enquiry starts a new one. It
 *                      leaves a job a person is on alone: an open card of any kind but the held ones
 *                      this skill clears, or a checkout open or paid.
 *   clear_moot_hold    closes an open held card the rules raised on a job's own record
 *                      (`WATCH_HELD_REASONS`) once the work it asks about is over: its conversation
 *                      was closed as a stale quote, or its job ended.
 *
 * Both start at approve (`LAUNCH_AUTONOMY`): the watch acts on its rule and the decision waits for
 * Ben's review, which is how the tool earns auto. The founder may set a tool to never, and then the
 * watch leaves its work to the pile. It sends nothing, prices nothing and moves no money.
 */
import {
  STALE_QUOTE_DAYS,
  WATCH_HELD_REASONS,
  agentActor,
  type AutonomyLevel,
  type ExceptionKind,
} from '@handy-os/contracts';
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  autonomyLevel,
  caseFileOfJob,
  closeFile,
  listOpenExceptions,
  loadCaseFile,
  recordAgentDecision,
  resolveException,
  saveCaseFile,
  staleClosed,
  type StoredCaseFile,
} from '@handy-os/desk';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

const { caseFiles, checkouts, events, jobs } = schema;

/** The one Handy agent, acting in its watch skill. */
export const WATCH_AGENT_ACTOR = agentActor('lead');

const DAY_MS = 24 * 60 * 60_000;
/** The conversation's stages while its job's price is with the customer (the file stays at `ready` through a sent quote). */
const OPEN_QUOTED_FILE_STAGES: readonly string[] = ['ready', 'quoted'];
const HELD_CLEARED_BY_THE_WATCH: readonly string[] = WATCH_HELD_REASONS;

/**
 * When the job's price last went to the customer: the job moved to `quoted`. The conversation's own
 * stage stays at `ready` through a sent quote, so the job is what dates the quote.
 */
async function quotedAt(scope: BusinessScope, jobId: string): Promise<Date | null> {
  const [moved] = await scope.tx
    .select({ at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.stage_changed'),
        eq(events.subjectId, jobId),
        sql`${events.payload}->>'to' = 'quoted'`,
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return moved?.at ?? null;
}

/** Whether a person is on this job: a card the watch would not clear, or money under way. */
async function personIsOn(scope: BusinessScope, jobId: string): Promise<boolean> {
  const cards = (await listOpenExceptions(scope)).filter((card) => card.jobId === jobId);
  if (cards.some((card) => card.kind !== 'held' || !HELD_CLEARED_BY_THE_WATCH.includes(card.reason)))
    return true;
  const [paying] = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        inArray(checkouts.status, ['open', 'paid']),
      ),
    )
    .limit(1);
  return !!paying;
}

/** The level the founder or the ladder holds a tool at; the watch acts at approve and auto. */
const mayAct = async (scope: BusinessScope, tool: 'close_quiet_chat' | 'clear_moot_hold') => {
  const level: AutonomyLevel = await autonomyLevel(scope, tool, null);
  return level === 'never' ? null : level;
};

/** Close one open quoted conversation that has gone 30 days unaccepted. Whether it was closed. */
async function closeQuietChat(scope: BusinessScope, caseFileId: string, now: Date): Promise<boolean> {
  const stored = await loadCaseFile(scope, caseFileId);
  if (!stored?.jobId || !OPEN_QUOTED_FILE_STAGES.includes(stored.file.stage) || stored.file.landlordAccount)
    return false;
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, stored.jobId)));
  if (job?.stage !== 'quoted') return false;
  const since = await quotedAt(scope, stored.jobId);
  if (!since || now.getTime() - since.getTime() < STALE_QUOTE_DAYS * DAY_MS) return false;
  if (await personIsOn(scope, stored.jobId)) return false;
  const autonomy = await mayAct(scope, 'close_quiet_chat');
  if (!autonomy) return false;
  const closed = closeFile(
    stored.file,
    'done',
    { why: `quoted ${STALE_QUOTE_DAYS} days with no acceptance`, staleQuote: true },
    { now: () => now },
  );
  if (!closed.ok) return false;
  await recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'watch',
    action: 'watch.close_quiet_chat',
    tool: 'close_quiet_chat',
    arguments: { days: Math.floor((now.getTime() - since.getTime()) / DAY_MS) },
    rationale: `quoted ${STALE_QUOTE_DAYS} days ago and never accepted, so the conversation closes (rule A11)`,
    autonomy,
    caseFileId: stored.file.id,
    jobId: stored.jobId,
    at: now,
    idempotencyKey: `watch:close_quiet_chat:${stored.file.id}:${since.toISOString()}`,
  });
  await saveCaseFile(scope, stored, { by: WATCH_AGENT_ACTOR, now });
  return true;
}

/** Whether the work a held card asks about is over. */
async function isMoot(
  scope: BusinessScope,
  jobId: string,
): Promise<{ file: StoredCaseFile; why: string } | null> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const file = await caseFileOfJob(scope, jobId);
  if (!job || !file) return null;
  if ((ENDED_JOB_STAGES as readonly string[]).includes(job.stage)) return { file, why: 'its job has ended' };
  if (staleClosed(file.file)) return { file, why: 'its conversation closed as a quote nobody took up' };
  return null;
}

/** Clear one held card whose work is over. Whether it was cleared. */
async function clearMootHold(
  scope: BusinessScope,
  card: { key: string; id: string; jobId: string; reason: string },
  now: Date,
): Promise<boolean> {
  const moot = await isMoot(scope, card.jobId);
  if (!moot) return false;
  const autonomy = await mayAct(scope, 'clear_moot_hold');
  if (!autonomy) return false;
  await recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'watch',
    action: 'watch.clear_moot_hold',
    tool: 'clear_moot_hold',
    arguments: { reason: card.reason },
    rationale: `the ${card.reason} card asks nothing now: ${moot.why}`,
    autonomy,
    caseFileId: moot.file.file.id,
    jobId: card.jobId,
    at: now,
    idempotencyKey: `watch:clear_moot_hold:${card.id}`,
  });
  return !!(await resolveException(scope, {
    key: card.key,
    id: card.id,
    resolution: 'cleared',
    by: WATCH_AGENT_ACTOR,
    at: now,
  }));
}

/** One pass of the watch. Each piece of work runs in its own transaction, so one failure strands no other. */
export async function watchStuckWork(
  db: Database,
  context: BusinessContext,
  { now = new Date(), onError }: { now?: Date; onError?: (error: unknown) => void } = {},
): Promise<{ closed: number; cleared: number }> {
  const attempt = async (work: (scope: BusinessScope) => Promise<boolean>) => {
    try {
      return await withBusiness(db, context, work);
    } catch (error) {
      onError?.(error);
      return false;
    }
  };
  const quoted = await withBusiness(db, context, (scope) =>
    scope.tx
      .select({ id: caseFiles.id })
      .from(caseFiles)
      .where(
        and(
          eq(caseFiles.businessId, scope.businessId),
          eq(caseFiles.isOpen, true),
          inArray(caseFiles.stage, [...OPEN_QUOTED_FILE_STAGES]),
        ),
      )
      .orderBy(caseFiles.openedAt, caseFiles.id),
  );
  let closed = 0;
  for (const { id } of quoted) if (await attempt((scope) => closeQuietChat(scope, id, now))) closed += 1;

  const cards = await withBusiness(db, context, async (scope) =>
    (await listOpenExceptions(scope)).flatMap((card) =>
      card.kind === ('held' satisfies ExceptionKind) &&
      card.jobId &&
      HELD_CLEARED_BY_THE_WATCH.includes(card.reason)
        ? [{ key: card.key, id: card.id, jobId: card.jobId, reason: card.reason }]
        : [],
    ),
  );
  let cleared = 0;
  for (const card of cards) if (await attempt((scope) => clearMootHold(scope, card, now))) cleared += 1;
  return { closed, cleared };
}

/** How often the worker runs the watch. */
export const WATCH_INTERVAL_MS = 5 * 60_000;

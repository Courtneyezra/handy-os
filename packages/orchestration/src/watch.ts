/**
 * THE WATCH SKILL: work nobody owns. The clock wakes it and it does two things, each as one of the one
 * Handy agent's tools (`SKILLS.watch`), each recorded as a decision with its reason for Ben to review.
 *
 *   close_quiet_chat   rule A11: a conversation whose latest quote reached the customer 30 days ago with
 *                      no acceptance is closed as a stale quote, so a later enquiry starts a new one.
 *                      It leaves a job a person is on alone (T2): a thread a person holds, an open card
 *                      of any kind but the held ones this skill clears, or a checkout open or paid.
 *   clear_moot_hold    closes an open held card the rules raised on a job's own record
 *                      (`WATCH_HELD_REASONS`) once its job has ended.
 *
 * Both start at approve (`LAUNCH_AUTONOMY`) and are logged under their own name and the case's quote
 * category, so the ladder's reviews, promotion and demotion govern them. At never the watch leaves its
 * work to the pile. It sends nothing, prices nothing and moves no money.
 */
import { STALE_QUOTE_DAYS, WATCH_HELD_REASONS, agentActor, type AutonomyLevel } from '@handy-os/contracts';
import { ENDED_JOB_STAGES, customerContactHeld } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  autonomyLevel,
  caseFileOfJob,
  caseSegment,
  closeFile,
  loadCaseFile,
  lockAutonomy,
  recordAgentDecision,
  resolveException,
  saveCaseFile,
} from '@handy-os/desk';
import { quoteFirstSentAt } from '@handy-os/quoting';
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, or, notInArray } from 'drizzle-orm';

const { caseFiles, checkouts, exceptions, jobs, quoteVersions, quotes } = schema;

/** The one Handy agent, acting in its watch skill. */
export const WATCH_AGENT_ACTOR = agentActor('lead');

const DAY_MS = 24 * 60 * 60_000;
/** The conversation's stages while its job's price is with the customer (the file stays at `ready` through a sent quote). */
const OPEN_QUOTED_FILE_STAGES: readonly string[] = ['ready', 'quoted'];
const WATCH_REASONS: readonly string[] = WATCH_HELD_REASONS;
/** The most work one pass takes up; what is left waits for the next. */
const PASS_LIMIT = 500;

/**
 * When the customer last received a quote: the link of the newest version that reached them. A
 * revised quote restarts the 30 days, and the job's stage does not say so (it stays at `quoted`).
 */
async function quotedSince(scope: BusinessScope, jobId: string): Promise<Date | null> {
  const versions = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        isNotNull(quoteVersions.approvedAt),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo));
  for (const version of versions) {
    const at = await quoteFirstSentAt(scope, version.id);
    if (at) return at;
  }
  return null;
}

/** Whether a person is on this job: a card the watch would not clear, or money under way. */
async function personIsOn(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [card] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        isNull(exceptions.resolvedAt),
        or(ne(exceptions.kind, 'held'), notInArray(exceptions.reason, [...WATCH_REASONS])),
      ),
    )
    .limit(1);
  if (card) return true;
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

/**
 * The level a tool stands at for this case, read under the ladder's own lock so a founder's
 * demotion and this decision cannot cross. Null when it stands at never. The ladder keys a tool by its name
 * and the category of the case's quote, which is also what its decision is logged under.
 */
async function levelFor(
  scope: BusinessScope,
  tool: 'close_quiet_chat' | 'clear_moot_hold',
  caseFileId: string,
): Promise<AutonomyLevel | null> {
  const segment = await caseSegment(scope, caseFileId);
  await lockAutonomy(scope, tool, segment);
  const level = await autonomyLevel(scope, tool, segment);
  return level === 'never' ? null : level;
}

/** Close one open quoted conversation that has gone 30 days unaccepted. Whether it was closed. */
async function closeQuietChat(scope: BusinessScope, caseFileId: string, now: Date): Promise<boolean> {
  const first = await loadCaseFile(scope, caseFileId);
  if (!first?.jobId || !OPEN_QUOTED_FILE_STAGES.includes(first.file.stage) || first.file.landlordAccount)
    return false;
  const jobId = first.jobId;
  // A person holds the thread (T2) or a send is under way: the lock is the gate's own, so what is read
  // after it cannot change before this transaction ends.
  if (await customerContactHeld(scope, jobId)) return false;
  const stored = await loadCaseFile(scope, caseFileId);
  if (!stored || !OPEN_QUOTED_FILE_STAGES.includes(stored.file.stage)) return false;
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (job?.stage !== 'quoted') return false;
  const since = await quotedSince(scope, jobId);
  if (!since || now.getTime() - since.getTime() < STALE_QUOTE_DAYS * DAY_MS) return false;
  if (await personIsOn(scope, jobId)) return false;
  const autonomy = await levelFor(scope, 'close_quiet_chat', stored.file.id);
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
    action: 'close_quiet_chat',
    tool: 'close_quiet_chat',
    arguments: { days: Math.floor((now.getTime() - since.getTime()) / DAY_MS) },
    rationale: `quoted ${STALE_QUOTE_DAYS} days ago and never accepted, so the conversation closes (rule A11)`,
    autonomy,
    caseFileId: stored.file.id,
    jobId,
    at: now,
    idempotencyKey: `watch:close_quiet_chat:${stored.file.id}:${since.toISOString()}`,
  });
  await saveCaseFile(scope, stored, { by: WATCH_AGENT_ACTOR, now });
  return true;
}

/**
 * Clear one held card whose job has ended. A stale-closed chat is not an ended job: its quote link can
 * still be booked, so a card that blocks that booking stays for Ben. Whether it was cleared.
 */
async function clearMootHold(
  scope: BusinessScope,
  card: { key: string; id: string; jobId: string; reason: string },
  now: Date,
): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, card.jobId)));
  if (!job || !(ENDED_JOB_STAGES as readonly string[]).includes(job.stage)) return false;
  const file = await caseFileOfJob(scope, card.jobId);
  if (!file) return false;
  const autonomy = await levelFor(scope, 'clear_moot_hold', file.file.id);
  if (!autonomy) return false;
  const resolved = await resolveException(scope, {
    key: card.key,
    id: card.id,
    resolution: 'cleared',
    by: WATCH_AGENT_ACTOR,
    at: now,
  });
  if (!resolved) return false;
  await recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'watch',
    action: 'clear_moot_hold',
    tool: 'clear_moot_hold',
    arguments: { reason: card.reason },
    rationale: `the ${card.reason} card asks nothing now: its job has ended`,
    autonomy,
    caseFileId: file.file.id,
    jobId: card.jobId,
    at: now,
    idempotencyKey: `watch:clear_moot_hold:${card.id}`,
  });
  return true;
}

/**
 * One pass of the watch. Each piece of work runs in its own transaction, so one failure strands no
 * other, and a stop (`draining`) ends the pass between pieces.
 */
export async function watchStuckWork(
  db: Database,
  context: BusinessContext,
  {
    now = new Date(),
    onError,
    draining = () => false,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean } = {},
): Promise<{ closed: number; cleared: number }> {
  const attempt = async (work: (scope: BusinessScope) => Promise<boolean>) => {
    try {
      return await withBusiness(db, context, work);
    } catch (error) {
      onError?.(error);
      return false;
    }
  };
  // A chat quoted less than 30 days ago was opened less than 30 days ago, so only older ones can be due.
  const quoted = await withBusiness(db, context, (scope) =>
    scope.tx
      .select({ id: caseFiles.id })
      .from(caseFiles)
      .innerJoin(jobs, and(eq(jobs.businessId, caseFiles.businessId), eq(jobs.id, caseFiles.jobId)))
      .where(
        and(
          eq(caseFiles.businessId, scope.businessId),
          eq(caseFiles.isOpen, true),
          inArray(caseFiles.stage, [...OPEN_QUOTED_FILE_STAGES]),
          eq(jobs.stage, 'quoted'),
          lte(caseFiles.openedAt, new Date(now.getTime() - STALE_QUOTE_DAYS * DAY_MS)),
        ),
      )
      .orderBy(caseFiles.openedAt, caseFiles.id)
      .limit(PASS_LIMIT),
  );
  let closed = 0;
  for (const { id } of quoted) {
    if (draining()) break;
    if (await attempt((scope) => closeQuietChat(scope, id, now))) closed += 1;
  }

  const cards = await withBusiness(db, context, (scope) =>
    scope.tx
      .select({
        key: exceptions.publicKey,
        id: exceptions.id,
        jobId: exceptions.jobId,
        reason: exceptions.reason,
      })
      .from(exceptions)
      .innerJoin(jobs, and(eq(jobs.businessId, exceptions.businessId), eq(jobs.id, exceptions.jobId)))
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.kind, 'held'),
          isNull(exceptions.resolvedAt),
          inArray(exceptions.reason, [...WATCH_REASONS]),
          inArray(jobs.stage, [...ENDED_JOB_STAGES]),
        ),
      )
      .orderBy(exceptions.raisedAt, exceptions.id)
      .limit(PASS_LIMIT),
  );
  let cleared = 0;
  for (const card of cards) {
    if (draining() || !card.jobId) break;
    if (await attempt((scope) => clearMootHold(scope, { ...card, jobId: card.jobId! }, now))) cleared += 1;
  }
  return { closed, cleared };
}

/** How often the worker runs the watch. */
export const WATCH_INTERVAL_MS = 5 * 60_000;

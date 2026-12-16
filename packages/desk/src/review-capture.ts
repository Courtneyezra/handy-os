/**
 * Ben's after-the-fact review (PRD.md confirmed tension 1; EVALS.md section 1 principle 5 and
 * section 8): he reads, without approving, the first 50 threads the agents worked and tags what
 * went wrong. A verdict is an `agent.decision_reviewed` on the decision, written through the
 * decision log; when it is a regression on an action at auto, the action is demoted in the same
 * transaction (`demoteOnRegression`).
 *
 * The threads are the cases with at least one agent decision, oldest first by their first decision;
 * the first `REVIEW_SAMPLE` of them are the sample, whether reviewed or not, so the sample does not
 * move as Ben works through it.
 */
import { launchAutonomy, type Actor, type DecisionVerdict, type ReviewTag } from '@handy-os/contracts';
import { SKU_AUTO_SEND_ACTION } from '@handy-os/domain';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
import { readDecisionLog, reviewAgentDecision, type DecisionLogEntry } from './decision-log';
import { demoteOnRegression, lockAutonomy, readLadderDecisions } from './ladder';

const { caseFiles, events } = schema;

/** How many threads Ben reviews after the fact. */
export const REVIEW_SAMPLE = 50;

export interface ReviewThread {
  caseFileId: string;
  jobId: string | null;
  firstDecidedAt: string;
  decisions: number;
  reviewed: number;
  /** Decisions whose latest review was rejected or marked high severity. */
  failures: number;
  segment: string | null;
}

/** How many unreviewed threads of one action Ben may pull up at a time, the ladder's window. */
export const REVIEW_MORE = 100;

/**
 * Threads with an unreviewed decision of `action` in a named category, oldest first, up to
 * `REVIEW_MORE`. It lets Ben build the 100 reviewed cases a rare action needs to be lifted on the
 * pooled ladder, beyond the first-50 sample, which stays as it is.
 */
export async function readReviewByAction(scope: BusinessScope, action: string): Promise<ReviewThread[]> {
  // Only a named category's cases count toward the pooled window; catalogue auto-send has its
  // own review sample and a never action has no promotion to build evidence for.
  if (action === SKU_AUTO_SEND_ACTION || launchAutonomy(action) === 'never') return [];
  const decisions = await readLadderDecisions(scope);
  const open = new Set(
    decisions
      .filter((d) => d.action === action && d.segment !== null && d.verdict === 'unreviewed')
      .map((d) => d.caseId),
  );
  const threads = threadsOf(decisions)
    .filter((t) => open.has(t.caseFileId))
    .slice(0, REVIEW_MORE);
  return withJobs(scope, threads);
}

/** The first 50 threads the agents worked, oldest first, each with how much of it Ben has reviewed. */
export async function readReviewSample(scope: BusinessScope): Promise<ReviewThread[]> {
  const decisions = await readLadderDecisions(scope);
  const ordered = threadsOf(decisions);
  const ongoing = new Set(decisions.filter((d) => d.reviewSample).map((d) => d.caseId));
  return withJobs(
    scope,
    ordered.filter((t, index) => index < REVIEW_SAMPLE || ongoing.has(t.caseFileId)),
  );
}

function threadsOf(decisions: Awaited<ReturnType<typeof readLadderDecisions>>): ReviewThread[] {
  const byCase = new Map<string, ReviewThread>();
  for (const d of decisions) {
    const thread = byCase.get(d.caseId) ?? {
      caseFileId: d.caseId,
      jobId: null,
      firstDecidedAt: d.decidedAt,
      decisions: 0,
      reviewed: 0,
      failures: 0,
      segment: d.segment,
    };
    thread.decisions += 1;
    if (d.verdict !== 'unreviewed') thread.reviewed += 1;
    if (d.verdict === 'rejected' || d.highSeverity) thread.failures += 1;
    byCase.set(d.caseId, thread);
  }
  return [...byCase.values()].sort(
    (a, b) => a.firstDecidedAt.localeCompare(b.firstDecidedAt) || a.caseFileId.localeCompare(b.caseFileId),
  );
}

async function withJobs(scope: BusinessScope, sample: ReviewThread[]): Promise<ReviewThread[]> {
  if (!sample.length) return sample;
  const files = await scope.tx
    .select({ id: caseFiles.id, jobId: caseFiles.jobId })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        inArray(
          caseFiles.id,
          sample.map((t) => t.caseFileId),
        ),
      ),
    );
  const jobs = new Map(files.map((f) => [f.id, f.jobId]));
  return sample.map((t) => ({ ...t, jobId: jobs.get(t.caseFileId) ?? null }));
}

/** One thread's decisions for review, oldest first; null when the case is not in this business. */
export async function readReviewThread(
  scope: BusinessScope,
  caseFileId: string,
): Promise<{
  caseFileId: string;
  conversationId: string;
  jobId: string | null;
  decisions: DecisionLogEntry[];
} | null> {
  const [file] = await scope.tx
    .select({ id: caseFiles.id, jobId: caseFiles.jobId, conversationId: caseFiles.conversationId })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, caseFileId)));
  if (!file) return null;
  const decisions = (await readDecisionLog(scope, caseFileId)).filter((d) => d.agent !== 'router');
  return { caseFileId, conversationId: file.conversationId, jobId: file.jobId, decisions };
}

export class ReviewRefusedError extends Error {
  constructor(readonly code: 'not_found' | 'not_reviewable') {
    super(code);
    this.name = 'ReviewRefusedError';
  }
}

export interface ReviewInput {
  operationId?: string;
  /** The `agent.decided` event being judged. */
  decisionEventId: string;
  verdict: Exclude<DecisionVerdict, 'unreviewed'>;
  highSeverity?: boolean;
  tags?: readonly ReviewTag[];
  by: Actor;
  at?: Date;
}

/**
 * Write Ben's verdict on one decision, and demote its action on a regression. Returns the review
 * event's id and whether the action moved down.
 */
export async function recordReview(
  scope: BusinessScope,
  input: ReviewInput,
): Promise<{ reviewEventId: string; demoted: boolean }> {
  const [decided] = await scope.tx
    .select({ subjectId: events.subjectId, type: events.type, subjectTable: events.subjectTable })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.id, input.decisionEventId)));
  if (!decided) throw new ReviewRefusedError('not_found');
  if (decided.type !== 'agent.decided' || decided.subjectTable !== 'case_files')
    throw new ReviewRefusedError('not_reviewable');
  const entry = (await readLadderDecisions(scope)).find((d) => d.eventId === input.decisionEventId);
  if (entry) await lockAutonomy(scope, entry.action, entry.segment);
  const review = await reviewAgentDecision(scope, {
    caseFileId: decided.subjectId,
    ...(input.operationId ? { operationId: input.operationId } : {}),
    decisionEventId: input.decisionEventId,
    verdict: input.verdict,
    by: input.by,
    ...(input.at ? { at: input.at } : {}),
    ...(input.highSeverity ? { highSeverity: true } : {}),
    ...(input.tags?.length ? { tags: input.tags } : {}),
  });
  if (review.replayed) return { reviewEventId: review.id, demoted: false };
  const demoted = entry
    ? await demoteOnRegression(
        scope,
        { ...entry, verdict: input.verdict, highSeverity: input.highSeverity ?? false },
        input.by,
        input.at,
      )
    : false;
  return { reviewEventId: review.id, demoted };
}

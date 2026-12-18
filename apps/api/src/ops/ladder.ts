/**
 * The ops console (WP9): the autonomy ladder and Ben's after-the-fact review (PRD.md requirement 27,
 * confirmed tension 1; EVALS.md section 8). The ladder is a query over the decision log
 * (`readLadder`, @handy-os/desk); the founder promotes or demotes, and a promotion is refused unless
 * it holds over the log. Ben's verdicts are written to the decision log, and a regression demotes
 * the action on its own. Proved by packages/desk/src/ladder.test.ts and
 * apps/api/src/ops/ladder.test.ts.
 */
import { isUuid, partyActor, REVIEW_TAGS, type ReviewTag, type SkuAutoSendPolicy } from '@handy-os/contracts';
import {
  readSkuAutoSendPolicy,
  setSkuAutoSendPolicy,
  AutonomyChangeRefusedError,
  demoteAction,
  promoteAction,
  readLadder,
  readReviewByAction,
  readReviewSample,
  readReviewThread,
  recordReview,
  REVIEW_MORE,
  REVIEW_SAMPLE,
  ReviewRefusedError,
} from '@handy-os/desk';
import { OpsRefusal, opsRead, opsWrite, type OpsContext } from './serve';

const isTag = (tag: string): tag is ReviewTag => (REVIEW_TAGS as readonly string[]).includes(tag);

export function mountLadder(ctx: OpsContext): void {
  opsRead(ctx, 'opsLadder', async ({ scope }) => ({
    rungs: await readLadder(scope),
    skuAutoSend: await readSkuAutoSendPolicy(scope),
  }));
  opsWrite(ctx, 'opsSkuAutoSendPolicyChange', async ({ scope, principal, now, body }) => {
    const policy = body as SkuAutoSendPolicy;
    await setSkuAutoSendPolicy(scope, policy, partyActor(principal.partyId), now);
    return readSkuAutoSendPolicy(scope);
  });

  opsWrite(ctx, 'opsLadderChange', async ({ scope, principal, now, body }) => {
    const { action, segment, direction } = body as {
      action: string;
      segment: string | null;
      direction: 'promote' | 'demote';
    };
    const change = { action, segment, by: partyActor(principal.partyId), at: now };
    try {
      const moved =
        direction === 'promote' ? await promoteAction(scope, change) : await demoteAction(scope, change);
      return { action, segment, ...moved };
    } catch (error) {
      if (error instanceof AutonomyChangeRefusedError) throw new OpsRefusal(409, error.code);
      throw error;
    }
  });

  opsRead(ctx, 'opsReview', async ({ scope }) => ({
    sample: REVIEW_SAMPLE,
    threads: await readReviewSample(scope),
  }));

  opsRead(ctx, 'opsReviewAction', async ({ scope, params }) => ({
    sample: REVIEW_MORE,
    threads: await readReviewByAction(scope, params.action!),
  }));

  opsRead(ctx, 'opsReviewCase', async ({ scope, params }) => {
    if (!isUuid(params.caseFileId)) return null;
    const thread = await readReviewThread(scope, params.caseFileId!);
    if (!thread) return null;
    return {
      caseFileId: thread.caseFileId,
      conversationId: thread.conversationId,
      jobId: thread.jobId,
      decisions: thread.decisions.map((d) => ({
        eventId: d.eventId,
        agent: d.agent,
        action: d.action,
        tool: d.tool,
        rationale: d.rationale,
        autonomyLevel: d.autonomyLevel,
        decidedAt: d.decidedAt,
        verdict: d.verdict,
        reviewedAt: d.reviewedAt,
        highSeverity: d.highSeverity,
        tags: d.tags.filter(isTag),
      })),
    };
  });

  opsWrite(ctx, 'opsReviewDecision', async ({ scope, principal, now, params, body }) => {
    if (!isUuid(params.eventId)) throw new OpsRefusal(404, 'not_found');
    const review = body as {
      operationId: string;
      verdict: 'approved' | 'edited' | 'rejected';
      highSeverity: boolean;
      tags: ReviewTag[];
    };
    try {
      return await recordReview(scope, {
        decisionEventId: params.eventId!,
        operationId: review.operationId,
        verdict: review.verdict,
        highSeverity: review.highSeverity,
        tags: review.tags,
        by: partyActor(principal.partyId),
        at: now,
      });
    } catch (error) {
      if (error instanceof ReviewRefusedError)
        throw new OpsRefusal(error.code === 'not_found' ? 404 : 409, error.code);
      throw error;
    }
  });
}

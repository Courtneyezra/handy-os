/**
 * The founder's "Waiting for your yes" panel: the growth drafts waiting now, with the title of each
 * job behind a figure, and the three answers the founder gives: approve, change then approve, reject
 * with a reason. `growth.approve` is the founder's alone. The record, its content checks and the
 * verdict on the decision record are in @handy-os/orchestration (`growth-drafts.ts`), and the verdicts are read
 * back per draft with `readGrowthDecisions` (@handy-os/desk), outside the autonomy ladder; an approved draft
 * publishes nothing yet.
 */
import {
  MAX_WAITING_GROWTH_DRAFTS,
  partyActor,
  type GrowthDraftInput,
  type GrowthAnswered,
  type GrowthDraftsView,
  type GrowthRefusal,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import {
  approveGrowthDraft,
  changeGrowthDraft,
  GrowthDraftRefusedError,
  readWaitingGrowthDrafts,
  rejectGrowthDraft,
} from '@handy-os/orchestration';
import { loadJobs } from '../views/jobs';
import { opsRead, opsWrite, OpsRefusal, type OpsContext } from './serve';

const STATUS: Record<GrowthRefusal, 404 | 409 | 422> = {
  not_found: 404,
  not_waiting: 409,
  content: 422,
  too_many_waiting: 409,
};

async function viewOf(scope: BusinessScope, now: Date): Promise<GrowthDraftsView> {
  const waiting = await readWaitingGrowthDrafts(scope, now);
  const ids = [...new Set(waiting.flatMap((d) => d.reason.figures.flatMap((f) => f.jobIds)))];
  const records = ids.length ? await loadJobs(scope, ids) : new Map();
  return {
    waiting,
    jobs: ids.flatMap((jobId) => {
      const title = records.get(jobId)?.card.title;
      return title ? [{ jobId, title }] : [];
    }),
    max: MAX_WAITING_GROWTH_DRAFTS,
  };
}

/** A verdict answers with the draft's new state; the panel reads the waiting list again itself. */
async function answer(
  id: string,
  state: GrowthAnswered['state'],
  run: () => Promise<void>,
): Promise<GrowthAnswered> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof GrowthDraftRefusedError)) throw error;
    const detail = error.problems.map((p) => p.message).join('; ');
    throw new OpsRefusal(STATUS[error.refusal], detail ? `${error.refusal}: ${detail}` : error.refusal);
  }
  return { id, state };
}

export function mountGrowth(ctx: OpsContext): void {
  opsRead(ctx, 'growthDrafts', ({ scope, now }) => viewOf(scope, now));

  opsWrite(ctx, 'growthDraftApprove', ({ scope, principal, now, params }) =>
    answer(params.id ?? '', 'approved', () =>
      approveGrowthDraft(scope, params.id ?? '', partyActor(principal.partyId), now),
    ),
  );

  opsWrite(ctx, 'growthDraftChange', ({ scope, principal, now, params, body }) =>
    answer(params.id ?? '', 'changed', () =>
      changeGrowthDraft(
        scope,
        params.id ?? '',
        (body as { draft: GrowthDraftInput }).draft,
        partyActor(principal.partyId),
        now,
      ),
    ),
  );

  opsWrite(ctx, 'growthDraftReject', ({ scope, principal, now, params, body }) =>
    answer(params.id ?? '', 'rejected', () =>
      rejectGrowthDraft(
        scope,
        params.id ?? '',
        (body as { reason: string }).reason,
        partyActor(principal.partyId),
        now,
      ),
    ),
  );
}

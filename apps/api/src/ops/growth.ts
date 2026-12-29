/**
 * The founder's "Waiting for your yes" panel: the growth drafts waiting now, with the title of each
 * job behind a figure, and the three answers the founder gives: approve, change then approve, reject
 * with a reason. `growth.approve` is the founder's alone. The record and the
 * verdict on the decision record are in @handy-os/orchestration (`growth-drafts.ts`), and the verdicts are read
 * back per draft with `readGrowthDecisions` (@handy-os/desk), outside the autonomy ladder. An approved offer
 * draft is added to the Offers record; an approved page publishes nothing yet.
 */
import {
  MAX_WAITING_GROWTH_DRAFTS,
  partyActor,
  type GrowthDraftInput,
  type GrowthAnswered,
  type GrowthDraftsView,
  type GrowthRefusal,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
import {
  approveGrowthDraft,
  BIND_BATCH,
  changeGrowthDraft,
  GrowthDraftRefusedError,
  growthDraftingOn,
  setGrowthDrafting,
  type GrowthApproval,
  readWaitingGrowthDrafts,
  rejectGrowthDraft,
} from '@handy-os/orchestration';
import { saveOffer } from './offers';
import { opsRead, opsWrite, OpsRefusal, type OpsContext } from './serve';

const { jobs, objectives } = schema;

const STATUS: Record<GrowthRefusal, 404 | 409 | 422> = {
  not_found: 404,
  not_waiting: 409,
  content: 422,
  too_many_waiting: 409,
  gift_changed: 409,
};

/** The title of each job a figure lists, read a batch at a time and with nothing else about the job. */
async function jobTitles(scope: BusinessScope, ids: readonly string[]) {
  const titles: GrowthDraftsView['jobs'] = [];
  for (let i = 0; i < ids.length; i += BIND_BATCH) {
    const rows = await scope.tx
      .select({ jobId: jobs.id, title: objectives.title })
      .from(jobs)
      .innerJoin(
        objectives,
        and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, ids.slice(i, i + BIND_BATCH))));
    titles.push(...rows);
  }
  return titles;
}

async function viewOf(scope: BusinessScope, now: Date): Promise<GrowthDraftsView> {
  const waiting = await readWaitingGrowthDrafts(scope, now);
  const ids = [...new Set(waiting.flatMap((d) => d.reason.figures.flatMap((f) => f.jobIds)))];
  return { waiting, jobs: await jobTitles(scope, ids), max: MAX_WAITING_GROWTH_DRAFTS };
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
    // Only a failed content check carries its words; every other refusal is its bare code, which the panel reads.
    throw new OpsRefusal(
      STATUS[error.refusal],
      error.refusal === 'content' && detail ? `content: ${detail}` : error.refusal,
    );
  }
  return { id, state };
}

/**
 * An approved offer draft is added through the Offers page's own save: words, dates and snow from the
 * draft, the gift code copied. Its refusals (overlap, a past start, too many offers) are the
 * page's, and they undo the verdict. It adds a new offer, so it can never change one that has started.
 */
const publishWith =
  (scope: BusinessScope, by: ReturnType<typeof partyActor>, now: Date): GrowthApproval['publishOffer'] =>
  async (offer) => {
    await saveOffer(
      scope,
      by,
      now,
      {
        key: null,
        name: offer.name,
        pageWords: offer.pageWords,
        whatsappWords: offer.whatsappWords,
        startDay: offer.startDay,
        endDay: offer.endDay,
        snow: offer.snow,
        gift: offer.gift,
      },
      { founder: true, minimumIn: offer.minimumIn },
    );
  };

export function mountGrowth(ctx: OpsContext): void {
  opsRead(ctx, 'growthDrafts', ({ scope, now }) => viewOf(scope, now));

  // The switch on the weekly run: off until the founder says so, written through the one settings writer.
  opsRead(ctx, 'growthDrafting', async ({ scope }) => ({ on: await growthDraftingOn(scope) }));
  opsWrite(ctx, 'growthDraftingSet', async ({ scope, principal, now, body }) => {
    const { on } = body as { on: boolean };
    await setGrowthDrafting(scope, on, partyActor(principal.partyId), now);
    return { on };
  });

  opsWrite(ctx, 'growthDraftApprove', ({ scope, principal, now, params, body }) =>
    answer(params.id ?? '', 'approved', () =>
      approveGrowthDraft(scope, params.id ?? '', partyActor(principal.partyId), now, {
        publishOffer: publishWith(scope, partyActor(principal.partyId), now),
        giftRevision: (body as { giftRevision?: string }).giftRevision,
      }),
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
        {
          publishOffer: publishWith(scope, partyActor(principal.partyId), now),
          giftRevision: (body as { giftRevision?: string }).giftRevision,
        },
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

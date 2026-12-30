/**
 * The handyman Feed's routes (`FEED_ROUTES` in @handy-os/contracts): the Feed a page at a time, a
 * handyman's claim and drop, and Ben's posting and taking down. The rules are @handy-os/orchestration
 * `feed.ts`; each route is served as the ops console's are (`./ops/serve`): `can` for the route's
 * capability, the asker's business and no other, and the answer held to its schema.
 *
 * Proved by the journey `handyman-feed`, played by feed-journey.test.ts.
 */
import {
  partyActor,
  POSTCODE_DISTRICT_POINTS,
  type DiarySlot,
  type GasCardDecision,
  type GasCardPhotoUploadRequest,
  type GasCardSendRequest,
  type MerchantBranchSave,
} from '@handy-os/contracts';
import { searchMaterialsCatalogue } from '@handy-os/quoting';
import {
  claimJob,
  dropClaim,
  feedMine,
  jobOfPost,
  jobsToHandBack,
  offerGap,
  PicksRefusal,
  vetHandyman,
  feedPostView,
  FeedError,
  postForHandy,
  readFeed,
  takeDownFeedPost,
  type FeedFiles,
  type FeedReader,
  type FeedRefusal,
  decideGasCard,
  deskGasCard,
  GasCardError,
  handymanGasCard,
  listMerchantBranches,
  MerchantBranchError,
  saveMerchantBranch,
  prepareGasCardPhoto,
  sendGasCard,
} from '@handy-os/orchestration';
import { can, type Principal } from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/money';
import { absoluteObjectUrl } from './object-url';
import { OpsRefusal, opsRead, opsWrite, type OpsContext } from './ops/serve';

const STATUS: Record<FeedRefusal, 404 | 409 | 422> = {
  not_found: 404,
  locked: 409,
  guess_first: 409,
  own_job: 409,
  invalid: 422,
  not_uploaded: 422,
};

async function refused<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FeedError) throw new OpsRefusal(STATUS[error.refusal], error.refusal);
    // Customer picks: a refusal is a word he is told. A day he cannot take is 422; the job's state, 409.
    if (error instanceof PicksRefusal)
      throw new OpsRefusal(error.refusal === 'day_unavailable' ? 422 : 409, error.refusal);
    throw error;
  }
}

/** A handyman plays; the desk reads every post revealed. */
const readerOf = (principal: Principal): FeedReader => ({
  partyId: principal.partyId,
  plays: can(principal, 'feed.take_part'),
});

export function mountFeed(ctx: OpsContext, photos: ObjectStore): void {
  const files = (requestUrl: string): FeedFiles => ({
    store: photos,
    link: (signed) => absoluteObjectUrl(requestUrl, signed),
  });

  opsRead(ctx, 'feed', ({ principal, scope, query, requestUrl }) =>
    refused(() =>
      readFeed(
        scope,
        readerOf(principal),
        {
          before: query.before,
          limit: query.limit ? Number.parseInt(query.limit, 10) || undefined : undefined,
        },
        files(requestUrl),
      ),
    ),
  );

  // Customer picks (./api-picks in @handy-os/contracts): he claims, or drops.
  const jobOf = async (scope: Parameters<typeof jobOfPost>[0], postId: string) => {
    const jobId = await jobOfPost(scope, postId);
    if (!jobId) throw new OpsRefusal(404, 'not_found');
    return jobId;
  };

  // The price list searched for a material to add to extra work: trade cost only, never a customer price.
  opsRead(ctx, 'feedMaterialSearch', ({ scope, query, now }) =>
    refused(async () => {
      const terms = (query.q ?? '').toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
      const items = await searchMaterialsCatalogue(scope, terms.slice(0, 8), now);
      return {
        items: items
          .slice(0, 12)
          .map(({ ref, name, unit, unitCostPence }) => ({ ref, name, unit, unitCostPence })),
      };
    }),
  );

  opsWrite(ctx, 'feedClaim', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const { day } = body as { day?: string };
      await claimJob(
        scope,
        { jobId: await jobOf(scope, params.postId!), contractorPartyId: principal.partyId, day },
        now,
      );
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'feedOfferGap', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const { day, slot } = body as { day: string; slot: DiarySlot };
      await offerGap(
        scope,
        { jobId: await jobOf(scope, params.postId!), contractorPartyId: principal.partyId, day, slot },
        now,
      );
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'feedDrop', ({ principal, scope, params, now, requestUrl }) =>
    refused(async () => {
      await dropClaim(
        scope,
        { jobId: await jobOf(scope, params.postId!), contractorPartyId: principal.partyId },
        now,
      );
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'feedJobDrop', ({ principal, scope, params, now }) =>
    refused(async () => {
      const jobId = params.jobId!;
      // Only a job whose no-cost time is still running, and only for the handyman it is booked to.
      if (!(await jobsToHandBack(scope, principal.partyId, now)).includes(jobId))
        throw new OpsRefusal(404, 'not_found');
      await dropClaim(scope, { jobId, contractorPartyId: principal.partyId }, now);
      return { jobId, handedBack: true as const };
    }),
  );

  // Ben vets a handyman for customer picks: nobody unapproved or uninsured is put to a customer.
  opsWrite(ctx, 'deskHandymanVetting', async ({ principal, scope, params, body, now }) => {
    const { approved, insuredUntil } = body as { approved: boolean; insuredUntil: string | null };
    try {
      await vetHandyman(
        scope,
        { partyId: params.partyId!, approved, insuredUntil, by: partyActor(principal.partyId) },
        now,
      );
    } catch (error) {
      if (error instanceof RangeError) throw new OpsRefusal(404, 'not_found');
      throw error;
    }
    return { partyId: params.partyId!, approved, insuredUntil };
  });

  const gasRefused = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof GasCardError)) throw error;
      const missing = error.refusal === 'no_profile' || error.refusal === 'not_found';
      throw new OpsRefusal(missing ? 404 : 409, error.refusal);
    }
  };

  opsRead(ctx, 'handymanGasCard', ({ principal, scope, now }) =>
    handymanGasCard(scope, principal.partyId, now),
  );
  opsWrite(ctx, 'handymanGasCardPhoto', ({ principal, scope, body }) =>
    gasRefused(async () => {
      const asked = body as GasCardPhotoUploadRequest;
      const prepared = await prepareGasCardPhoto(
        scope,
        { ...asked, partyId: principal.partyId, by: partyActor(principal.partyId) },
        photos,
      );
      return { documentId: prepared.documentId, uploadUrl: prepared.url, headers: prepared.headers };
    }),
  );
  opsWrite(ctx, 'handymanGasCardSend', ({ principal, scope, body, now }) =>
    gasRefused(async () => {
      await sendGasCard(scope, { ...(body as GasCardSendRequest), partyId: principal.partyId }, photos, now);
      return handymanGasCard(scope, principal.partyId, now);
    }),
  );
  opsRead(ctx, 'deskGasCard', ({ scope, params, now }) =>
    gasRefused(() => deskGasCard(scope, params.partyId!, photos, now)),
  );
  opsWrite(ctx, 'deskGasCardDecide', ({ principal, scope, params, body, now }) =>
    gasRefused(async () => {
      await decideGasCard(
        scope,
        {
          partyId: params.partyId!,
          cardId: params.cardId!,
          decision: body as GasCardDecision,
          by: partyActor(principal.partyId),
        },
        now,
      );
      return deskGasCard(scope, params.partyId!, photos, now);
    }),
  );

  // Ben's merchant branches: where each merchant's parts are collected from.
  opsRead(ctx, 'deskMerchantBranches', async ({ scope }) => ({
    branches: await listMerchantBranches(scope),
  }));
  opsWrite(ctx, 'deskMerchantBranchSave', async ({ principal, scope, body, now }) => {
    const asked = body as MerchantBranchSave;
    const district = /^([A-Z]{1,2}\d[A-Z\d]?)(?:\s*\d[A-Z]{2})?$/.exec(
      asked.postcode.trim().toUpperCase(),
    )?.[1];
    const point =
      asked.point ??
      (district && Object.hasOwn(POSTCODE_DISTRICT_POINTS, district)
        ? POSTCODE_DISTRICT_POINTS[district]
        : null);
    if (!point) throw new OpsRefusal(422, 'unplaced');
    try {
      await saveMerchantBranch(scope, { ...asked, point }, partyActor(principal.partyId), now);
    } catch (error) {
      if (error instanceof MerchantBranchError)
        throw new OpsRefusal(error.refusal === 'not_found' ? 404 : 409, error.refusal);
      throw error;
    }
    return { branches: await listMerchantBranches(scope) };
  });

  opsRead(ctx, 'feedMine', ({ principal, scope, now }) =>
    refused(() => feedMine(scope, principal.partyId, now)),
  );

  opsWrite(ctx, 'deskFeedTakeDown', ({ principal, scope, params, now, requestUrl }) =>
    refused(async () => {
      await takeDownFeedPost(scope, { postId: params.postId!, by: partyActor(principal.partyId), now });
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'deskFeedPost', ({ principal, scope, body, now, requestUrl }) =>
    refused(async () => {
      const postId = await postForHandy(
        scope,
        {
          request: body as Parameters<typeof postForHandy>[1]['request'],
          by: partyActor(principal.partyId),
          now,
        },
        files(requestUrl),
      );
      return feedPostView(scope, postId, readerOf(principal), files(requestUrl));
    }),
  );
}

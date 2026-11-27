/**
 * The handyman Feed's routes (`FEED_ROUTES` in @handy-os/contracts): the Feed a page at a time, a
 * guess, a reaction, comments, and Ben's posting and taking down. The rules are @handy-os/orchestration
 * `feed.ts`; each route is served as the ops console's are (`./ops/serve`): `can` for the route's
 * capability, the asker's business and no other, and the answer held to its schema.
 *
 * Proved by the journey `handyman-feed`, played by feed-journey.test.ts.
 */
import {
  partyActor,
  type FeedFreeExtraRequest,
  type FeedOfferRequest,
  type FeedPassRequest,
} from '@handy-os/contracts';
import { searchMaterialsCatalogue } from '@handy-os/quoting';
import {
  claimJob,
  dropClaim,
  feedMine,
  handymanFreeExtra,
  setHandymanFreeExtra,
  jobOfPost,
  makeOffer,
  PicksRefusal,
  vetHandyman,
  addFeedComment,
  feedPostView,
  FeedError,
  listFeedComments,
  postForHandy,
  readFeed,
  setFeedPass,
  setFeedGuess,
  setFeedReaction,
  takeDownFeedPost,
  type FeedFiles,
  type FeedReader,
  type FeedRefusal,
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
    // Customer picks: a refusal is a word he is told. Input he got wrong is 422; the job's state, 409.
    if (error instanceof PicksRefusal)
      throw new OpsRefusal(
        ['outside_band', 'extra_not_listed', 'day_unavailable', 'part_times_mismatch'].includes(error.refusal)
          ? 422
          : 409,
        error.refusal,
      );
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

  opsWrite(ctx, 'feedGuess', ({ principal, scope, params, body, requestUrl }) =>
    refused(async () => {
      const { part, minutes } = body as { part: number; minutes: number };
      await setFeedGuess(scope, { postId: params.postId!, partyId: principal.partyId, part, minutes });
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'feedReact', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const { kind } = body as { kind: 'laugh' | 'cowboy' | 'bullseye' | null };
      await setFeedReaction(scope, { postId: params.postId!, reader: readerOf(principal), kind, now });
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  opsWrite(ctx, 'feedPass', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const { passed, reason } = body as FeedPassRequest;
      await setFeedPass(scope, { postId: params.postId!, reader: readerOf(principal), passed, reason, now });
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  // Customer picks (./api-picks in @handy-os/contracts): he puts himself forward, claims, or drops.
  const jobOf = async (scope: Parameters<typeof jobOfPost>[0], postId: string) => {
    const jobId = await jobOfPost(scope, postId);
    if (!jobId) throw new OpsRefusal(404, 'not_found');
    return jobId;
  };

  opsWrite(ctx, 'feedPutForward', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const offer = body as FeedOfferRequest;
      await makeOffer(
        scope,
        { jobId: await jobOf(scope, params.postId!), contractorPartyId: principal.partyId, ...offer },
        now,
      );
      return feedPostView(scope, params.postId!, readerOf(principal), files(requestUrl));
    }),
  );

  // The price list searched for a material to add to his offer: trade cost only, never a customer price.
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

  opsWrite(ctx, 'feedClaim', ({ principal, scope, params, now, requestUrl }) =>
    refused(async () => {
      await claimJob(
        scope,
        { jobId: await jobOf(scope, params.postId!), contractorPartyId: principal.partyId },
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

  // The free extra his quotes carry: his Me page reads it, and sets it.
  opsRead(ctx, 'feedFreeExtra', ({ principal, scope }) =>
    refused(() => handymanFreeExtra(scope, principal.partyId)),
  );
  opsWrite(ctx, 'feedFreeExtraSet', ({ principal, scope, body, now }) =>
    refused(() =>
      setHandymanFreeExtra(
        scope,
        {
          partyId: principal.partyId,
          extra: (body as FeedFreeExtraRequest).extra,
          by: partyActor(principal.partyId),
        },
        now,
      ),
    ),
  );

  opsRead(ctx, 'feedMine', ({ principal, scope, now }) =>
    refused(() => feedMine(scope, principal.partyId, now)),
  );

  opsRead(ctx, 'feedComments', ({ principal, scope, params, requestUrl }) =>
    refused(async () => ({
      comments: await listFeedComments(scope, params.postId!, readerOf(principal), files(requestUrl)),
    })),
  );

  opsWrite(ctx, 'feedComment', ({ principal, scope, params, body, now, requestUrl }) =>
    refused(async () => {
      const reader = readerOf(principal);
      await addFeedComment(scope, {
        postId: params.postId!,
        reader,
        body: (body as { body: string }).body,
        now,
      });
      return { comments: await listFeedComments(scope, params.postId!, reader, files(requestUrl)) };
    }),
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

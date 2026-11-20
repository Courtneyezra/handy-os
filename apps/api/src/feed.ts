/**
 * The handyman Feed's routes (`FEED_ROUTES` in @handy-os/contracts): the Feed a page at a time, a
 * guess, a reaction, comments, and Ben's posting and taking down. The rules are @handy-os/orchestration
 * `feed.ts`; each route is served as the ops console's are (`./ops/serve`): `can` for the route's
 * capability, the asker's business and no other, and the answer held to its schema.
 *
 * Proved by the journey `handyman-feed`, played by feed-journey.test.ts.
 */
import { partyActor } from '@handy-os/contracts';
import {
  addFeedComment,
  feedPostView,
  FeedError,
  listFeedComments,
  postForHandy,
  readFeed,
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

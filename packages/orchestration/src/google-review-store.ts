/**
 * The kept Google reviews (HAO-2130, part review-drafts): the rows of `google_reviews` and the few changes
 * made to them. The read and the routing are in `google-reviews.ts`; the growth drafts' verdicts call the
 * moves here. Every change of a row carries its event in the same transaction, with ids and state only: the
 * reviewer's name and words stay in the row, which the retention sweep blanks.
 */
import {
  GOOGLE_REVIEW_CLOSED_STATES,
  systemActor,
  type Actor,
  type GoogleReviewState,
  type ReviewView,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';

const { googleReviews } = schema;

export const GOOGLE_REVIEWS_ACTOR = systemActor('google_reviews');

/** The review's words, for the content checks on its reply; empty once they have been deleted. */
export async function reviewWordsOf(scope: BusinessScope, reviewId: string): Promise<string> {
  const [row] = await scope.tx
    .select({ words: googleReviews.words })
    .from(googleReviews)
    .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, reviewId)));
  return row?.words ?? '';
}

/** The reviews as the founder reads them beside a draft, keyed by review id. */
export async function reviewViewsOf(
  scope: BusinessScope,
  reviewIds: readonly string[],
): Promise<Map<string, ReviewView>> {
  if (!reviewIds.length) return new Map();
  const rows = await scope.tx
    .select()
    .from(googleReviews)
    .where(and(eq(googleReviews.businessId, scope.businessId), inArray(googleReviews.id, [...reviewIds])));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        stars: row.stars,
        reviewedOn: row.reviewedOn,
        reviewerName: row.reviewerName ?? '',
        words: row.words ?? '',
      },
    ]),
  );
}

/**
 * Moves a kept review to a new state, once: a review already in that state, or closed, is left alone. A
 * closed state starts the retention period, from `closedAt` (when the person or Google settled it, which is
 * earlier than `now` when a later job finds it).
 */
export async function moveReview(
  scope: BusinessScope,
  reviewId: string,
  state: GoogleReviewState,
  by: Actor,
  now: Date,
  closedAt: Date = now,
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ state: googleReviews.state })
    .from(googleReviews)
    .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, reviewId)))
    .for('update');
  if (!row || row.state === state || GOOGLE_REVIEW_CLOSED_STATES.includes(row.state)) return false;
  const closes = GOOGLE_REVIEW_CLOSED_STATES.includes(state);
  await scope.tx
    .update(googleReviews)
    .set({ state, ...(closes ? { closedAt } : {}) })
    .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, reviewId)));
  await appendEvent(scope, {
    type: 'google_review.moved',
    actor: by,
    subjectId: reviewId,
    payload: { state },
    idempotencyKey: `google_review.moved:${reviewId}:${state}`,
    occurredAt: now,
  });
  return true;
}

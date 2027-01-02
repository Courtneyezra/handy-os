/**
 * The daily read of the business's Google reviews (HAO-2130, part review-drafts). While the founder's
 * `growth.review_replies` is on, the queue's `growth.reviews` asks treg for the profile's reviews through
 * the one caller (`treg.ts`), which is free on the business's own account, and keeps of each review with no
 * answer its id, stars, date, the reviewer's display name and words (`google_reviews`), and nothing else.
 * Nothing is posted here.
 *
 * Each new review is routed once, in its own transaction: 4 or 5 stars put a drafted reply on the founder's
 * growth drafts page (`saveGrowthDraft`, whose content checks run on it as on an edit); 1 to 3 stars raise a
 * card for the complaints seat that names the kept review and carries its draft there, never on the growth
 * page. The words are composed in code (`composeReviewReply`); no model is asked.
 *
 * A read that fails keeps the list as it was and says nothing: treg refusing (a refused Google connection, no
 * balance) is kept by the caller and told once by the panel; a failure treg answered throws so the queue
 * tries again; an answer that is not a review list keeps everything and ends quietly.
 */
import {
  composeReviewReply,
  readReviewList,
  REVIEW_GROWTH_MIN_STARS,
  GOOGLE_REVIEW_CARD_REASON,
  TREG_REVIEWS_MAX_COST_USD,
  TREG_REVIEWS_TOOL,
  type Actor,
  type KeptReview,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { GrowthDraftRefusedError, lockGrowth, saveGrowthDraft } from './growth-drafts';
import { GOOGLE_REVIEWS_ACTOR, moveReview } from './google-review-store';
import { GROWTH_AGENT } from './growth-skill';
import type { TregCaller } from './treg';

const { googleReviews, settings } = schema;

export const GROWTH_REVIEW_REPLIES_SETTING = 'growth.review_replies';

/** Whether the daily read drafts replies. Off until the founder switches it on. */
export async function growthReviewRepliesOn(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, GROWTH_REVIEW_REPLIES_SETTING)));
  return row?.value === true;
}

/** The founder's switch, through the one settings writer. The caller has checked `growth.approve`. */
export async function setGrowthReviewReplies(scope: BusinessScope, on: boolean, by: Actor, now: Date) {
  await lockGrowth(scope);
  return writeSetting(scope, {
    key: GROWTH_REVIEW_REPLIES_SETTING,
    value: on,
    by,
    at: now,
    reason: on ? 'The founder switched review replies on' : 'The founder switched review replies off',
  });
}

export interface GoogleReviewsConfig {
  caller: TregCaller;
  /** The Business Profile location treg reads, as its connection names it. */
  location: string;
}

export type GoogleReviewsReport =
  | { status: 'off' }
  | { status: 'stopped'; reason: 'cap' | 'refused' | 'uncertain' }
  | { status: 'unreadable' }
  | { status: 'read'; kept: number; drafted: number; toSeat: number; waiting: number; answered: number };

type Routed = 'drafted' | 'to_seat' | 'waiting' | 'seen' | 'off';

/** Routes one review, once: its row is kept first, and a review whose reply could not be saved stays `new` for the next read. */
async function keepAndRoute(
  scope: BusinessScope,
  review: KeptReview,
  now: Date,
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
): Promise<Routed> {
  await lockGrowth(scope);
  await assertCurrent?.(scope);
  if (!(await growthReviewRepliesOn(scope))) return 'off';
  const [found] = await scope.tx
    .select()
    .from(googleReviews)
    .where(
      and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.reviewKey, review.reviewKey)),
    );
  if (found && found.state !== 'new') return 'seen';
  const row =
    found ??
    (
      await scope.tx
        .insert(googleReviews)
        .values({
          businessId: scope.businessId,
          reviewKey: review.reviewKey,
          stars: review.stars,
          reviewedOn: review.reviewedOn,
          reviewerName: review.reviewerName,
          words: review.words,
          createdAt: now,
        })
        .returning()
    )[0]!;
  const reply = composeReviewReply({
    reviewKey: review.reviewKey,
    stars: review.stars,
    reviewerName: review.reviewerName,
  });
  if (review.stars >= REVIEW_GROWTH_MIN_STARS) {
    try {
      const { id } = await saveGrowthDraft(scope, {
        draft: { kind: 'review_reply', fields: { reviewId: row.id, reply } },
        reason: {
          figures: [
            {
              source: 'google_review',
              label: `A ${review.stars}-star Google review`,
              value: review.stars,
              jobIds: [],
            },
          ],
        },
        by: GROWTH_AGENT,
        now,
        idempotencyKey: `review_reply:${row.id}`,
      });
      await scope.tx
        .update(googleReviews)
        .set({ state: 'drafted', growthDraftId: id })
        .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, row.id)));
    } catch (error) {
      if (!(error instanceof GrowthDraftRefusedError)) throw error;
      return 'waiting';
    }
    await appendEvent(scope, {
      type: 'google_review.kept',
      actor: GOOGLE_REVIEWS_ACTOR,
      subjectId: row.id,
      payload: { state: 'drafted', stars: review.stars },
      idempotencyKey: `google_review.kept:${row.id}`,
      occurredAt: now,
    });
    return 'drafted';
  }
  await raiseException(scope, {
    kind: 'held',
    reason: GOOGLE_REVIEW_CARD_REASON,
    key: `google_review:${row.id}`,
    context: { googleReviewId: row.id },
    googleReviewId: row.id,
    by: GOOGLE_REVIEWS_ACTOR,
    at: now,
  });
  await scope.tx
    .update(googleReviews)
    .set({ state: 'with_seat', reply })
    .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, row.id)));
  await appendEvent(scope, {
    type: 'google_review.kept',
    actor: GOOGLE_REVIEWS_ACTOR,
    subjectId: row.id,
    payload: { state: 'with_seat', stars: review.stars },
    idempotencyKey: `google_review.kept:${row.id}`,
    occurredAt: now,
  });
  return 'to_seat';
}

/** The queue's `growth.reviews` for `runOn`. The caller is null (treg is off) where the handler returns before this. */
export async function runGoogleReviewsRead(
  db: Database,
  business: { businessId: string },
  input: {
    config: GoogleReviewsConfig;
    now: Date;
    runOn: string;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<GoogleReviewsReport> {
  const { config, now, runOn, assertCurrent } = input;
  if (!(await withBusiness(db, business, growthReviewRepliesOn))) return { status: 'off' };
  const result = await config.caller.call(db, business, {
    job: 'growth.reviews',
    runOn,
    request: 'list',
    tool: TREG_REVIEWS_TOOL,
    path: TREG_REVIEWS_TOOL,
    body: { location: config.location },
    maxCostUsd: TREG_REVIEWS_MAX_COST_USD,
    ...(assertCurrent ? { assertCurrent } : {}),
  });
  if (result.kind === 'stopped') return { status: 'stopped', reason: result.reason };
  const list = readReviewList(result.json);
  if (!list) return { status: 'unreadable' };
  const report = { kept: 0, drafted: 0, toSeat: 0, waiting: 0, answered: 0 };
  for (const review of list.unanswered) {
    const routed = await withBusiness(db, business, (scope) =>
      keepAndRoute(scope, review, now, assertCurrent),
    );
    if (routed === 'off') return { status: 'off' };
    if (routed === 'seen') continue;
    report.kept += 1;
    if (routed === 'drafted') report.drafted += 1;
    else if (routed === 'to_seat') report.toSeat += 1;
    else report.waiting += 1;
  }
  // A review somebody answered on Google needs no reply of ours; its words start their retention period.
  for (const key of list.answeredKeys) {
    const closed = await withBusiness(db, business, async (scope) => {
      await assertCurrent?.(scope);
      const [row] = await scope.tx
        .select({ id: googleReviews.id })
        .from(googleReviews)
        .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.reviewKey, key)));
      return row ? moveReview(scope, row.id, 'answered', GOOGLE_REVIEWS_ACTOR, now) : false;
    });
    if (closed) report.answered += 1;
  }
  return { status: 'read', ...report };
}

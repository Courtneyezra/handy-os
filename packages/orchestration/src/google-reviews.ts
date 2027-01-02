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
  MAX_REVIEW_PAGES,
  TREG_REVIEWS_MAX_COST_USD,
  TREG_REVIEWS_TOOL,
  type Actor,
  type KeptReview,
  type ReviewList,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseException, resolveException } from '@handy-os/desk';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { GrowthDraftRefusedError, lockGrowth, retireReplyDraft, saveGrowthDraft } from './growth-drafts';
import { GOOGLE_REVIEWS_ACTOR, moveReview } from './google-review-store';
import { GROWTH_AGENT } from './growth-skill';
import { markTregStopsShown, type TregCaller } from './treg';

const { exceptions, googleReviews, settings, tregCalls } = schema;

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

export const GROWTH_REVIEWS_INCOMPLETE_SETTING = 'growth.reviews_incomplete';

/** The day of a read that stopped at its page limit with reviews unread, or null once a read has reached the end. */
export async function readReviewsIncomplete(scope: BusinessScope): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(
      and(eq(settings.businessId, scope.businessId), eq(settings.key, GROWTH_REVIEWS_INCOMPLETE_SETTING)),
    );
  return typeof row?.value === 'string' ? row.value : null;
}

export const writeReviewsIncomplete = (scope: BusinessScope, runOn: string | null, now: Date) =>
  writeSetting(scope, {
    key: GROWTH_REVIEWS_INCOMPLETE_SETTING,
    value: runOn ?? false,
    by: GOOGLE_REVIEWS_ACTOR,
    at: now,
    reason: runOn ? 'A daily read stopped at its page limit' : 'A daily read reached the last page',
  });

export interface GoogleReviewsConfig {
  caller: TregCaller;
  /** The Business Profile location treg reads, as its connection names it. */
  location: string;
}

export type GoogleReviewsReport =
  | { status: 'off' }
  | { status: 'stopped'; reason: 'cap' | 'refused' | 'uncertain' }
  | { status: 'unreadable' }
  | {
      status: 'read';
      kept: number;
      drafted: number;
      toSeat: number;
      waiting: number;
      answered: number;
      /** The read stopped at its page limit with reviews unread. */
      incomplete: boolean;
    };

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
  // The kept row and its event are one transaction, so a review that cannot be drafted yet is still kept.
  if (!found)
    await appendEvent(scope, {
      type: 'google_review.kept',
      actor: GOOGLE_REVIEWS_ACTOR,
      subjectId: row.id,
      payload: { state: 'new', stars: review.stars },
      idempotencyKey: `google_review.kept:${row.id}`,
      occurredAt: now,
    });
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
      type: 'google_review.moved',
      actor: GOOGLE_REVIEWS_ACTOR,
      subjectId: row.id,
      payload: { state: 'drafted' },
      idempotencyKey: `google_review.moved:${row.id}:drafted`,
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
    type: 'google_review.moved',
    actor: GOOGLE_REVIEWS_ACTOR,
    subjectId: row.id,
    payload: { state: 'with_seat' },
    idempotencyKey: `google_review.moved:${row.id}:with_seat`,
    occurredAt: now,
  });
  return 'to_seat';
}

/**
 * A refusal the founder has already been shown is still the same refusal on the next day: while no read has
 * worked since, a new refused record of it is marked shown as it is written, so it is told once however many
 * days treg keeps refusing, and told again only after a read that worked.
 */
async function quietOngoingRefusal(scope: BusinessScope, now: Date): Promise<void> {
  const mine = and(eq(tregCalls.businessId, scope.businessId), eq(tregCalls.job, 'growth.reviews'));
  const calls = await scope.tx
    .select({
      id: tregCalls.id,
      runOn: tregCalls.runOn,
      outcome: tregCalls.outcome,
      refusal: tregCalls.refusal,
      shownAt: tregCalls.shownAt,
    })
    .from(tregCalls)
    .where(mine)
    .orderBy(desc(tregCalls.runOn), desc(tregCalls.createdAt));
  // A day's read worked only if it ended with no stop: an answered first page and a refused second page is
  // the same ongoing refusal, not a fresh one.
  const stoppedDays = new Set(
    calls.filter((row) => ['refused', 'capped', 'held'].includes(row.outcome)).map((row) => row.runOn),
  );
  const lastWorked = calls.find((row) => row.outcome === 'ok' && !stoppedDays.has(row.runOn))?.runOn ?? '';
  const sinceWorked = calls.filter((row) => row.runOn > lastWorked && row.outcome === 'refused');
  const already = new Set(sinceWorked.filter((row) => row.shownAt).map((row) => row.refusal));
  const quiet = sinceWorked.filter((row) => !row.shownAt && already.has(row.refusal)).map((row) => row.id);
  if (quiet.length) await markTregStopsShown(scope, quiet, GOOGLE_REVIEWS_ACTOR, now);
}

/**
 * Closes what a person or Google already settled: a with-seat review whose card was closed is declined (its
 * reply was not used) or approved, and a review Google shows answered retires its waiting or approved draft
 * and closes its card, so nothing is left to approve or to post for it.
 */
async function settleReviews(
  db: Database,
  business: { businessId: string },
  answeredKeys: readonly string[],
  now: Date,
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
): Promise<number> {
  const closedCards = await withBusiness(db, business, (scope) =>
    scope.tx
      .select({
        id: googleReviews.id,
        resolution: exceptions.resolution,
        resolvedAt: exceptions.resolvedAt,
      })
      .from(googleReviews)
      .innerJoin(
        exceptions,
        and(
          eq(exceptions.businessId, googleReviews.businessId),
          eq(exceptions.googleReviewId, googleReviews.id),
        ),
      )
      .where(
        and(
          eq(googleReviews.businessId, scope.businessId),
          eq(googleReviews.state, 'with_seat'),
          isNotNull(exceptions.resolvedAt),
        ),
      ),
  );
  for (const card of closedCards)
    await withBusiness(db, business, async (scope) => {
      await assertCurrent?.(scope);
      await moveReview(
        scope,
        card.id,
        card.resolution === 'approved' ? 'approved' : 'declined',
        GOOGLE_REVIEWS_ACTOR,
        now,
        card.resolvedAt ?? now,
      );
    });
  let answered = 0;
  for (const key of answeredKeys) {
    const closed = await withBusiness(db, business, async (scope) => {
      await assertCurrent?.(scope);
      const [row] = await scope.tx
        .select({
          id: googleReviews.id,
          growthDraftId: googleReviews.growthDraftId,
          state: googleReviews.state,
        })
        .from(googleReviews)
        .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.reviewKey, key)));
      if (!row) return false;
      if (row.growthDraftId) await retireReplyDraft(scope, row.growthDraftId, now);
      if (row.state === 'with_seat')
        await resolveException(scope, {
          key: `google_review:${row.id}`,
          resolution: 'cleared',
          by: GOOGLE_REVIEWS_ACTOR,
          at: now,
        });
      return moveReview(scope, row.id, 'answered', GOOGLE_REVIEWS_ACTOR, now);
    });
    if (closed) answered += 1;
  }
  return answered;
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
  // Closing what is settled is the business's own record, so it goes on whether or not the switch is on.
  await settleReviews(db, business, [], now, assertCurrent);
  if (!(await withBusiness(db, business, growthReviewRepliesOn))) return { status: 'off' };
  const list: ReviewList = { unanswered: [], answeredKeys: [], nextPageToken: null };
  let pageToken: string | null = null;
  let pages = 0;
  do {
    // The founder can switch it off between pages; a page is never fetched after that.
    if (pages > 0 && !(await withBusiness(db, business, growthReviewRepliesOn))) return { status: 'off' };
    const result = await config.caller.call(db, business, {
      job: 'growth.reviews',
      runOn,
      request: pages === 0 ? 'list' : `list:${pages}`,
      tool: TREG_REVIEWS_TOOL,
      path: TREG_REVIEWS_TOOL,
      body: { location: config.location, ...(pageToken ? { pageToken } : {}) },
      maxCostUsd: TREG_REVIEWS_MAX_COST_USD,
      ...(assertCurrent ? { assertCurrent } : {}),
    });
    if (result.kind === 'stopped') {
      if (result.reason === 'refused')
        await withBusiness(db, business, (scope) => quietOngoingRefusal(scope, now));
      return { status: 'stopped', reason: result.reason };
    }
    const page = readReviewList(result.json);
    if (!page) return { status: 'unreadable' };
    list.unanswered.push(...page.unanswered);
    list.answeredKeys.push(...page.answeredKeys);
    pageToken = page.nextPageToken;
    pages += 1;
  } while (pageToken && pages < MAX_REVIEW_PAGES);
  // Stopping at the page limit is an incomplete read, told to the founder until a read reaches the end.
  const incomplete = pageToken !== null;
  await withBusiness(db, business, async (scope) => {
    await assertCurrent?.(scope);
    await writeReviewsIncomplete(scope, incomplete ? runOn : null, now);
  });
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
  report.answered = await settleReviews(db, business, list.answeredKeys, now, assertCurrent);
  return { status: 'read', ...report, incomplete };
}

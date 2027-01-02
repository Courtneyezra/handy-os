/**
 * Google reviews of the business's own profile (HAO-2130, part review-drafts): what is kept of each
 * unanswered review, how a reply to it is worded, and where it goes. Nothing here posts a reply.
 *
 * Code decides first and words it: the reply is put together from reviewed sentences, with the reviewer's
 * first name as they wrote it and nothing else of the review, so a draft names no price, promise, AI word
 * or job the review did not give. A 4 or 5 star review's reply waits on the founder's growth drafts page;
 * a 1 to 3 star review goes to the complaints seat. Pure: the reader and the store are in
 * @handy-os/orchestration (`google-reviews.ts`).
 */
import { z } from 'zod';

/** At or above this many stars a reply waits on the founder's growth page; below it, it goes to the complaints seat. */
export const REVIEW_GROWTH_MIN_STARS = 4;

/**
 * `new` is kept and not yet routed; `drafted` waits on the founder's page; `with_seat` is a card on the
 * complaints seat; `approved` has its reply approved and waits to be posted; `posted`, `declined` and
 * `answered` (somebody answered it on Google) are closed.
 */
export const GOOGLE_REVIEW_STATES = [
  'new',
  'drafted',
  'with_seat',
  'approved',
  'posted',
  'declined',
  'answered',
] as const;
export type GoogleReviewState = (typeof GOOGLE_REVIEW_STATES)[number];

/** The states after which the reviewer's name and words are no longer needed. */
export const GOOGLE_REVIEW_CLOSED_STATES: readonly GoogleReviewState[] = ['posted', 'declined', 'answered'];

/** Days after a reply posts or is declined that the reviewer's name and words are deleted. */
export const GOOGLE_REVIEW_RETENTION_DAYS = 90;

/** The `held` card the complaints seat keeps for a 1 to 3 star review and its draft. */
export const GOOGLE_REVIEW_CARD_REASON = 'google_review_reply';

/** Most pages one daily read follows; Google returns up to fifty reviews a page. */
export const MAX_REVIEW_PAGES = 20;

/** The reviews' path on treg and what a read costs at most: the tool is free on the business's own account. */
export const TREG_REVIEWS_TOOL = 'google-business-profile.reviews';
export const TREG_REVIEWS_MAX_COST_USD = 0.001;

/** A reply for the growth page waits at most this many at once; the weekly page and offer keep their own three. */
export const MAX_WAITING_REVIEW_REPLIES = 20;

/** What is kept of a review that has no answer yet: its id, stars, date, the reviewer's name and words. */
export const KeptReview = z.strictObject({
  reviewKey: z.string().min(1).max(200),
  stars: z.number().int().min(1).max(5),
  reviewedOn: z.iso.date(),
  reviewerName: z.string().max(200),
  words: z.string().max(5000),
});
export type KeptReview = z.infer<typeof KeptReview>;

const STAR_WORDS: Readonly<Record<string, number>> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

/** What a read of the review list holds: the reviews with no answer, and the ids of those Google shows answered. */
export interface ReviewList {
  unanswered: KeptReview[];
  answeredKeys: string[];
  /** Google's token for the next page of a long list, or null on the last page. */
  nextPageToken: string | null;
}

/**
 * The review list in treg's answer, which carries Google's own (`reviews`, each with `reviewId`,
 * `reviewer.displayName`, `starRating`, `comment`, `createTime` and, once answered, `reviewReply`). Of an
 * unanswered review only what `KeptReview` names is taken; of an answered one, only its id. Null when the
 * answer is not a review list at all.
 */
export function readReviewList(json: unknown): ReviewList | null {
  if (json === null || typeof json !== 'object') return null;
  const list = (json as { reviews?: unknown }).reviews;
  const token = (json as { nextPageToken?: unknown }).nextPageToken;
  const nextPageToken = typeof token === 'string' && token ? token : null;
  if (list === undefined) return { unanswered: [], answeredKeys: [], nextPageToken };
  if (!Array.isArray(list)) return null;
  const result: ReviewList = { unanswered: [], answeredKeys: [], nextPageToken };
  for (const item of list) {
    const review = (item ?? {}) as {
      reviewId?: unknown;
      reviewer?: { displayName?: unknown };
      starRating?: unknown;
      comment?: unknown;
      createTime?: unknown;
      reviewReply?: unknown;
    };
    if (review.reviewReply !== undefined && review.reviewReply !== null) {
      if (typeof review.reviewId === 'string') result.answeredKeys.push(review.reviewId);
      continue;
    }
    const stars =
      typeof review.starRating === 'number'
        ? review.starRating
        : typeof review.starRating === 'string'
          ? STAR_WORDS[review.starRating.toUpperCase()]
          : undefined;
    const created = typeof review.createTime === 'string' ? new Date(review.createTime) : null;
    const parsed = KeptReview.safeParse({
      reviewKey: review.reviewId,
      stars,
      reviewedOn:
        created && !Number.isNaN(created.getTime()) ? created.toISOString().slice(0, 10) : undefined,
      reviewerName: typeof review.reviewer?.displayName === 'string' ? review.reviewer.displayName : '',
      words: typeof review.comment === 'string' ? review.comment : '',
    });
    if (parsed.success) result.unanswered.push(parsed.data);
  }
  return result;
}

/** Google names a reviewer who kept their name private "A Google user". */
const NOT_A_NAME = /^(?:a|an|the|google|user|anonymous|guest|customer)$/i;

/**
 * The reviewer's first name as they wrote it, or null when what they wrote is not a first name: a
 * private reviewer, a business name, or something with digits or a link in it.
 */
export function reviewerFirstName(displayName: string): string | null {
  const first = displayName.trim().split(/\s+/)[0] ?? '';
  const bare = first.replace(/[.,;:!]+$/u, '');
  if (!/^\p{L}[\p{L}'’-]{0,29}$/u.test(bare) || NOT_A_NAME.test(bare)) return null;
  return bare;
}

const WARM = [
  'thank you for the kind words and for taking the time to leave a review.',
  'thank you for such a kind review, and for taking the time to write it.',
  'thank you for leaving us a review, and for the kind words.',
];
const WARM_SECOND = [
  'It means a lot to the whole team.',
  'We are glad you had a good experience with us.',
  'Comments like yours make the work worthwhile for the team.',
];
const SORRY = [
  'thank you for telling us about this, and we are sorry it did not go as it should have.',
  'thank you for taking the time to write, and we are sorry your experience fell short.',
  'thank you for your honest review, and we are sorry we did not do better for you.',
];
const SORRY_SECOND = [
  'We would like to put this right, so please get in touch with us directly.',
  'We take this seriously, and we would like to hear more, so please contact us directly.',
  'We would welcome the chance to talk it through with you, so please get in touch with us directly.',
];

const pick = <T>(options: readonly T[], seed: string, offset: number): T => {
  let hash = offset;
  for (const char of seed) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return options[hash % options.length]!;
};

/**
 * The reply put up for a review: one sentence of thanks or apology led by the reviewer's first name, and one
 * more. It says nothing of the job, a price or a remedy, whatever the review says.
 */
export function composeReviewReply(review: {
  reviewKey: string;
  stars: number;
  reviewerName: string;
}): string {
  const name = reviewerFirstName(review.reviewerName);
  const warm = review.stars >= REVIEW_GROWTH_MIN_STARS;
  const lead = pick(warm ? WARM : SORRY, review.reviewKey, 1);
  const second = pick(warm ? WARM_SECOND : SORRY_SECOND, review.reviewKey, 2);
  const greeting = name ? `Hi ${name}, ${lead}` : `${lead[0]!.toUpperCase()}${lead.slice(1)}`;
  return `${greeting} ${second}`;
}

/** Words that promise something, which a reply never does. */
export const REVIEW_REPLY_PROMISE =
  /\b(?:promise[sd]?|guarantee[sd]?|definitely|certainly|always|never|refund(?:ed|s)?|free|discount(?:s|ed)?|compensat\w*|vouchers?|credit(?:ed)?|we['’]ll|we\s+will|i['’]ll|i\s+will|won['’]t|every\s+time|shall|ensure|make\s+sure|rest\s+assured|next\s+time|soon|straight\s+away|right\s+away|immediately|going\s+to|(?:come|coming)\s+back|return(?:ing)?\s+to|will)\b/i;

/** A day, date or time of day: a detail of the job that only the review can give. */
export const REVIEW_REPLY_TIMING =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december|today|yesterday|tomorrow|tonight|last\s+(?:week|month|year)|this\s+(?:morning|afternoon|evening|week)|o['’]clock|a\.?m\.?|p\.?m\.?)\b/i;

/** At most this many characters; Google allows far more, and a short reply is the point. */
export const REVIEW_REPLY_MAX_CHARS = 400;

/** How many sentences the words hold: a full stop, question mark or exclamation mark ends one. */
export const sentencesIn = (text: string): number =>
  (text.trim().match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? []).filter((part) => /\p{L}/u.test(part)).length;

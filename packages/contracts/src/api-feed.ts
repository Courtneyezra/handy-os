/**
 * The handyman Feed: `GET /v1/feed` and what a handyman does on a post, and Ben's two desk commands.
 *
 * A post is a finished job (posted by itself when its handyman marks it complete), a tip from Handy,
 * or a job Handy staged and timed on camera. On a job he guesses each part's time on the tape,
 * blind; once every part has his time the post is revealed to him: the real time against the total
 * of his parts, everyone's guesses on each part, the reactions and the comments. A tip has nothing to
 * guess, so it is revealed from the start. Nothing here scores him: there are no points.
 *
 * What reaches the screen about a job is its title, its parts (the quote's lines as sold), its
 * postcode district and, for the desk and a handyman who holds the job or may take it, the customer's
 * photos and videos. Never the street, the customer's name, a price, or words the customer wrote
 * beyond the title and lines. About a handyman: his first name and his photo, when the business has one.
 *
 * Customer picks adds `picks` to a job's post and the offer, claim and drop routes (./api-picks).
 *
 * Spread into `API_ROUTES` (./api). Imports only from ./vocabulary, ./api-picks and zod.
 */
import { z } from 'zod';
import {
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_MIN_MINUTES,
  FEED_GUESS_STEP_MINUTES,
  FEED_POST_KINDS,
  FEED_POST_STATUSES,
  FEED_PASS_REASONS,
  FEED_REACTIONS,
} from './vocabulary';
import {
  FeedFreeExtraRequest,
  FeedFreeExtraView,
  FeedMaterialSearchView,
  FeedMineView,
  FeedOfferRequest,
  FeedPicksView,
} from './api-picks';

const id = z.uuid();
const at = z.iso.datetime();
const count = z.number().int().nonnegative();
const minutes = z.number().int().positive();

/** A time on the tape, as a guess or as Handy's own timing of a staged job. */
export const FeedMinutes = z
  .number()
  .int()
  .min(FEED_GUESS_MIN_MINUTES)
  .max(FEED_GUESS_MAX_MINUTES)
  .refine((m) => m % FEED_GUESS_STEP_MINUTES === 0, { message: 'A quarter of an hour at a time.' });

/** A handyman as the Feed shows him: his first name and his photo when the business has one. */
export const FeedPerson = z.object({
  firstName: z.string(),
  /** A short-lived read link, or null: the screen then shows his initials. */
  photoUrl: z.string().nullable(),
  /** This is the reader himself. */
  you: z.boolean(),
});
export type FeedPerson = z.infer<typeof FeedPerson>;

export const FeedMedia = z.object({
  documentId: id,
  media: z.enum(['photo', 'video']),
  /** A short-lived read link, or null while the file is not yet in the durable store. */
  url: z.string().nullable(),
  /** What the picture shows, in a few words, from the description held on the job. Never a person's name. */
  caption: z.string().nullable().optional(),
  /** The part this picture belongs to (its `part` number), or null when it is of the whole job. */
  part: count.nullable().optional(),
});

/** One guess on a part, or on the whole post, as the reveal shows it. */
export const FeedGuessView = FeedPerson.extend({ minutes });

/** One part to guess: a line of the job as it was sold, or the whole of a single-part post. */
export const FeedPartView = z.object({
  /**
   * Its place in the post as posted, which a guess names. The one of an either-or pair the customer
   * passed over is not sent, so the numbers may skip: it is not the part's place in `parts`.
   */
  part: count,
  title: z.string(),
  /**
   * Set on an either-or option until the customer keeps one of the pair: the `part` it would
   * replace. He times it too, and no total adds it.
   */
  insteadOf: count.optional(),
  /** His own time for this part, once set. Locked. */
  yourMinutes: minutes.nullable(),
  /** Everyone's times for this part, his included. Empty until the post is revealed to him. */
  guesses: z.array(FeedGuessView),
  /** What Handy estimated for this part when it was quoted. Null until revealed, and when there is none. */
  estimateMinutes: minutes.nullable(),
  /** The part's sizes and counts in one line ("330 x 242 cm, about 99 tiles"). Null when none is known. */
  detail: z.string().nullable().optional(),
  /** What the part involves, in a sentence or two, as it was scoped. */
  description: z.string().nullable().optional(),
  /** Who brings the materials for this part, and a line to show ("Customer supplies tiles"). */
  supply: z
    .object({ by: z.enum(['customer', 'handyman', 'none']), note: z.string() })
    .nullable()
    .optional(),
  /** What the price covers for this part. */
  included: z.array(z.string()).optional(),
  /** What it does not cover. */
  notIncluded: z.array(z.string()).optional(),
  /** What is still unconfirmed about this part: he checks it when he arrives. */
  checkOnArrival: z.array(z.string()).optional(),
});

export const FeedReactionCounts = z.object({ laugh: count, cowboy: count, bullseye: count });

export const FeedCommentView = z.object({
  id,
  by: FeedPerson,
  /** The total he gave, when he has timed every part: "said 1h 45m". Null on a tip, and for the desk. */
  saidMinutes: minutes.nullable(),
  body: z.string(),
  at,
});
export type FeedCommentView = z.infer<typeof FeedCommentView>;

export const FeedPostView = z.object({
  id,
  kind: z.enum(FEED_POST_KINDS),
  status: z.enum(FEED_POST_STATUSES),
  title: z.string(),
  /** A tip's words, or Handy's note on a staged job. Never the customer's words. */
  body: z.string().nullable(),
  /** The job's postcode district (`NG7`), never more. Null on Handy's own posts. */
  district: z.string().nullable(),
  /** The job in one line under its title ("3 parts, customer supplies tiles and door"). Null on a tip. */
  summary: z.string().nullable().optional(),
  postedAt: at,
  /** Empty when the pictures are a customer's and the job is not his, nor his to take. */
  media: z.array(FeedMedia),
  /** The parts to guess, in the quote's order. Empty on a tip. */
  parts: z.array(FeedPartView),
  /** How many handymen have set a time for every part: the "timed" count shown before he guesses. */
  timedBy: count,
  /** He did this job himself: he cannot guess it, and it is revealed to him. */
  yours: z.boolean(),
  /** He has set a time for every part (always true on a tip, and on his own job). */
  guessed: z.boolean(),
  /** The real time, the guesses, reactions and comments are shown to him. */
  revealed: z.boolean(),
  /** The real time, arrived to complete (or Handy's timing). Null until revealed, and on a tip. */
  actualMinutes: minutes.nullable(),
  /** The total of his parts, compared with the real time. Null until he has guessed every part. */
  yourTotalMinutes: minutes.nullable(),
  /** Everyone's total, for those who timed every part, his included. Empty until revealed. */
  totals: z.array(FeedGuessView),
  /** Null until revealed. */
  reactions: z.object({ counts: FeedReactionCounts, yours: z.enum(FEED_REACTIONS).nullable() }).nullable(),
  commentCount: count,
  /** The newest comment, once revealed: the teaser under the media. */
  latestComment: FeedCommentView.nullable(),
  /** Customer picks: what he can do with the job (claim, put himself forward) and where his offer stands. */
  picks: FeedPicksView.nullable().optional(),
  /** He said "Not for me" to this job, and why if he said: it is off his Feed. Null when he has not. */
  passed: z
    .object({ reason: z.enum(FEED_PASS_REASONS).nullable() })
    .nullable()
    .optional(),
});
export type FeedPostView = z.infer<typeof FeedPostView>;

export const FeedView = z.object({
  posts: z.array(FeedPostView),
  /** Pass as `?before=` for the next page, or null at the end. */
  next: z.string().nullable(),
  /**
   * How many jobs on the whole Feed he can quote or claim now, on every page, not just this one. On
   * the first page only (absent on the next pages), and only for a handyman who plays.
   */
  toAct: count.optional(),
});
export type FeedView = z.infer<typeof FeedView>;

export const FeedGuessRequest = z.strictObject({ part: count, minutes: FeedMinutes });
/** "Not for me" (`passed` true, with or without a reason), a reason after it, or Undo (`passed` false). */
export const FeedPassRequest = z.strictObject({
  passed: z.boolean(),
  reason: z.enum(FEED_PASS_REASONS).nullable().default(null),
});
export type FeedPassRequest = z.infer<typeof FeedPassRequest>;
export const FeedReactRequest = z.strictObject({ kind: z.enum(FEED_REACTIONS).nullable() });
export const FeedCommentRequest = z.strictObject({ body: z.string().trim().min(1).max(500) });
export const FeedCommentsView = z.object({ comments: z.array(FeedCommentView) });

/**
 * Ben posts for Handy. Media are photos or videos uploaded first through `deskWorkExample` (the
 * same signed upload the quote page's gallery uses; uploading never adds one to the gallery).
 */
export const DeskFeedPostRequest = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('tip'),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(1000),
    media: z.array(id).max(6).default([]),
  }),
  z.strictObject({
    kind: z.literal('staged'),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(1000).nullable().default(null),
    actualMinutes: FeedMinutes,
    media: z.array(id).min(1).max(6),
  }),
]);
export type DeskFeedPostRequest = z.infer<typeof DeskFeedPostRequest>;

export const FEED_ROUTES = {
  /** The Feed, newest first, a page at a time: `?before=<next>&limit=<1..20>`. */
  feed: {
    path: '/v1/feed',
    anyOf: ['feed.take_part', 'feed.manage'],
    query: ['before', 'limit'],
    response: FeedView,
  },
  /**
   * Set his time for one part. On a job he is still quoting or claiming he may change it until he
   * sends; otherwise it is locked once set: the same time again is accepted, another is a 409.
   */
  feedGuess: {
    path: '/v1/feed/:postId/guess',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedGuessRequest,
    response: FeedPostView,
  },
  /** Set, change or (with null) take back his one reaction. Only once the post is revealed to him. */
  feedReact: {
    path: '/v1/feed/:postId/reaction',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedReactRequest,
    response: FeedPostView,
  },
  /** "Not for me" on a job's post, a reason after it, or Undo. The job leaves his Feed and its count. */
  feedPass: {
    path: '/v1/feed/:postId/pass',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedPassRequest,
    response: FeedPostView,
  },
  /** The post's comments, oldest first. Only once the post is revealed to him. */
  feedComments: {
    path: '/v1/feed/:postId/comments',
    anyOf: ['feed.take_part', 'feed.manage'],
    response: FeedCommentsView,
  },
  /** Add a comment. Only once the post is revealed to him. */
  feedComment: {
    path: '/v1/feed/:postId/comments',
    method: 'POST',
    anyOf: ['feed.take_part', 'feed.manage'],
    body: FeedCommentRequest,
    response: FeedCommentsView,
  },
  /** Ben takes a post down: it leaves every handyman's Feed. */
  deskFeedTakeDown: {
    path: '/v1/desk/feed/:postId/take-down',
    method: 'POST',
    anyOf: ['feed.manage'],
    body: z.strictObject({}),
    response: FeedPostView,
  },
  /** Ben posts a tip or a staged job for Handy. */
  deskFeedPost: {
    path: '/v1/desk/feed/posts',
    method: 'POST',
    anyOf: ['feed.manage'],
    body: DeskFeedPostRequest,
    response: FeedPostView,
  },
  /** He puts himself forward for a job open for offers. Refused with a `PICKS_HANDYMAN_REFUSALS` word. */
  feedPutForward: {
    path: '/v1/feed/:postId/offer',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedOfferRequest,
    response: FeedPostView,
  },
  /**
   * The price list searched by words (`?q=`), for a material to add to his offer or to extra work
   * on the day. Trade cost only, never a customer price.
   */
  feedMaterialSearch: {
    path: '/v1/handyman/materials',
    query: ['q'],
    anyOf: ['feed.take_part', 'jobs.report_progress'],
    response: FeedMaterialSearchView,
  },
  /** He claims a paid job at Handy's price: the first eligible claim wins. */
  feedClaim: {
    path: '/v1/feed/:postId/claim',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: z.strictObject({}),
    response: FeedPostView,
  },
  /** He gives back a job he claimed. Inside 48 hours of it: a week without claiming. */
  feedDrop: {
    path: '/v1/feed/:postId/drop',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: z.strictObject({}),
    response: FeedPostView,
  },
  /** The free extra his quotes carry, with Handy's list to choose from: his Me page. */
  feedFreeExtra: { path: '/v1/feed/free-extra', anyOf: ['feed.take_part'], response: FeedFreeExtraView },
  /** He chooses it. A line that is not on Handy's list is refused `extra_not_listed`. */
  feedFreeExtraSet: {
    path: '/v1/feed/free-extra',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedFreeExtraRequest,
    response: FeedFreeExtraView,
  },
  /** His offers and claims, newest first, with why he was not picked. */
  feedMine: { path: '/v1/feed/mine', anyOf: ['feed.take_part'], response: FeedMineView },
} as const;

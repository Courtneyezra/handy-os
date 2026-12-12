/**
 * The handyman Feed: `GET /v1/feed`, a handyman's claim and drop, and Ben's two desk commands.
 *
 * A post is a job (posted by itself once it is quoted), or a tip or staged job from Handy. A
 * handyman's screen shows only a job a payment has just booked to him and a job up for grabs
 * (`picks.action`, ./api-picks): nothing is priced or timed on it. A post's times, reactions and
 * comments are kept and still read, and no route adds to them.
 *
 * What reaches the screen about a job is its title, its parts (the quote's lines as sold), its
 * postcode district and, for the desk and a handyman who holds the job or may claim it, the
 * customer's photos and videos. Never the street, the customer's name, a price, or words the customer
 * wrote beyond the title and lines. About a handyman: his first name and his photo, when the business
 * has one.
 *
 * Customer picks adds `picks` to a job's post and the claim and drop routes (./api-picks).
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
  DIARY_SLOTS,
  SERVICE_OPTIONS,
} from './vocabulary';
import { FeedMaterialSearchView, FeedMineView, FeedPicksView } from './api-picks';

const id = z.uuid();
const at = z.iso.datetime();
const count = z.number().int().nonnegative();
const minutes = z.number().int().positive();

/** A time on the tape, as a stored guess or as Handy's own timing of a staged job. */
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

/** One part of a post: a line of the job as it was sold, or the whole of a single-part post. */
export const FeedPartView = z.object({
  /**
   * Its place in the post as posted, which a stored guess names. The one of an either-or pair the customer
   * passed over is not sent, so the numbers may skip: it is not the part's place in `parts`.
   */
  part: count,
  title: z.string(),
  /**
   * Set on an either-or option until the customer keeps one of the pair: the `part` it would
   * replace. No total adds it.
   */
  insteadOf: count.optional(),
  /** His own stored time for this part. */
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
  /** The job's parts, in the quote's order. Empty on a tip. */
  parts: z.array(FeedPartView),
  /** The extras the customer added to the job (key collection, an arrival window): their own line, never a part to time. */
  extras: z.array(z.object({ option: z.enum(SERVICE_OPTIONS), label: z.string() })).optional(),
  /** How many handymen have a time stored for every part. */
  timedBy: count,
  /** He did this job himself: it is revealed to him. */
  yours: z.boolean(),
  /** He has a time stored for every part (always true on a tip, and on his own job). */
  guessed: z.boolean(),
  /** The real time, the guesses, reactions and comments are shown to him. */
  revealed: z.boolean(),
  /** The real time, arrived to complete (or Handy's timing). Null until revealed, and on a tip. */
  actualMinutes: minutes.nullable(),
  /** The total of his stored times. Null until he has one for every part. */
  yourTotalMinutes: minutes.nullable(),
  /** Everyone's total, for those who timed every part, his included. Empty until revealed. */
  totals: z.array(FeedGuessView),
  /** Null until revealed. */
  reactions: z.object({ counts: FeedReactionCounts, yours: z.enum(FEED_REACTIONS).nullable() }).nullable(),
  commentCount: count,
  /** The newest comment, once revealed. */
  latestComment: FeedCommentView.nullable(),
  /** Customer picks: what he can do with the job (claim it, or hand it back). */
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

/** "Not for me" (`passed` true, with or without a reason), a reason after it, or Undo (`passed` false). */
export const FeedPassRequest = z.strictObject({
  passed: z.boolean(),
  reason: z.enum(FEED_PASS_REASONS).nullable().default(null),
});
export type FeedPassRequest = z.infer<typeof FeedPassRequest>;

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
  /**
   * The Feed, newest first, a page at a time: `?before=<next>&limit=<1..20>`. A job just booked to the
   * reading handyman leads his first page, over and above the limit.
   */
  feed: {
    path: '/v1/feed',
    anyOf: ['feed.take_part', 'feed.manage'],
    query: ['before', 'limit'],
    response: FeedView,
  },
  /** "Not for me" on a job's post, a reason after it, or Undo. The job leaves his Feed and its count. */
  feedPass: {
    path: '/v1/feed/:postId/pass',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: FeedPassRequest,
    response: FeedPostView,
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
  /**
   * The price list searched by words (`?q=`), for a material to add to extra work. Trade cost only,
   * never a customer price.
   */
  feedMaterialSearch: {
    path: '/v1/handyman/materials',
    query: ['q'],
    anyOf: ['feed.take_part', 'jobs.report_progress', 'approvals.decide'],
    response: FeedMaterialSearchView,
  },
  /**
   * He claims a paid job at Handy's price: the first eligible claim wins. A flexible job is claimed
   * with the `day` he picks for it.
   */
  feedClaim: {
    path: '/v1/feed/:postId/claim',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: z.strictObject({ day: z.iso.date().optional() }),
    response: FeedPostView,
  },
  /**
   * He offers one of his free times that starts soon to a flexible job's customer, who is asked
   * whether they want it. Nothing moves until they say yes.
   */
  feedOfferGap: {
    path: '/v1/feed/:postId/gap',
    method: 'POST',
    anyOf: ['feed.take_part'],
    body: z.strictObject({ day: z.iso.date(), slot: z.enum(DIARY_SLOTS) }),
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
  /** The jobs he has claimed, newest first. */
  feedMine: { path: '/v1/feed/mine', anyOf: ['feed.take_part'], response: FeedMineView },
} as const;

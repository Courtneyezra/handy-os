/**
 * What is happening with customers right now: `GET /v1/desk/live`. One list, newest activity first,
 * of the customer conversations still in play: new enquiries, chats the desk or a handyman is
 * having, and quotes drafted, sent, opened or accepted, with their amount. It is what Ben glances at
 * to see the business moving; what needs him is the queue's, not this list's.
 *
 * Ben sees every customer already (`desk.view_all`), so a row carries the customer's name. Never a
 * number, an address or the words of a message: a row opens the conversation or the job for those.
 */
import { z } from 'zod';

const id = z.uuid();
const at = z.iso.datetime();

/**
 * Where a customer's conversation has got to, furthest first wins:
 *
 *   new             an enquiry with no job yet, or a job not yet being scoped
 *   chatting        being scoped: no quote drafted yet
 *   quote_drafted   a price exists and has not gone to the customer
 *   quote_sent      the quote link has gone to the customer, who has not opened it
 *   quote_viewed    the customer has opened the quote and not booked
 *   accepted        the customer has accepted and booked
 */
export const LIVE_STAGES = [
  'new',
  'chatting',
  'quote_drafted',
  'quote_sent',
  'quote_viewed',
  'accepted',
] as const;
export type LiveStage = (typeof LIVE_STAGES)[number];

/** Who is answering the customer: the desk's agent, the handyman who holds the job, or Ben himself. */
export const LIVE_HOLDERS = ['desk', 'handyman', 'ben'] as const;
export type LiveHolder = (typeof LIVE_HOLDERS)[number];

export const DeskLiveRow = z.strictObject({
  conversationId: id,
  /** Null while the enquiry has no job. */
  jobId: id.nullable(),
  customerName: z.string(),
  /** The job's title; null while there is no job. */
  title: z.string().max(200).nullable(),
  stage: z.enum(LIVE_STAGES),
  /** The quote's total as the customer sees it; null until one is drafted. */
  quotePence: z.number().int().nonnegative().nullable(),
  holder: z.enum(LIVE_HOLDERS),
  /** The handyman's or Ben's name when one of them holds it; null for the desk. */
  holderName: z.string().nullable(),
  /** The latest message either way. */
  lastMessageAt: at,
  /** Who sent it: the customer, or us (the desk, the handyman or Ben). */
  lastFrom: z.enum(['customer', 'us']),
  /** The customer first wrote today (UK day): a new enquiry. */
  newToday: z.boolean(),
});
export type DeskLiveRow = z.infer<typeof DeskLiveRow>;

/** The most rows one answer carries. */
export const DESK_LIVE_LIMIT = 60;

export const DeskLiveView = z.strictObject({
  at,
  /** Newest activity first. */
  rows: z.array(DeskLiveRow).max(DESK_LIVE_LIMIT),
});
export type DeskLiveView = z.infer<typeof DeskLiveView>;

export const DESK_LIVE_ROUTES = {
  /** The live pipeline: conversations and quotes in play. It decides and sends nothing. */
  deskLive: { path: '/v1/desk/live', anyOf: ['desk.view_all'], response: DeskLiveView },
} as const;

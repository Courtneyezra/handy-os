/**
 * Ben's Messages inbox: `GET /v1/desk/messages`. Every current customer conversation in one list,
 * newest activity first: who it is with, the job in a few words, the last message and who sent it,
 * and whether the customer is waiting on us. It decides and sends nothing; a row opens the thread
 * (`deskThread`).
 *
 * Current means the conversation has a message in the last fortnight and its job is still open, or
 * it has no job yet. Handymen's and staff's own threads are not listed.
 *
 * A row carries the customer's name and the words of one message, so the route is held to the
 * capability that already reads a whole thread (`approvals.decide`). Never a number or an address.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { CHANNELS, JOB_STAGES } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();

/**
 * Who a message reads as: the customer, the desk's agent, the handyman, a member of staff (Ben), or
 * the business's own automatic messages (a booking confirmation, a reminder).
 */
export const MESSAGE_SENDERS = ['customer', 'ai', 'handyman', 'staff', 'system'] as const;
export type MessageSender = (typeof MESSAGE_SENDERS)[number];

/** Who is answering the customer: the desk's agent, the handyman who holds the job, or a person who took the thread. */
export const MESSAGE_HOLDERS = ['desk', 'handyman', 'person'] as const;
export type MessageHolder = (typeof MESSAGE_HOLDERS)[number];

/** The most of a message's words a row carries. */
export const DESK_MESSAGE_PREVIEW_CHARS = 200;

export const DeskMessagesRow = z.strictObject({
  conversationId: id,
  /** Null while the enquiry has no job. */
  jobId: id.nullable(),
  customerName: z.string(),
  /** The job's title; null while there is no job. */
  title: z.string().nullable(),
  /** The job's stage; null while there is no job: a new enquiry. */
  stage: z.enum(JOB_STAGES).nullable(),
  holder: z.enum(MESSAGE_HOLDERS),
  /** The handyman's or the person's name when one of them holds it; null for the desk. */
  holderName: z.string().nullable(),
  /** The latest message or call, either way. */
  last: z.strictObject({
    at,
    from: z.enum(MESSAGE_SENDERS),
    /** The handyman's or staff member's name; null for the customer, the agent and automatic messages. */
    fromName: z.string().nullable(),
    channel: z.enum(CHANNELS),
    /** Its first words, on one line. A call's is its transcript. */
    body: z.string().max(DESK_MESSAGE_PREVIEW_CHARS),
  }),
  /**
   * Since when the customer has waited on us: their first message with nothing sent to them after
   * it. Null when we wrote last. A message still sending, or one that failed, answers nobody.
   */
  waitingSince: at.nullable(),
});
export type DeskMessagesRow = z.infer<typeof DeskMessagesRow>;

/** The most rows one answer carries. */
export const DESK_MESSAGES_LIMIT = 100;

export const DeskMessagesView = z.strictObject({
  at,
  /** Newest activity first. */
  rows: z.array(DeskMessagesRow).max(DESK_MESSAGES_LIMIT),
});
export type DeskMessagesView = z.infer<typeof DeskMessagesView>;

export const DESK_MESSAGES_ROUTES = {
  /** Ben's Messages inbox: every current customer conversation. It decides and sends nothing. */
  deskMessages: { path: '/v1/desk/messages', anyOf: ['approvals.decide'], response: DeskMessagesView },
} as const satisfies Record<string, ApiRoute>;

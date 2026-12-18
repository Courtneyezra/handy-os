/**
 * The desk's score over real chats (HAO-952 part 2): the bench's checks counted each night over what
 * the desk actually did, and Ben's monthly marks on 30 chats, which check the model judge.
 *
 * Counts only. A day's row holds numbers, never a message or a name; Ben's marks hold a chat's id and
 * a verdict, never its words. Spread into `API_ROUTES` (./api); this file imports only types from ./api.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

const count = z.number().int().nonnegative();

/** What is counted over one day's chats. The vocabulary is closed: a new count is a new entry here. */
export const DESK_SCORE_COUNTS = [
  'chats',
  'replies_sent',
  'sends_refused',
  'quote_messages',
  'quote_before_reply',
  'quote_resent',
  'quote_backup_words',
  'notices_sent',
  'notices_repeated',
  'same_line_twice',
  'handed_over_by_refusal',
  'ai_after_staff',
  'follow_up_after_staff',
  'holding_lines',
  'holding_without_call',
  'customer_messages',
  'waits_over_30_minutes',
  'median_reply_seconds',
] as const;
export type DeskScoreCount = (typeof DESK_SCORE_COUNTS)[number];

/** One measure of the page: what is counted, over what, and whether the count is a fault. */
export interface DeskScoreMeasure {
  id: string;
  label: string;
  /** The count that is the measure's fault, or null for a figure that is not one. */
  count: DeskScoreCount;
  /** What it is a share of; null shows the count alone. */
  of: DeskScoreCount | null;
}

/** The page's measures, in order: the bench's five first, then the audit's other production counts. */
export const DESK_SCORE_MEASURES: readonly DeskScoreMeasure[] = [
  {
    id: 'reply_before_quote',
    label: 'Quote went before the reply',
    count: 'quote_before_reply',
    of: 'quote_messages',
  },
  {
    id: 'refused_per_sent',
    label: 'Replies refused, per reply sent',
    count: 'sends_refused',
    of: 'replies_sent',
  },
  {
    id: 'same_line_twice',
    label: 'Same line sent twice in a chat',
    count: 'same_line_twice',
    of: 'replies_sent',
  },
  {
    id: 'ai_after_staff',
    label: 'AI replied after staff wrote',
    count: 'ai_after_staff',
    of: 'replies_sent',
  },
  {
    id: 'call_line_true',
    label: 'Holding line with no connected call',
    count: 'holding_without_call',
    of: 'holding_lines',
  },
  { id: 'quote_resent', label: 'Quote message sent again', count: 'quote_resent', of: 'quote_messages' },
  {
    id: 'quote_backup_words',
    label: 'Quote in the fixed backup words',
    count: 'quote_backup_words',
    of: 'quote_messages',
  },
  { id: 'notices_repeated', label: 'Day notice sent again', count: 'notices_repeated', of: 'notices_sent' },
  {
    id: 'handed_over_by_refusal',
    label: 'Handed to Ben because a reply was refused',
    count: 'handed_over_by_refusal',
    of: 'chats',
  },
  {
    id: 'follow_up_after_staff',
    label: 'Quote follow-up after staff wrote',
    count: 'follow_up_after_staff',
    of: 'chats',
  },
  {
    id: 'waits_over_30_minutes',
    label: 'Customer waited over 30 minutes',
    count: 'waits_over_30_minutes',
    of: 'customer_messages',
  },
];

export const DeskScoreCounts = z.partialRecord(z.enum(DESK_SCORE_COUNTS), count);
export type DeskScoreCounts = z.infer<typeof DeskScoreCounts>;

export const DeskScoreDay = z.object({
  /** The UTC day counted, `YYYY-MM-DD`. */
  day: z.iso.date(),
  counts: DeskScoreCounts,
});
export type DeskScoreDay = z.infer<typeof DeskScoreDay>;

export const DESK_SCORE_DAYS = 14;

export const DeskScoreView = z.object({
  /** The last days counted, newest first, at most `DESK_SCORE_DAYS`. A day the job did not run has no row. */
  days: z.array(DeskScoreDay),
});
export type DeskScoreView = z.infer<typeof DeskScoreView>;

/** How many chats Ben marks in a month. */
export const CHAT_MARKS_PER_MONTH = 30;
export const CHAT_MARK_VERDICTS = ['good', 'not_good'] as const;
export type ChatMarkVerdict = (typeof CHAT_MARK_VERDICTS)[number];

export const ChatMarkRow = z.object({
  id: z.uuid(),
  /** The day of the chat's last message, `YYYY-MM-DD`: the chat itself is opened from its job. */
  day: z.iso.date(),
  jobId: z.uuid().nullable(),
  jobTitle: z.string().nullable(),
  /** Ben's verdict, or null while he has not marked it. */
  mark: z.enum(CHAT_MARK_VERDICTS).nullable(),
  /** The judge's verdict on the same chat, or null while it has not been read. */
  judge: z.enum(CHAT_MARK_VERDICTS).nullable(),
});
export type ChatMarkRow = z.infer<typeof ChatMarkRow>;

export const ChatMarksView = z.object({
  /** The month the chats were drawn for, `YYYY-MM`; null while no month has been drawn. */
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .nullable(),
  rows: z.array(ChatMarkRow),
  marked: count,
  /** Chats both Ben and the judge marked, and how many of them they marked the same. */
  compared: count,
  agreed: count,
});
export type ChatMarksView = z.infer<typeof ChatMarksView>;

export const ChatMarkEdit = z.object({
  id: z.uuid(),
  mark: z.enum(CHAT_MARK_VERDICTS),
});
export type ChatMarkEdit = z.infer<typeof ChatMarkEdit>;

export const DESK_SCORE_ROUTES = {
  /** The nightly counts over real chats, last 14 days: the founder and Ben. */
  deskScore: {
    path: '/v1/desk/score',
    anyOf: ['business.manage', 'desk.view_all'],
    response: DeskScoreView,
  },
  /** The month's 30 drawn chats with Ben's marks and the judge's. */
  deskChatMarks: {
    path: '/v1/desk/chat-marks',
    anyOf: ['business.manage', 'desk.view_all'],
    response: ChatMarksView,
  },
  /** Ben's mark on one drawn chat. */
  deskChatMarkEdit: {
    path: '/v1/desk/chat-marks',
    method: 'POST',
    anyOf: ['desk.reply'],
    body: ChatMarkEdit,
    response: ChatMarksView,
  },
} as const satisfies Record<string, ApiRoute>;

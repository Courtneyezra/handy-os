import { z } from 'zod';

/** One time a call can be had, as a call offer put it to the customer. */
export const SendLineSlot = z.object({
  startsAt: z.string().min(1),
  endsAt: z.string().min(1),
  /** The slot as the customer read it, UK time. */
  label: z.string().min(1),
});
export type SendLineSlot = z.infer<typeof SendLineSlot>;

/**
 * One of the business's fixed lines a send carries: the gas line, a call offer with the times it
 * put to the customer. The outbound gate (@handy-os/comms) keeps them with the send's words and
 * hands both back when the same send is retried, so whoever asked records what went and never what
 * it would have written the second time.
 *
 * `kind` is the sender's own vocabulary (the desk's fixed-line kinds); the gate keeps it and reads
 * nothing into it. Only what is named here is kept: anything else on a line is left behind.
 */
export const SendLine = z.object({
  kind: z.string().min(1),
  text: z.string(),
  /** The reviewed knowledge-base row the words came from, or null for the default wording. */
  kbId: z.string().nullable(),
  /** A call offer only: whether a call now was offered, and the times shown. */
  offer: z.object({ nowOffered: z.boolean(), slots: z.array(SendLineSlot) }).optional(),
});
export type SendLine = z.infer<typeof SendLine>;

export const PREFERENCE_CONFIRMATIONS = {
  call_only: "No problem, we won't call. We'll text instead. Reply STOP any time to stop all messages.",
  calls_allowed: 'No problem, calls are allowed again. Reply STOP any time to stop all messages.',
  /** The one line after a stop, then silence (the captain, 23 Oct 2026, Q15). */
  all_contact: "No problem, you won't hear from us again.",
} as const;

/**
 * The one question after a stop (ruling 271): asked once per stop, when the customer writes again
 * after it, whether they want to keep hearing from us. A clear yes to it lifts the stop.
 */
export const STOP_RESUME_QUESTION =
  'No problem. Do you want to keep hearing from us about your job? Reply YES if so.';

/** The only words a stop lets through: its one line and its one question (rulings 214 and 271). */
export const STOP_LINES: readonly string[] = [PREFERENCE_CONFIRMATIONS.all_contact, STOP_RESUME_QUESTION];

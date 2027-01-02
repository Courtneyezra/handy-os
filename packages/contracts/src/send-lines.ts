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
  /** A call offer only: whether a call now was offered, and the times a send held from before shows. */
  offer: z.object({ nowOffered: z.boolean(), slots: z.array(SendLineSlot).optional() }).optional(),
});
export type SendLine = z.infer<typeof SendLine>;

export const PREFERENCE_CONFIRMATIONS = {
  call_only: "No problem, we won't call. We'll text instead. Reply STOP any time to stop all messages.",
  calls_allowed: 'No problem, calls are allowed again. Reply STOP any time to stop all messages.',
  /** The one line after a stop, then silence (the captain, 23 Oct 2026, Q15). */
  all_contact: "No problem, you won't hear from us again.",
} as const;

/**
 * The one question after a stop (ruling 277): asked once per stop, when the customer writes again
 * after it, whether they want to keep hearing from us. A clear yes to it lifts the stop.
 */
export const STOP_RESUME_QUESTION =
  'No problem. Do you want to keep hearing from us about your job? Reply YES if so.';

/**
 * The one question on a message that may be a stop and may not ("Can you stop with the messages for
 * now, I'll be in touch"): the desk asks it once beside its reply to the rest, records no stop and
 * raises nothing for Ben (ruling 277, the captain's Q16 b as aligned 26 Oct 2026). A yes to it is a
 * stop like any other; anything else and the conversation carries on.
 */
export const UNSURE_STOP_QUESTION = 'Just to check, did you mean to stop all messages from us?';

/**
 * The refusal of quote reminders offered when we take a customer's number (PECR reg 22's soft opt-in,
 * HAO-1956): the gate puts it on the desk's first reply to each address (HAO-2015). The captain
 * approved these exact words on 1 Jan 2027. Its last two words are the reply the intake records as the
 * refusal (`isBareReminderRefusal`), so the two change together.
 */
export const REMINDER_OPT_OUT_LINE =
  "We may send you a reminder about your quote. If you'd rather we didn't, just reply NO REMINDERS.";

/**
 * The kind a send's fixed line carries when it offers the refusal of quote reminders: the record that
 * the offer went, and to which channel and address. The second quote follow-up and the day-3 reminder
 * go only where a send carrying it was delivered, or the day-3 reminder where a web form showed the
 * unticked box (`REMINDER_OPT_OUT_LABEL`, HAO-1997). The second follow-up's own words carry no
 * refusal, so only a delivered line releases it (HAO-2180).
 */
export const REMINDER_OPT_OUT_LINE_KIND = 'reminder_opt_out';

/** The note beside a quote form's Send button: what the details are used for, the reminder included. */
export const REMINDER_USE_NOTE =
  'We use what you send to reply, do the job and remind you about your quote, unless you tick the box.';

/** The label of the unticked box that offers the same refusal on the web forms. */
export const REMINDER_OPT_OUT_LABEL = "Don't send me reminders about my quote";

/** The only words a stop lets through: its one line and its one question (rulings 214 and 277). */
export const STOP_LINES: readonly string[] = [PREFERENCE_CONFIRMATIONS.all_contact, STOP_RESUME_QUESTION];

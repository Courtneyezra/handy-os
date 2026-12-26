/**
 * The hold vocabulary the Service specialist and its tools can raise (checklist 7.1, 7.2), each
 * with the fixed line the desk sends in Ben's words (desk/fixed-lines.ts), or none. Two kinds of hold:
 *
 *   fixed line        Ben's own line in his signed words (answer 205), and the item waits for him
 *                     while the desk keeps answering everything else in the conversation (answer
 *                     247: "this cannot stop the agent dead"). A complaint, a refund, a trust doubt
 *                     and asbestos (answers 21, 169). On the turn that raises one alone, the line is
 *                     the whole reply; beside new work, the line goes after the reply to that work;
 *                     on later turns the rest is answered as ever and the line is not said again
 *                     while its item is open. Gas is answered, never a stop (answer 254, which lifts
 *                     answer 179's regulated stop): gas alone gets the gas line with no composer on
 *                     that turn and nothing held; gas beside work we do gets the gas line after the
 *                     reply while the work is scoped and quoted; either way Ben is notified, not held
 *                     for (answer 240; desk/regulated-notice.ts). Regulated work with no line of its
 *                     own is held with why, and it never stops the rest of the conversation either:
 *                     nothing freezes a conversation.
 *   answer the rest   the reply still answers what it can and is silent on the held part (answer
 *                     14, and the captain's ruling of 18 Sep 2026 that the desk never promises to
 *                     come back): a turn with nothing else to answer sends nothing, and the
 *                     hold on Ben's card is the only record. A call request still carries its
 *                     line, which says what is being done, not that we will come back. A question
 *                     we have no source for, a change of details the desk cannot read back (its
 *                     new value unreadable, or no customer record bound to update; answer 253), a
 *                     customer asking for a call, money (Goal 1's), and scoping that is not
 *                     converging, which keeps being scoped so the fact it lacked can still arrive
 *                     and the desk clears its own card when it does. A date change is one of these too,
 *                     but the Scheduling specialist raises its own (server/comms-v2/scheduling),
 *                     so the desk does not raise it here as well. Anger and stress (answer 238's
 *                     third and fourth holds, read by the R13 belts in desk/lexicon.ts and the
 *                     router's own field) are held this way too: one item carrying the part of the
 *                     turn that showed it, no line, and the rest of the turn answered (open question
 *                     CF10's default, a design choice); a person's tone is what the hold is for, so
 *                     the desk says nothing of that part. Raised again while the item is open, the
 *                     open item stands for the new words and no second item is raised.
 *
 * The router's exceptions and these reasons share one type, HoldException (desk/router.ts), so a
 * held item always names a reason from one vocabulary. Each is its own held item (case-file.ts
 * `holdItem`, answer 155), released on its own: Ben's reply releases only the item he answered
 * (answer 247), and releasing one leaves every other open.
 */
import type { HeldItem, Intent, Missing } from './case-file';
import type { FixedLineKind } from './fixed-lines';
import { RE_REGULATED_NOT_GAS, regulatedMatch, regulatedNotGasMatch } from './lexicon';
import type { HoldException } from './route-types';

/** `money` only for an invoice money question the router handed to Service that the invoice row did not answer (service/customer-record.ts). */
export type ServiceHoldReason = Extract<
  HoldException,
  'complaint' | 'refund' | 'trust_doubt' | 'no_source' | 'not_converging' | 'change_of_details' | 'money'
>;

export interface ServiceHold {
  reason: ServiceHoldReason;
  match: string;
}

/**
 * The fixed line for every reason a hold can be raised for; null where the desk says nothing about
 * the held part. Those five used to carry "Let me check on ... and come straight back to you" and
 * its kin, a promise nothing in the system kept; the captain removed it (18 Sep 2026).
 */
export const FIXED_LINE_FOR: Record<HoldException, FixedLineKind | null> = {
  // The gas line; which of Ben's two regulated lines a turn gets is `regulatedLineFor`'s.
  regulated: 'gas',
  complaint: 'complaint',
  refund: 'refund',
  trust_doubt: 'trust',
  money: null,
  date_change: null,
  date_unconfirmed: null,
  callback: 'callback_to_ben',
  // Answer 238's anger and stress: held for a person's tone, so no line of the desk's is right for them.
  anger: null,
  stress: null,
  no_source: null,
  not_converging: null,
  // Read back to the customer and written on their yes (answer 253): a change that is still held has no line to say.
  change_of_details: null,
};

/**
 * Ben's line for a regulated turn: the gas line when the turn is positively gas and names no
 * asbestos, the asbestos line when it names asbestos and no gas work (answer 169: only gas and
 * asbestos are out of scope). Null when neither is true: a turn naming both, or one the router
 * flagged that no pattern recognises, would hear the wrong work and the wrong trade from either.
 */
export function regulatedLineFor(body: string): Extract<FixedLineKind, 'gas' | 'asbestos'> | null {
  const asbestos = regulatedNotGasMatch(body);
  const gas = regulatedMatch(body.replace(new RegExp(RE_REGULATED_NOT_GAS.source, 'gi'), ' '));
  if (asbestos) return gas ? null : 'asbestos';
  return gas ? 'gas' : null;
}

/** True when the words name gas work, whatever else they name beside it. */
export function namesGasWork(words: string): boolean {
  return regulatedMatch(words.replace(new RegExp(RE_REGULATED_NOT_GAS.source, 'gi'), ' ')) !== null;
}

/** True when the words name asbestos. "Not asbestos" counts: nobody can tell that by looking. */
export function namesAsbestos(words: string): boolean {
  return regulatedNotGasMatch(words) !== null;
}

export function regulatedWithoutLine(reason: HoldException | null, body: string): string | null {
  if (reason !== 'regulated') return null;
  const line = regulatedLineFor(body);
  if (line === 'gas' || line === 'asbestos') return null;
  const notGas = regulatedNotGasMatch(body);
  if (notGas)
    return `nothing sent: the turn names both "${notGas}" and gas work, and neither line alone would be true of it`;
  return 'nothing sent: the turn is regulated but not identified as gas or asbestos, so neither line would be true; no line is approved for it';
}

/**
 * Reasons whose fixed line goes in place of the composer's reply on the turn they are raised (answers
 * 21, 169). None stops the conversation: a complaint, a refund, a trust doubt or asbestos holds its
 * item while the rest is answered (answer 247), and gas holds nothing (answer 254).
 */
export const FIXED_LINE_ONLY: ReadonlySet<HoldException> = new Set<HoldException>([
  'complaint',
  'refund',
  'trust_doubt',
  'regulated',
]);

/** Why the desk holds a `gas_line_not_sent` item when the reply that was to carry the gas line did not go (desk.ts `settleAfterLine`): nothing else is held for gas. */
export const GAS_LINE_NOT_SENT = 'the gas line has not gone to the customer';

/**
 * What a complaint, refund or trust-doubt hold says when the same message also asked for new work
 * (answer 139, "Carry on quoting"; the page's `§escalation` tier one: "New work in the same message
 * carries on"). Ben's line goes after the composed reply to that work, the work is scoped and quoted,
 * and the item waits for Ben while the rest of the conversation carries on (answer 247).
 */
export const COMPLAINT_WITH_NEW_WORK = 'the same message asks for new work';

/** The reason a complaint-family hold beside new work is raised with. */
export function complaintWithNewWorkReason(exception: HoldException, asked: string, work: string): string {
  return `${exception}: ${asked}; ${COMPLAINT_WITH_NEW_WORK} (${work}), so Ben's line goes after the reply and that work is scoped and quoted; the ${exception === 'trust_doubt' ? 'trust doubt' : exception} is Ben's`;
}

/**
 * The intents the desk answers beside Ben's complaint, refund or trust line in the same message (answer
 * 247: "the desk keeps handling everything else in the conversation (questions, the quote, booking,
 * dates)"). Not a quote request, which is new work's case (`COMPLAINT_WITH_NEW_WORK`), and not
 * aftercare, which is the complaint itself.
 */
export const ANSWERED_BESIDE_BENS_LINE: ReadonlySet<Intent> = new Set<Intent>([
  'after_quote',
  'chasing_quote',
  'accepting_in_chat',
  'booking',
  'changing_booked_date',
  'paying',
  'job_in_progress',
  'general_question',
  'change_of_details',
  'asking_for_call',
]);

/** The reason a complaint-family hold beside another question is raised with. */
export function complaintWithRestReason(exception: HoldException, asked: string): string {
  return `${exception}: ${asked}; the same message asks something else, so Ben's line goes after the reply to that; the ${exception === 'trust_doubt' ? 'trust doubt' : exception} is Ben's`;
}

/** Noted on the item when the reply that was to carry Ben's line did not go (desk.ts `settleAfterLine`). */
export const BEN_LINE_NOT_SENT = "Ben's line has not gone to the customer";

/** Noted on an open complaint, refund or trust-doubt item when the customer raises it again: his line is not said twice (answer 247). */
export const RAISED_AGAIN = 'raised again';

/**
 * The item a card leads with among the open ones: the first of Ben's fixed-line items (a complaint, a
 * refund, a trust doubt: the gravest thing on his card, though it stops nothing), else none, and the
 * caller takes the oldest.
 */
export function leadItemOf<T extends { exception: HoldException | null; reason: string }>(
  held: readonly T[],
): T | undefined {
  return held.find(
    (i) => i.exception === 'complaint' || i.exception === 'refund' || i.exception === 'trust_doubt',
  );
}

/** Reasons the reply still answers the rest for, carrying the reason's fixed line where it has one. */
export const ANSWER_THE_REST: ReadonlySet<HoldException> = new Set<HoldException>([
  'money',
  'callback',
  'no_source',
  'change_of_details',
  'not_converging',
  'anger',
  'stress',
]);

/** Answer 238's two sentiment holds: the item stands for the part of the turn that showed it, and a second showing while it is open joins that item (`desk.ts`). */
export const SENTIMENT_HOLDS: ReadonlySet<HoldException> = new Set<HoldException>(['anger', 'stress']);

/** How a card the convergence check raised opens (`${reason}: ${why}`), so the desk can restate or clear its own card. */
export const NOT_CONVERGING_CARD = 'not_converging:';

/**
 * How a quote chase's card opens (X38), so a person chasing twice restates the one card on Ben's
 * "Needs you" list rather than raising a second, and the quote going out clears it by name.
 */
export const QUOTE_CHASE_CARD = 'quote_chase:';
/** How the card for a postcode that arrived after the quote went out opens (answer 175; the page's `§nets` R11): the sent quote is never changed by the desk. */
export const POSTCODE_AFTER_SEND_CARD = 'postcode_after_send:';

/** How the card for an unconfirmed call job opens once the customer was asked about it once and has not confirmed it (answers 186, 201; scoping-tools.ts `callJobCard`): no quote drafts, and the desk never asks again. */
export const CALL_JOB_CARD = 'call_job_unconfirmed:';

/** How the card for a turn that is not from a customer opens, so the sender's later messages note onto that one card (desk.ts). */
export const NOT_A_CUSTOMER_CARD = 'not_a_customer:';

/** A not-a-customer listing: nothing on it waits on Ben for a customer, so it never holds a customer's turn, and it is never chased. */
export function isNotACustomerListing(item: HeldItem): boolean {
  return item.reason.startsWith(NOT_A_CUSTOMER_CARD);
}

/** The items held on the customer's own turns: every open item but a not-a-customer listing. */
export function customerItems(file: { held: HeldItem[] }): HeldItem[] {
  return file.held.filter((i) => !isNotACustomerListing(i));
}

/** How a missed-call reminder's reason opens, so Ben's list, the chase and a later call read the one standing item. */
export const MISSED_CALL_REMINDER = 'missed call:';

/** The reminder a missed call raises: Ben's task to ring them, not a part of the conversation the desk could not answer (answer 155). */
export function isMissedCallReminder(item: HeldItem): boolean {
  return item.reason.startsWith(MISSED_CALL_REMINDER);
}

/**
 * How the item opens that Ben's own call raises when its transcript has not come in time to say
 * whether the call captured intent, so no "as discussed" message went (the page's `§nets` R9;
 * channels/channel-desk.ts `benCallsUnread`). The clock raises it once per call.
 */
export const BEN_CALL_UNREAD = 'ben call unread:';

/** The item Ben's call raised when its transcript never came in time: his task, not a part of the conversation the desk could not answer. */
export function isBenCallUnread(item: Pick<HeldItem, 'reason'>): boolean {
  return item.reason.startsWith(BEN_CALL_UNREAD);
}

/** How the item opens that says part of Ben's record of his call was not kept (channels/channel-desk.ts, `§nets` R9). */
export const CALL_RECORD_NOT_KEPT = 'call record not kept:';

/** The item raised when part of Ben's record of his call was not kept: his task, not a part of the conversation. */
export function isCallRecordNotKept(item: Pick<HeldItem, 'reason'>): boolean {
  return item.reason.startsWith(CALL_RECORD_NOT_KEPT);
}

/**
 * How the item opens that an answered call they made to us raises when its transcript could not be
 * read for a row of the outcome table, so no follow-up was decided and Ben follows the call up
 * himself (channels/channel-desk.ts `answeredCall`). Raised once per call.
 */
export const CALL_UNREAD = 'call unread:';

/** The item an answered call they made raised when it could not be read: Ben's task, not a part of the conversation. */
export function isCallUnread(item: Pick<HeldItem, 'reason'>): boolean {
  return item.reason.startsWith(CALL_UNREAD);
}

/** Ben's own items about a call, which hold nothing the customer asked. */
export function isBenCallItem(item: Pick<HeldItem, 'reason'>): boolean {
  return isBenCallUnread(item) || isCallRecordNotKept(item) || isCallUnread(item);
}

/** The customer items that hold part of the conversation: every one but a missed-call reminder and Ben's items about his own call, which hold nothing the customer asked. */
export function conversationItems(file: { held: HeldItem[] }): HeldItem[] {
  return customerItems(file).filter((i) => !isMissedCallReminder(i) && !isBenCallItem(i));
}

/**
 * Every kind of held item the desk raises: the hold vocabulary above, and the desk's own reasons
 * that no router exception names.
 */
export type HeldKind =
  | HoldException
  | 'draft_failed'
  | 'stale_quote'
  | 'quote_chase'
  | 'acceptance_in_chat'
  | 'reissue_unannounced'
  | 'reissue_not_told'
  | 'postcode_after_send'
  | 'gas_line_not_sent'
  | 'opt_out'
  | 'router_failed'
  | 'router_escalation'
  | 'composer_failed'
  | 'guards_refused'
  | 'reply_not_rendered'
  | 'send_refused'
  | 'window_shut'
  | 'no_channel'
  | 'third_subject'
  | 'no_lane'
  | 'not_routed'
  | 'cannot_book'
  | 'not_a_customer'
  | 'missed_call'
  | 'call_job_unconfirmed'
  | 'ben_call_unread'
  | 'call_record_not_kept'
  | 'call_unread'
  | 'bridge_unreported'
  | 'call_slots_unread'
  | 'booked_call_unrung'
  | 'lead_flag'
  | 'lead_escalation'
  | 'lead_turn_failed'
  | 'not_serviceable_proposed'
  | 'send_proposed'
  | 'quote_response'
  | 'tree_work_priced_by_hand'
  | 'ready_to_quote';

/**
 * What would have answered each kind of held item (answer 165, the page's "The flag record"). A
 * tool, a knowledge row or a lane where one would; `rule` and the ruling where the item is Ben's by
 * a ruling rather than for want of a tool. The one table, so a ruling on how those are named
 * changes it here and nowhere else. A raise site may name the row or tool more exactly
 * (`missingFor`'s `detail`): a question with no source names the subject no reviewed row covers.
 */
export const MISSING_FOR: Record<HeldKind, Missing> = {
  regulated: { kind: 'rule', name: "answers 21, 169: gas and asbestos work is Ben's" },
  complaint: { kind: 'rule', name: "answers 21, 179: a complaint is Ben's" },
  refund: { kind: 'rule', name: "answers 21, 179: a refund is Ben's" },
  trust_doubt: { kind: 'rule', name: "answers 21, 179: a trust doubt is Ben's" },
  anger: { kind: 'rule', name: "answer 238: anger is Ben's, for a person's tone" },
  stress: { kind: 'rule', name: "answer 238: stress is Ben's, for a person's tone" },
  money: { kind: 'row', name: 'a live quote line or invoice row for the amount asked about' },
  date_change: { kind: 'rule', name: "answers 21, 156: a change to a booked date is Ben's" },
  date_unconfirmed: { kind: 'tool', name: 'the diary read (availability now)' },
  callback: { kind: 'rule', name: "answer 143: a callback goes on Ben's list" },
  no_source: { kind: 'row', name: 'a reviewed knowledge row for the question' },
  not_converging: { kind: 'lane', name: 'scoping: the fact the file still lacks' },
  change_of_details: {
    kind: 'rule',
    name: 'answer 253: a change of details is read back to the customer and written on their yes, and this one could not be',
  },
  draft_failed: { kind: 'tool', name: 'draft_quote' },
  stale_quote: { kind: 'rule', name: 'answer 153: an expired quote is reissued only when asked, once' },
  quote_chase: {
    kind: 'rule',
    name: 'X38: a chase the desk may say nothing about truthfully goes to Ben\'s "Needs you" list',
  },
  acceptance_in_chat: { kind: 'rule', name: 'Contract 2 (original): acceptance stays on the quote page' },
  reissue_unannounced: {
    kind: 'tool',
    name: 'record_reissue: the reissue the thread never recorded telling them',
  },
  reissue_not_told: { kind: 'tool', name: 'the reply carrying the reissued price' },
  postcode_after_send: {
    kind: 'rule',
    name: 'answer 175: a postcode arriving after the quote went out is written into it by Ben, never silently by the desk',
  },
  gas_line_not_sent: { kind: 'tool', name: 'the reply carrying the gas line' },
  opt_out: { kind: 'rule', name: 'answers 131 to 133, 179: stop, and flag it to Ben' },
  router_failed: {
    kind: 'rule',
    name: 'answer 170: the desk could not read the turn - its fallback route failed too, or the failed reading named an exception nothing in code re-read (answer 212) - so the turn holds silently with a page',
  },
  router_escalation: {
    kind: 'rule',
    name: "PRD requirement 2: low confidence, a complaint, safety or legal content and urgency are Ben's before any reply beyond an acknowledgement",
  },
  composer_failed: { kind: 'rule', name: 'answer 170: a composer failure holds silently' },
  guards_refused: { kind: 'rule', name: 'answer 185: a refused reply is a flagged item' },
  reply_not_rendered: { kind: 'rule', name: 'answer 160: the reply stayed over its length' },
  send_refused: { kind: 'rule', name: 'Contract 5: the sender refused the reply' },
  window_shut: { kind: 'row', name: 'an approved template true for the thread (answers 34, 58)' },
  no_channel: { kind: 'rule', name: 'Contract 5: no channel the customer can be answered on' },
  third_subject: { kind: 'lane', name: 'a third lane: a turn routes at most two (X31)' },
  no_lane: { kind: 'lane', name: 'no lane' },
  not_routed: {
    kind: 'lane',
    name: 'the lane the job in hand is with: the turn shifted to another subject and both lanes were taken or none was routed, so the job half was not answered (R12; X31)',
  },
  cannot_book: {
    kind: 'rule',
    name: "answer 144: the quote's picker shows no dates, so nothing can be booked and nothing is said about timing",
  },
  not_a_customer: {
    kind: 'rule',
    name: 'answer 147: suppliers and wrong numbers are out of scope, so nothing is sent and the turn is listed for Ben',
  },
  missed_call: {
    kind: 'rule',
    name: "answers 143, 162: a missed call goes on Ben's list until it is rung or cancelled",
  },
  call_job_unconfirmed: {
    kind: 'rule',
    name: 'answer 186: a job from a call alone waits for the conversation to confirm it',
  },
  ben_call_unread: {
    kind: 'tool',
    name: "R9: the call's transcript, which alone says whether Ben's call captured intent",
  },
  call_record_not_kept: {
    kind: 'tool',
    name: 'R9: the call record, which keeps the summary and the action points in the thread',
  },
  call_unread: {
    kind: 'tool',
    name: 'the call reader: which row of the outcome table the call was, which alone decides the follow-up',
  },
  // The bridged call's retry and fallbacks (bridge/bridge-follow-up.ts; answer 250, plan item C5).
  bridge_unreported: {
    kind: 'tool',
    name: "Twilio's status callbacks on the bridge, which alone say how the call to Ben ended",
  },
  call_slots_unread: {
    kind: 'tool',
    name: 'next_call_slots: the next three free call slots, which the pick-a-time message numbers',
  },
  booked_call_unrung: {
    kind: 'tool',
    name: 'the call bridge at the booked slot, which alone rings Ben at the time the customer picked',
  },
  // The lead agent's own items (WP3): what it put on Ben's list without stopping the conversation.
  lead_flag: {
    kind: 'rule',
    name: "PRD.md requirement 10: what the lead agent cannot answer goes on Ben's list",
  },
  lead_escalation: {
    kind: 'rule',
    name: "the owner's approved plan: complaints, legal threats, refunds and money, abuse, a child and doubtful identity are Ben's",
  },
  lead_turn_failed: { kind: 'tool', name: "the lead agent's turn loop, which did not finish the turn" },
  not_serviceable_proposed: {
    kind: 'rule',
    name: 'PRD.md section 8: closing a case as not serviceable is at approve level, so Ben approves it',
  },
  send_proposed: {
    kind: 'rule',
    name: 'PRD.md section 8: the autonomy ladder has this send at approve level, so Ben approves it before it goes',
  },
  tree_work_priced_by_hand: {
    kind: 'rule',
    name: "docs/desk-rulebook.md K9: tree work is not priced by the price card; Ben prices it by hand and assigns the tree team until tree scoping is in the new build's scoping skill",
  },
  ready_to_quote: { kind: 'lane', name: 'the quote agent (WP5), which drafts a case that passed the gate' },
  quote_response: {
    kind: 'rule',
    name: "PRD.md requirement 20: lines are accepted on the quote page, so a response in chat is Ben's to follow up",
  },
};

/** What would have answered an item of this kind; `detail` names the row, tool or lane more exactly where the raise site knows it. */
export function missingFor(kind: HeldKind, detail?: string | null): Missing {
  const base = MISSING_FOR[kind];
  const d = detail?.trim();
  return d ? { kind: base.kind, name: `${base.name}: ${d}` } : base;
}

const HELD_KINDS = Object.keys(MISSING_FOR) as HeldKind[];

/**
 * Which kind an open item was raised as, read back from what it records rather than from its free
 * text: `missing` is written from the one table above, with or without the raise site's detail, so
 * it is the only field on an item that always names the kind. Null for an item raised before that
 * table, or by a raise site outside it.
 *
 * The chase reads it so Ben is told what the card really is rather than "a held item"
 * (`§escalation` "Chasing the human"; `§case study` I; answer 177).
 */
export function heldKindOf(item: Pick<HeldItem, 'exception' | 'missing'>): HeldKind | null {
  for (const kind of HELD_KINDS) {
    const base = MISSING_FOR[kind];
    if (item.missing.kind !== base.kind) continue;
    if (item.missing.name === base.name || item.missing.name.startsWith(`${base.name}: `)) return kind;
  }
  return item.exception ?? null;
}

/**
 * What a chase to Ben or the owner calls each kind of item: the card's real reason in the desk's
 * own words, never the item's free-text reason or what was asked - those carry the customer's
 * words, and a change of details carries their new email or address, which never goes in an
 * approver's template (chase.ts `topicOf`, the masked record).
 */
export const CHASE_TOPIC_FOR: Record<HeldKind, string> = {
  regulated: 'gas or asbestos work',
  complaint: 'a complaint',
  refund: 'a refund',
  trust_doubt: 'a doubt about us',
  anger: 'an angry customer',
  stress: 'a customer under stress',
  money: 'a money question beyond the quote',
  date_change: 'a change to a booked date',
  date_unconfirmed: 'a date we could not confirm',
  callback: 'a call back they asked for',
  no_source: 'a question we have no reviewed answer for',
  not_converging: 'scoping that is not converging',
  change_of_details: 'a change to their details',
  draft_failed: 'a quote to build: the draft failed',
  stale_quote: 'an expired quote',
  quote_chase: 'a quote chase, with the quote still with you',
  acceptance_in_chat: 'a quote accepted in chat',
  reissue_unannounced: 'a reissued quote they were never told about',
  reissue_not_told: 'a reissued price that did not reach them',
  postcode_after_send: 'a postcode that arrived after their quote went out',
  gas_line_not_sent: 'a gas item they were never told about',
  opt_out: 'a customer who may have asked us to stop',
  router_failed: 'a turn the desk could not read',
  router_escalation: 'a message the router sent to you first',
  composer_failed: 'a turn the desk could not answer',
  guards_refused: 'a reply the guards refused',
  reply_not_rendered: 'a reply that stayed too long to send',
  send_refused: 'a reply the sender refused',
  window_shut: 'a shut window with no template that is true',
  no_channel: 'no channel we can answer them on',
  third_subject: 'a third subject no lane took',
  no_lane: 'a subject no lane covers',
  not_routed: 'the job we were scoping, left unanswered on this message',
  cannot_book: 'cannot book: the picker shows no dates',
  not_a_customer: 'a listing that is not a customer',
  missed_call: 'a missed call to return',
  call_job_unconfirmed: 'a job from a call waiting for the customer to confirm it',
  ben_call_unread: 'a call you made with no message after it',
  call_record_not_kept: 'a call you made whose record was not all kept',
  call_unread: 'a call they made that could not be read, with no follow-up after it',
  bridge_unreported: 'a bridged call whose end was never reported',
  call_slots_unread: 'a pick-a-time message sent without the three call slots',
  booked_call_unrung: 'a call they booked for a slot that was not rung',
  lead_flag: 'something the desk put on your list',
  lead_escalation: 'a matter the desk handed to you',
  lead_turn_failed: 'a turn the desk could not finish',
  not_serviceable_proposed: 'a case the desk proposes closing as work we do not do',
  send_proposed: 'a reply the desk wrote that waits for your approval',
  quote_response: 'what a customer said in chat about their quote',
  tree_work_priced_by_hand: 'tree work waiting for your price',
  ready_to_quote: 'a case ready to quote',
};

/**
 * What the desk tells a customer whose enquiry is tree work, once, instead of a price on its way:
 * no figure, no time, and no promise beyond a person looking at the photos.
 */
export const TREE_WORK_LINE =
  'Our tree team will look at your photos and a price follows. Nothing else is needed from you for now.';

/** The same, to a tenant whose landlord pays for the repair: the price goes to the landlord, not to them. */
export const TREE_WORK_LANDLORD_LINE =
  'Our tree team will look at the photos and send the price to your landlord. Nothing else is needed from you for now.';

/** The landlord line for a tenant who is still asked for their days, so it does not say nothing else is needed. */
export const TREE_WORK_LANDLORD_DAYS_LINE =
  'Our tree team will look at the photos and send the price to your landlord.';

/** A tenant of several homes who has not yet shown which one needs the tree work: the payer is not known until they do. */
export const TREE_WORK_WHICH_HOME_LINE =
  'Which of your homes is the tree at? Please send the full address, so our tree team can look at the photos for the right one.';

/** What either line says in every wording, to read back from the outbound record whether the notice went. */
export const TREE_NOTICE = /our tree team will look at/i;

/** How a priced quote's held item opens when Ben priced it and the delivery did not go (quoting/deliver-quote.ts). */
export const priceHold = (slug: string) => `quote ${slug} priced;`;
const PRICED_QUOTE_HOLD = /^quote \S+ priced;/;

/** The kinds of held item that are about money or a quote. */
const MONEY_OR_QUOTE: readonly HeldKind[] = [
  'money',
  'draft_failed',
  'stale_quote',
  'quote_chase',
  'acceptance_in_chat',
  'reissue_unannounced',
  'reissue_not_told',
];

/**
 * Whether a held item is about money or a quote, read from what the item records: a money
 * exception, a quote kind's missing entry (`MISSING_FOR`, with or without a raise site's detail), or
 * a priced quote that did not go. Only such an item stops a requested reissue (X19, answer 155);
 * any other held item stands on its own and the reissue goes ahead beside it.
 */
export function isMoneyOrQuoteItem(item: Pick<HeldItem, 'exception' | 'missing' | 'reason'>): boolean {
  if (item.exception === 'money' || PRICED_QUOTE_HOLD.test(item.reason)) return true;
  return MONEY_OR_QUOTE.some((k) => {
    const base = MISSING_FOR[k];
    return (
      item.missing.kind === base.kind &&
      (item.missing.name === base.name || item.missing.name.startsWith(`${base.name}: `))
    );
  });
}

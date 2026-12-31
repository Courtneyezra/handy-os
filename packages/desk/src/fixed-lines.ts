/**
 * The fixed lines: the few sentences the desk sends in Ben's words rather than the composer's.
 *
 * Five are Ben's own lines for what the desk does not take on or answer itself (behaviour.md answers
 * 21, 89, 169): gas, asbestos, a complaint, a refund, a trust doubt. Their reviewed wording lives in the
 * knowledge base (ported/knowledge-base.ts getFixedLine, reviewed rows only) and goes out exactly as
 * Ben signed it, dashes and all (answer 205): no worker rewrites a sentence he approved, and the
 * guards do not police his words. The defaults here stand in dry run until Ben has reviewed one; live,
 * the sender refuses a default for those five, so only words from his rows reach a customer. The gas,
 * complaint, refund and trust defaults follow answer 89, with the plain voice owned by the product
 * guide's message rules (../../../docs/desk-rulebook.md#notification-and-message-tone); the asbestos default follows
 * the gas referral (A2). The Goal 1 lines below them implement the checklist and send live:
 * dates come with the quote (2.6), the invitation to move to
 * WhatsApp, and `first_contact_ack`, Goal 4's: the quote delivery carries it where the acknowledgement a
 * web-form enquiry was owed held for Ben and never went, so the first message that ever reaches
 * them names us and the enquiry it follows rather than being a bare link (`quoting/quoting-door.ts`).
 *
 * A line never freezes the conversation (answer 247): only the item it answers waits for Ben, and the
 * desk keeps answering everything else. The one whole-conversation stop left here is gas or asbestos
 * alone (answer 179), which answer 254 lifts in its own change.
 *
 * No line of the DESK's own promises to come back to the customer (the captain's ruling, 18 Sep 2026:
 * "remove that line entirely"). That ruling governs what the desk writes, not Ben's signed lines: his
 * complaint, refund and trust lines end "come back to you", and they stand as he wrote them (answer
 * 205), in the business's "we" (answer 269). Where the desk cannot answer something (money, a date change, a question we have
 * no source for, scoping that is not converging, a reply that could not be written) that part is
 * held for Ben and the desk says nothing about it: the item is on his card, and the customer hears
 * only what the reply can answer, or nothing (service/hold-reasons.ts `FIXED_LINE_FOR`, desk.ts).
 *
 * `lead_time` is the general lead-time line in Ben's approved words (answer 140), which the Scheduling
 * specialist gives only where the diary's historical figure stands behind it and never beside a picker
 * showing no date (server/comms-v2/scheduling, answers 144 and 171).
 *
 * Goal 6 (server/comms-v2/service) adds the Service specialist's line for a customer asking for a
 * call (checklist 7.2), the checklist's own wording, sent live; the knowledge base is not read for it.
 * A change of details has no fixed line: it is read back and answered in the desk's own words with
 * the customer's value in them (answer 253; service/detail-change.ts `readBackLine`, `updatedLine`,
 * `leftLine`), which is why a `FixedLine` may also be a `read_back` or a `details_answer`.
 *
 * Every line speaks for the business as "we" (answer 269, superseding Ben's first person of answer
 * 89): none names Ben, the office or the team in the third person, and none says "I". No fixed line
 * carries a "Thanks / Ben" sign-off (the captain, 26 Oct 2026, superseding answers 89 and 190
 * for fixed lines); the short lines are woven into a reply. What
 * the composer signs off itself is answer 190's rule, in `composer.ts`: a reply that closes
 * something, and nothing in the back-and-forth between. `first_contact_ack` introduces the business ("this is Handy Services").
 *
 * One line says what arrived and when, from the turns themselves, so no model is needed to write
 * it: a thanks for media that arrived well before the turn being answered says it is late and goes
 * after the reply to what the customer has just said (`lateMediaAckLine`).
 */
import { REMINDER_OPT_OUT_LINE, type QuoteFollowUpLine } from '@handy-os/contracts';
import type { TurnMedia } from './case-file';

export type FixedLineKind =
  | 'gas'
  | 'asbestos'
  | 'complaint'
  | 'refund'
  | 'trust'
  | 'dates_with_quote'
  | 'move_to_whatsapp'
  | 'first_contact_ack'
  | 'callback_to_ben'
  | 'late_media_ack'
  | 'voice_note_unavailable'
  | 'customer_media_unavailable'
  | 'lead_time'
  | 'missed_call'
  | 'bridge_ben_missed'
  | 'bridge_customer_missed'
  | 'escalation_ack'
  | 'which_job'
  | 'discount'
  | 'greeting'
  | 'greeting_follow_up';

export const DEFAULT_FIXED_LINES: Record<FixedLineKind, string> = {
  voice_note_unavailable: "We can't listen to voice notes here. Can you type it out for us?",
  customer_media_unavailable: "We couldn't open that. Can you send it again or type it out?",
  gas: "We don't do gas work. You'll need a Gas Safe registered engineer for this.",
  asbestos: "We don't do asbestos work. You'll need an asbestos specialist for this.",
  complaint: "We're sorry to hear that. We're looking at it.",
  refund: "Understood. We're looking at the job and the payment.",
  trust: "Fair question. We're looking at it.",
  dates_with_quote: 'Dates come with your quote.',
  move_to_whatsapp: "You can WhatsApp us on this number too, if that's easier.",
  first_contact_ack: 'Hi, this is Handy Services.',
  callback_to_ben: "No problem, we'll give you a call back.",
  late_media_ack: 'Thanks for what you sent earlier, sorry for the slow reply.',
  lead_time: "We're usually able to get to you within a few days, depending on the job and where you are.",
  // The missed-call text's own stem (channels/missed-call.ts fills the name and the job), until an
  // admin has reviewed the `MISSED_CALL_LINE_ID` row. It speaks as "we" and promises no call back and
  // no time (rulebook X7, C8); Ben's call-back item after 2 working hours is what keeps the follow-up.
  // It is the any-admin class, so it never waits on Ben.
  missed_call:
    "Handy Services here. Sorry we missed your call just now. Reply here with what needs doing and we'll take it from there.",
  // The two lines after a bridged call that did not connect (bridge/bridge-follow-up.ts; the
  // captain's answer 250, 28 Sep 2026): Ben missed the ring and the one retry, so the customer is
  // told he is on a job and picks a time; Ben answered and the customer did not, so they are asked
  // when suits, or to send photos. His ruling says "Ben is on a job"; the desk speaks as "we" (the
  // rule above, answer 269: no line names him in the third person), so the default says it as
  // "we're on a job", which tells the customer the same thing. No promise to ring and no timing
  // word (rulebook X7): never "within the hour" or "shortly". Any-admin class, the default going until a row is reviewed
  // (`BRIDGE_BEN_MISSED_LINE_ID`, `BRIDGE_CUSTOMER_MISSED_LINE_ID`).
  bridge_ben_missed:
    "Handy Services here. Sorry, we're on a job at the moment and couldn't pick up. Reply here with what needs doing, or send us a few photos, and we'll take it from there.",
  bridge_customer_missed:
    "Handy Services here. We tried to give you a ring just now. Reply here with what needs doing, or send us a few photos or a quick video of the job and we'll get it priced up.",
  // The one reply a message the case router sent to Ben first gets (PRD requirement 2; WP1): an
  // acknowledgement and nothing beyond it. No timing word, no promise of a visit, and no promise to
  // come back (the captain's ruling, 18 Sep 2026): Ben's card is what keeps it.
  escalation_ack: "Thanks, we've got your message and we're looking at it now.",
  // The one question the case router asks when a message could belong to more than one open case
  // and the words do not say which (WP1's still-ambiguous rule). A fixed line, so no model writes it.
  which_job: 'Which job is this about?',
  // A discount ask (answer 277, the captain: discount haggling "doesnt need to go to ben"): the
  // price holds, no figure and no discount is ever offered. A fixed line, so no model can soften it
  // into a deal. It names no Flex or Relax dates, which an instant page does not show (the founder,
  // 26 Nov 2026); where the lead agent runs it answers the haggle itself from her own page instead.
  discount:
    "We can't change the price, sorry. Any saving on offer, like paying in full, is on your quote link.",
  // The answer to a greeting and nothing else (the composer's own rule, `composer.ts`). The case
  // router sends it as the whole reply to a first contact that says only hello, so no model
  // writes it and no case is opened for a turn with nothing in it.
  greeting: 'Hi, how can we help?',
  // The one follow-up when that greeting has had no answer for two hours (ruling 281; the wording
  // is Firstmate's, in the "we" voice, with no emoji). Free text on WhatsApp, never a template.
  greeting_follow_up: 'Hi, just checking in. What can we help you with?',
};

/** How every which-job question starts, named or plain: what tells it apart from the router's other lines. */
export const WHICH_JOB_QUESTION_START = 'Which job is this about';

/**
 * The which-job question naming the customer's live jobs, so they can answer in a word (ruling
 * 277, the captain: a message that "doesn't say which job it's about" need not go to Ben):
 * "Which job is this about: replace kitchen tap, or replace two fence panels?". A job with no
 * usable name (none, a placeholder, or one too long for a question), or two the same, and the plain
 * question stands.
 */
export function whichJobLine(names: readonly (string | null | undefined)[]): string {
  const shown = names.map((name) => {
    const words = name?.trim().replace(/[\s.?!,;:]+$/, '') ?? '';
    return words && words.length <= 50 ? words.charAt(0).toLowerCase() + words.slice(1) : null;
  });
  // A job still called by its placeholder ("New enquiry"), or two called the same, tells the customer nothing.
  const usable = shown.every((name) => name && !/^new enquiry$/i.test(name));
  if (shown.length < 2 || !usable || new Set(shown.map((name) => name?.toLowerCase())).size < shown.length)
    return DEFAULT_FIXED_LINES.which_job;
  return `Which job is this about: ${shown.slice(0, -1).join(', ')}, or ${shown.at(-1)}?`;
}

/** The five whose words are Ben's to review; a default for one of these sends in dry run only. The other kinds are Goal 1 wording and send live. */
export const KB_BACKED: ReadonlySet<FixedLine['kind']> = new Set<FixedLine['kind']>([
  'gas',
  'asbestos',
  'complaint',
  'refund',
  'trust',
]);

export type KbFixedLineKind =
  | 'gas'
  | 'asbestos'
  | 'complaint'
  | 'refund'
  | 'trust'
  | 'missed_call'
  | 'bridge_ben_missed'
  | 'bridge_customer_missed';

/** The knowledge-base row the missed-call wording is read from (server/spine/knowledge-base-seed.ts seeds it unreviewed). */
export const MISSED_CALL_LINE_ID = 'fixed-line-missed-call';

/** The knowledge-base rows the two bridge fallback lines are read from (seeded unreviewed by server/spine/knowledge-base-seed.ts). */
export const BRIDGE_BEN_MISSED_LINE_ID = 'fixed-line-bridge-ben-missed';
export const BRIDGE_CUSTOMER_MISSED_LINE_ID = 'fixed-line-bridge-customer-missed';

/** The row each any-admin fixed line is read from; the five Ben-backed kinds are `FIXED_LINE_IDS` in the knowledge base itself. */
export const ANY_ADMIN_LINE_IDS: Record<
  'missed_call' | 'bridge_ben_missed' | 'bridge_customer_missed',
  string
> = {
  missed_call: MISSED_CALL_LINE_ID,
  bridge_ben_missed: BRIDGE_BEN_MISSED_LINE_ID,
  bridge_customer_missed: BRIDGE_CUSTOMER_MISSED_LINE_ID,
};

/**
 * The knowledge-base row of the polite no for a sales pitch (the page's `§kb-where` "The polite no
 * for sales": "His words, saved as a reviewed row for Ben to send by hand"; answers 135, 149). Not
 * a fixed line of the desk's: no `FixedLineKind` names it, the desk never sends it and there is no
 * default for it. Only Ben sends it, by hand from the sales list (api/polite-no.ts), and only as
 * the reviewed row; with no reviewed row the send is refused, never improvised.
 */
export const SALES_POLITE_NO_ID = 'fixed-line-sales-polite-no';

/**
 * The seed of that row, in his own words (answer 135), for server/spine/knowledge-base-seed.ts and
 * the sandbox fixture to insert unreviewed. A seed, not a fallback: nothing reads these words at
 * send time, and the row does not exist for the send until it has been reviewed. Seeded
 * `any_admin`: the line claims none of money, a guarantee, insurance or safety. The agent map's
 * table does not name its id, so it is not used until Ben approves it once (answer 249); after that
 * it is an ordinary row any admin may review or edit. The knowledge base has no class for Ben's
 * own wording that makes no claim: that gap is raised as its own question above this item, not
 * solved here.
 */
export const SALES_POLITE_NO_SEED = {
  id: SALES_POLITE_NO_ID,
  topic: 'FIXED LINE: the polite no for a sales pitch',
  approvedWords:
    "Thanks for getting in touch, but it's not something we're looking for at the moment. All the best.",
  bannedWords: [] as string[],
  signOff: 'any_admin' as const,
  benNote:
    'Never sent by the desk. A sales pitch on WhatsApp or SMS gets no reply and goes on the sales list for one-tap close; this is the one line you can send from that list by hand, and only once you have reviewed it here. Change the words if they are not how you would say it.',
  sourceNote: 'comms-desk-agent-map-final.html `§kb-where` "The polite no for sales"; answers 135, 149.',
};

export interface FixedLineSource {
  /** A reviewed knowledge-base row for the kind, or null when none is reviewed. */
  reviewed(
    kind: KbFixedLineKind,
  ): Promise<{ id: string; words: string; bannedWords?: readonly string[] } | null>;
}

export const noFixedLineSource: FixedLineSource = {
  async reviewed() {
    return null;
  },
};

/**
 * The line the captain chose on 25 Sep 2026, kept verbatim, asking a returning customer to confirm the job is at the same
 * address as their earlier one without naming it (answers 224, 225). "This job" is load-bearing: it
 * is what a landlord with two properties or someone who has moved says no to. Never reworded, and
 * never written by the composer: the desk adds it after the composed reply.
 */
export const SAME_ADDRESS_LINE = 'Is this job at the same address as last time?';

/** The call offer's lines, by what each says (desk/call-offer.ts; answer 250): the offer, its one nudge, which time suits, a call now, a slot booked. */
export const CALL_OFFER_LINE_KINDS = [
  'call_offer',
  'call_offer_nudge',
  'call_offer_pick',
  'call_offer_now',
  'call_offer_booked',
] as const;
export type CallOfferLineKind = (typeof CALL_OFFER_LINE_KINDS)[number];

export function isCallOfferLine(line: { kind: string }): boolean {
  return (CALL_OFFER_LINE_KINDS as readonly string[]).includes(line.kind);
}

/**
 * A line of Ben's: a fixed line, the same-address question, the read-back of a change of details,
 * the answer about details, or one of the call offer's lines (desk/call-offer.ts).
 *
 * `handyman_preset` is one of the four signed taps on the handyman's Messages tab (On my way,
 * Running late, Arrived, Need access). It is his to send, not the desk's, so it is not a
 * `FixedLineKind` and the knowledge base is not read for it. The wording guards skip it, as they
 * skip Ben's lines; a figure or a date in it is still read, and it is not in `KB_BACKED`.
 *
 * `emergency` is the desk's whole reply to an emergency (ruling 279): the safety line or advice for
 * it and the push to ring us on the business's own number (./safety-lines.ts).
 */
export interface FixedLine {
  kind:
    | FixedLineKind
    | 'communication_preference'
    | 'reminder_opt_out'
    | 'quote_progress'
    | 'neutral_open'
    | 'same_address'
    | 'read_back'
    | 'details_answer'
    | CallOfferLineKind
    | 'handyman_preset'
    | 'safety'
    | 'emergency'
    | 'complaint_with_handyman';
  text: string;
  kbId: string | null;
}

/**
 * The reply to a complaint about work done when the warm composed one did not go (the founder, 26 Nov
 * 2026): sorry, and it is with the handyman who did the job, named by his first name when she knows
 * it from his acceptance (ruling 276). It promises no time, no refund, no redo and no price.
 */
export function complaintWithHandymanLine(firstName: string | null): FixedLine {
  return {
    kind: 'complaint_with_handyman',
    text: firstName
      ? `We're sorry it hasn't been right. We've passed this to ${firstName}, who did the job and will be in touch.`
      : "We're sorry it hasn't been right. We've passed this to the handyman who did the job, who will be in touch.",
    kbId: null,
  };
}

/**
 * The line for a kind. A reviewed row's words go out exactly as Ben signed them (answer 205): the
 * house rule against a dash used as punctuation governs what the desk writes, not his words, so the
 * renderer leaves them as they are (sender.ts `render`'s `verbatim`).
 */
export async function fixedLine(
  kind: FixedLineKind,
  source: FixedLineSource = noFixedLineSource,
): Promise<FixedLine> {
  if (KB_BACKED.has(kind)) {
    const row = await source.reviewed(kind as KbFixedLineKind);
    if (row) return { kind, text: row.words, kbId: row.id };
  }
  return { kind, text: DEFAULT_FIXED_LINES[kind], kbId: null };
}

/** What arrived, as the customer would say it: "photo", "videos", "photos and the video"; null for no media. */
export function mediaNoun(media: readonly TurnMedia[]): string | null {
  const count = (kind: TurnMedia['kind'], one: string) => {
    const n = media.filter((m) => m.kind === kind).length;
    return n === 0 ? null : n === 1 ? one : `${one}s`;
  };
  const parts = [count('image', 'photo'), count('video', 'video')].filter((p): p is string => !!p);
  return parts.length ? parts.join(' and the ') : null;
}

/**
 * The held acknowledgement the desk sent before the captain's ruling of 18 Sep 2026, when a reply
 * could not be written or a thread was held: "Thanks, leave it with me and I'll come back to you.",
 * or naming what the turn brought ("Thanks for the video, leave it with me..."). The desk no longer
 * sends it (a held turn is silent), but threads still carry it, so it is kept only to read them.
 */
export const FORMER_HELD_ACK = "Thanks, leave it with me and I'll come back to you.";

/**
 * Whether an outbound text is that former held acknowledgement and nothing else. A send record
 * keeps no fixed-line kind, so the wording is the only record; it says nothing about the
 * customer's question, so a template send does not count it as an answer (human-reply.ts
 * `unansweredQuestion`).
 */
export function isHeldAckText(text: string): boolean {
  const t = text.trim();
  if (t === FORMER_HELD_ACK) return true;
  const rest = FORMER_HELD_ACK.replace(/^Thanks,/, '');
  const m = /^Thanks for the (.+?),(.*)$/s.exec(t);
  return !!m && m[2] === rest && /^(?:photos?|videos?)(?: and the videos?)?$/.test(m[1]!);
}

/** Media that arrived longer ago than this before the turn being answered is thanked for as late. */
export const LATE_MEDIA_MS = 30 * 60 * 1000;

const londonDay = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

/**
 * The thanks for media that arrived well before the turn being answered, saying when it came in
 * words the date guard allows ("earlier", "yesterday", "the other day"; never a weekday or a time)
 * and that the reply to it is late. The desk puts it after the composed reply, so what the
 * customer has just asked is answered first. Where the reply itself is late and opens by saying
 * sorry for the wait (answer 241, `composer.ts` `lateReplyOf`), the thanks drops its own sorry, so
 * one reply never apologises twice.
 */
export function lateMediaAckLine(
  media: readonly TurnMedia[],
  sentAt: Date,
  now: Date,
  apologised = false,
): FixedLine {
  const noun = mediaNoun(media);
  if (!noun)
    return {
      kind: 'late_media_ack',
      text: apologised ? 'Thanks for what you sent earlier.' : DEFAULT_FIXED_LINES.late_media_ack,
      kbId: null,
    };
  const yesterday = londonDay(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const when =
    londonDay(sentAt) === londonDay(now)
      ? 'earlier'
      : londonDay(sentAt) === yesterday
        ? 'yesterday'
        : 'the other day';
  return {
    kind: 'late_media_ack',
    text: apologised
      ? `Thanks for the ${noun} you sent ${when}.`
      : `Thanks for the ${noun} you sent ${when}, sorry for the slow reply.`,
    kbId: null,
  };
}

/** A direct question about automation is held for Ben; the desk never denies it. */
export function asksIfRealPerson(body: string): boolean {
  return /\b(?:are you (?:a |an )?(?:real (?:person|human)|human|person|bot|robot|ai|automated)|is this (?:a |an )?(?:real (?:person|human)|bot|robot|ai|automated)|am i (?:talking|speaking|chatting) (?:to|with) (?:a |an )?(?:real )?(?:person|human|bot|ai)|(?:are|is) (?:these|this) (?:messages? |replies? )?automated)\b/i.test(
    body,
  );
}

/**
 * The follow-ups to a quote link, word for word as the founder approved them (30 Nov 2026; the second
 * on 1 Dec 2026: it promises no silence, because the day-3 reminder follows it). Which of
 * the first three goes follows how far the customer got on the quote page, and `call`, from £300 for
 * one who has not spoken to us, offers a call once instead of the last two; none says we saw it. No
 * figure, day, time, handyman's name or word on who priced the quote, in the "we" voice (ruling
 * 269). The greeting reads "Hi there" without a first name; `morning` opens the second with
 * "Morning" when it goes before noon. `byText` leaves the pointing hand off: one emoji makes a text
 * carry 70 characters instead of 160, so these words would go as three texts instead of one or two.
 */
export function quoteFollowUpWords(
  line: Exclude<QuoteFollowUpLine, 'day_three'>,
  input: { firstName: string | null; link: string; morning: boolean; byText?: boolean },
): string {
  const opening = line === 'second' && input.morning && input.firstName ? 'Morning' : 'Hi';
  const said = {
    unopened: "just checking your quote came through OK. It's all on the link, and you can book it there.",
    opened: "any questions about your quote? Just reply here and we'll help.",
    book: "if anything got in the way of booking, just reply here and we'll help.",
    call: "if it would help to talk your quote through, just reply here and we'll give you a ring.",
    second: "your quote's still there whenever you're ready. Just reply if you need us.",
  }[line];
  return withQuoteLink(
    `${opening} ${input.firstName ?? 'there'}, ${said}`,
    input.link,
    !!input.byText,
    line === 'second',
  );
}

/**
 * A follow-up's words with the link to the quote under them, the same frame whoever wrote the words.
 * The second follow-up reads as marketing, so it ends with the way to refuse (HAO-1956).
 */
export function withQuoteLink(words: string, link: string, byText: boolean, optOut = false): string {
  return `${words}\n\n${byText ? '' : '👉 '}See your quote: ${link}${optOut ? `\n\n${REMINDER_OPT_OUT_LINE}` : ''}`;
}

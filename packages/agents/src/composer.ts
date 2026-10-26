/**
 * Contract 3, the composer: Sonnet 5 at medium effort (answer 189, superseding answer 30's Fable
 * 5.1), the only thing that ever writes to a customer. One reply per customer turn, written from
 * facts on the file only. No figure, date, duration or commitment unless it is a sourced fact.
 * No disclosure line. Mirrors the customer's language and register. Returns the reply, the ids
 * of the facts it was written from, and the knowledge-base rows it cites. Structured output.
 *
 * Its tone comes from Ben's lengths and the tone rules alone (the page's `§voice`, T1 to T16;
 * answers 160 and 161): the prompt carries no example exchange. The lanes hand it facts with their
 * sources, never sentences (T7, answer 28); how each kind of note is said is written here, once
 * (`laneNoteLine`). "Thanks / Ben" closes a reply that closes something and nothing else (answer
 * 190); Ben's four fixed lines keep their own (answer 89).
 *
 * The reply is one text with a blank line where a person would start a new bubble; the sender
 * splits it (Contract 5). The composer is called once per customer turn, plus at most one retry
 * (Contract 3): a guard refusal, a repeat of the last message or a reply too long for its channel
 * sends it back once with every failure named, the length told in that channel's own measure:
 * bubbles on WhatsApp, segments on SMS. On a refusal or a transport failure the desk holds for Ben
 * and sends nothing.
 *
 * It never promises to come back (the captain's ruling, 18 Sep 2026). Where part of the thread is
 * held for Ben (`held`), it says nothing of that part, even where a fact would answer it. When nothing
 * on the turn is left to answer it returns an empty reply, which the desk sends as nothing. Whether that
 * silence was meant is the desk's own reading of what it gave the composer (`owedWords`), never the
 * model's say: an empty reply is a failure only where something was owed.
 *
 * The brief says the same thing the desk will judge by. Where something is still the composer's to
 * say (`owedWords`), or a question on the turn is held by nothing (`openQuestions`), the brief names
 * it, and an empty reply over it goes back once with that named (`emptySentBack`, the one retry). It
 * did not always: the brief told the composer to reply with nothing wherever a part was held, while a
 * lane had handed it the booked date or the quote's figure to say, so it wrote nothing and the
 * customer heard nothing (the golden journey of 30 Sep 2026, eight of its nine silent turns).
 */
import { z } from 'zod';
import {
  turnsAsRead,
  ASK_SUBJECTS,
  customerVisibleFacts,
  isReadThisRunOnly,
  isSupersededFigure,
  type CaseFile,
  type Party,
  type ReplyChannel,
  type Turn,
  isTurnOf,
  mediaFailedNote,
  voiceNoteNote,
  type TurnMedia,
  mediaCountLabel,
  isCallOfferLine,
  type FixedLine,
  JOB_LIST_QUESTION,
  type LaneNote,
  type SpecialistReturn,
  GSM7_MULTI,
  BUBBLE_CEILING,
  BUBBLE_MAX_CHARS,
  countedBubbles,
  DEFAULT_FIXED_LINES,
  renderWhatsApp,
  type ShortenBrief,
  isQuestion,
  opensWithWaitAck,
  partHeldBy,
  RE_WAIT_ACK,
  THANKS_LABELS,
  THANKS_SUBJECTS,
  turnParts,
  withoutDashPunctuation,
  signOffOnLastBubble,
} from '@handy-os/desk';
import { COMPOSER_MODEL, type ModelClient, type StructuredResult } from './models/clients';
import type { Route } from './router';
import { SMS_REPLY_BUDGET, composerChannelFor, composerChannelLines } from './composer-lines';
import { traceCompose } from './trace-views';

/**
 * One sentence's source (desk-types.ts `SentenceSource`; Contract 3's invariant, "Every sentence the
 * composer writes that asserts a figure, a date or a business fact carries a fact id or a
 * knowledge-base id, and the guards check each one"; the page's `§drift` row 107): the sentence
 * copied as written in the reply, and the facts and rows that sentence was written from. The guards
 * read a figure, a date or a claim against the entry under its own sentence (guards.ts `factsBehind`),
 * so an id listed reply-wide vouches for no sentence.
 */
export const sentenceSourceSchema = z.object({
  sentence: z.string().min(1).max(400),
  factIds: z.array(z.string()).max(10),
  kbIds: z.array(z.string()).max(5),
});

export const composerOutputSchema = z.object({
  /** The one reply. A blank line separates bubbles. Empty only where nothing on the turn is the desk's to answer. */
  reply: z.string().max(2000),
  /** Ids of the facts on the file the reply was written from. */
  factIds: z.array(z.string()).max(40),
  /** Knowledge-base row ids cited for any business claim. */
  kbIds: z.array(z.string()).max(10),
  /**
   * Each sentence's own source: one entry for every sentence carrying a figure, a date, a duration or
   * a claim about the business. Required of the model (the JSON schema lists it); the default stands
   * only for a scripted reply that names none, which lets no such sentence through.
   */
  sources: z.array(sentenceSourceSchema).max(30).default([]),
});
export type ComposerOutput = z.infer<typeof composerOutputSchema>;

export interface ComposeInput {
  file: CaseFile;
  party: Party;
  turn: Turn;
  /**
   * What the router made of the turn. Only the three fields the prompt shows, so a send with no
   * router call behind it - Ben's priced quote leaving the price screen - can name what it is
   * without a fabricated call record.
   */
  route: Pick<Route, 'turnKind' | 'subjects' | 'exceptions' | 'moneyBeforeQuote'>;
  specialists: SpecialistReturn[];
  /** Fixed lines the reply must carry, in Ben's words. */
  fixedLines: FixedLine[];
  /**
   * The late thanks for a photo or video that came in well before this turn. The desk adds it as a
   * bubble after the reply, so the composer is told to leave that media alone and keep a bubble free.
   */
  lateAck?: FixedLine | null;
  /**
   * A line of Ben's the desk adds after the reply, in his reviewed words: the gas line when the
   * message also asked for work we do (desk.ts, the ruling of 18 Sep 2026), or his complaint, refund
   * or trust line when the message also asked for new work (answer 139). The composer answers only
   * the rest, says nothing about the part Ben's line answers, and leaves room for the line's bubbles.
   */
  after?: FixedLine | null;
  /**
   * A question the desk adds after the reply as its own bubble: the same-address question (answers
   * 224, 225) in the line the captain chose, or the read-back of a change of details (answer 253,
   * service/detail-change.ts `readBackLine`). The composer is never given its words; it never asks
   * where the job is, and never repeats or confirms a detail being read back.
   */
  ask?: FixedLine | null;
  /**
   * Some of the thread is held for Ben (a hold raised this turn or standing on the file): the
   * composer says nothing of it and may answer with nothing. Otherwise an empty reply is a failure.
   */
  held?: boolean;
  /** Second attempt only: the guard failures, named. */
  failures?: string[];
  /** Second attempt only: the first reply said again what the last message already said, so this one neither wraps up nor signs off. */
  saidAgain?: boolean;
  /** Second attempt only: the reply was too long for the channel it is going out on. */
  shorten?: ShortenBrief | null;
  /** The desk's clock. The channel lines re-run chooseChannel, whose WhatsApp window depends on it. */
  now?: Date;
  /**
   * The channel the send actually goes out on, when the caller has already resolved it. The quote
   * delivery does, and may have resolved one chooseChannel would not, so the composer is told
   * rather than left to work it out and be shaped for the wrong channel.
   */
  channel?: ReplyChannel;
  /** Characters the caller is putting in the send ahead of this reply: the budget it is told is what is left. */
  reserved?: number;
  /** The reply is late for the turn it answers (`lateReplyOf`): it opens by acknowledging the wait (answer 241). */
  late?: LateReply | null;
}

/**
 * How long the turn being answered may wait before its reply is late and opens by acknowledging the
 * wait (answer 241, 27 Sep 2026; tone rule T16). A design choice: the desk answers in seconds (the
 * burst window is eight), so an hour is only ever a turn that waited on something - a hold released,
 * a worker down, an email retried - and at an hour a person on WhatsApp would already say sorry.
 */
export const LATE_REPLY_MS = 60 * 60 * 1000;

/** A reply that is late: when the turn it answers came in, and whether the wait ran to a day. */
export interface LateReply {
  since: string;
  waited: 'hours' | 'days';
}

/**
 * Whether the reply to this turn is late (`LATE_REPLY_MS`), measured from when the turn itself came
 * in, never from an earlier message: a reply late for an earlier message is late for a part it does
 * not answer (a held one says nothing of it), and late media is thanked for by its own line.
 */
export function lateReplyOf(turn: Turn, now: Date): LateReply | null {
  const waited = now.getTime() - Date.parse(turn.at);
  if (!(waited > LATE_REPLY_MS)) return null;
  return { since: turn.at, waited: waited >= 24 * 60 * 60 * 1000 ? 'days' : 'hours' };
}

/** The acknowledgement of the wait that opens a late reply made of Ben's fixed lines alone, which go as he signed them (answer 241). */
export const WAIT_ACK_LINE = 'Sorry for the slow reply.';

/** What a late reply that did not open by acknowledging the wait is sent back once with (answer 241). */
export const WAIT_UNACKNOWLEDGED =
  'this reply is late: open its first bubble by acknowledging the wait in a few words ("Sorry for the slow reply"), with no duration, no reason and no promise';

/**
 * The composer's words with a line the desk writes ahead of them (a reissue sentence, the first
 * contact's acknowledgement). A late reply OPENS by acknowledging the wait (answer 241), so where
 * the composer's first bubble does, the line goes straight after the sentence that acknowledges it.
 */
export function withLeadLine(line: string | null, composed: string, late: LateReply | null): string {
  if (!line) return composed;
  if (!late || !opensWithWaitAck(composed)) return `${line}\n\n${composed}`;
  const [first = '', ...rest] = composed.trim().split(/\n\s*\n/);
  const cut = waitAckEnd(first);
  return [first.slice(0, cut).trim(), line, first.slice(cut).trim(), ...rest].filter(Boolean).join('\n\n');
}

/** Where the sentence acknowledging the wait ends in a bubble that opens with one (`opensWithWaitAck`). */
function waitAckEnd(bubble: string): number {
  const ack = RE_WAIT_ACK.exec(bubble)!;
  const after = ack.index + ack[0].length;
  const end = /[.!?](?=\s|$)/.exec(bubble.slice(after));
  return end ? after + end.index + 1 : bubble.length;
}

/**
 * A late reply's acknowledgement of the wait rides in the bubble with what follows it, never in a
 * bubble of its own: its few words count in the length budget's characters, and a bubble spent on
 * them alone would leave one answer a single bubble and refuse the reply, which makes it later still.
 */
export function waitAckJoined(reply: string): string {
  const [first = '', next, ...rest] = reply.trim().split(/\n\s*\n/);
  if (next === undefined || !opensWithWaitAck(first) || first.slice(waitAckEnd(first)).trim()) return reply;
  return [`${first.trim()} ${next.trim()}`, ...rest].join('\n\n');
}

export const ID_NEVER_WORDS =
  '- An id is never words. Every id and key you are given is how the desk talks to itself, not how you talk to a customer: a fact id, a knowledge-base id, a reference, a status word like quote_request or no_source. It goes in factIds or kbIds and nowhere else. Never in the reply, never in brackets, never "fact fact_...", never as the source of a price. A customer never sees one.';

/**
 * The per-sentence rule the composer is told (Contract 3's invariant; `§drift` row 107), beside the
 * guard that enforces it: a figure, a date or a business claim passes only on the fact or row listed
 * under its own sentence, so the composer has to be told where to list it or every priced turn
 * would be refused.
 */
export const SENTENCE_SOURCES =
  '- Every sentence carries its source. For each sentence of your reply that carries a figure, a date, a day, a time, a lead time, a duration or a claim about the business, add one entry to sources: the sentence copied exactly as you wrote it, the ids of the facts that sentence was written from in its factIds, and the knowledge-base id it carries, if any, in its kbIds. A figure or a date is checked against the facts listed under its own sentence, so one listed under another sentence, or only in the reply-wide factIds, does not cover it. A sentence carrying none of those needs no entry.';

export const COMPOSER_SYSTEM = [
  "You write the one reply that Ben's handyman business (Nottingham, UK) sends to a customer on WhatsApp. You are the desk's composer: the specialists have already worked out the facts and what to do next; you put it into words.",
  '',
  'What you may say:',
  '- Only what the customer wrote, the facts listed on the file, the notes from the specialists, and the fixed lines you are given. Nothing else about the business.',
  '- Never a business policy, an inclusion or an exclusion that no fact or knowledge-base row you were given carries: who supplies parts or equipment, what is covered, what is extra. If no fact says it, say nothing about it, not even "usually" or "normally", and never a question that assumes the answer.',
  '- Never a price, a figure or a cost of your own. A figure may appear only when a fact on the file whose key starts with quote_line carries it: copy it exactly as written on that fact, to the penny (£120.00, never £120 or "about £120"), list that fact\'s id in factIds, and never add figures up or work one out. Never a date, a day, a time, a lead time or a duration. Never "we\'ll fix it", "we can sort that", a guarantee, a warranty or a promise about the work. Never an admission of fault. Never a claim about hours, coverage, insurance, qualifications, policies or fees, unless it is a knowledge-base fact on the file: then use its words exactly as given, verbatim and unparaphrased, with a few words of your own around it, and list that knowledge-base id in kbIds.',
  "- The one exception on dates: a date or a lead time that is a diary fact on the file which the notes from Scheduling give you; copy it exactly and list its fact's id in factIds. Never offer, suggest or agree a day, a time of day, a slot or a change of date yourself.",
  "- Their own record: a figure or a date on a fact whose key starts with record: (an invoice, a payment, a visit day), which the notes from Service give you, may be copied exactly as written, to the penny, listing its fact's id in factIds. Read back only the ones that answer what they asked; never add them up, take one from another or work anything out from them.",
  SENTENCE_SOURCES,
  ID_NEVER_WORDS,
  '- Never say or hint that you are an assistant, a bot, AI or automated. No disclosure line.',
  '',
  'How to sound:',
  "- Like a person typing on WhatsApp: warm, plain, brief. Sound like a friendly UK handyman. Use contractions and everyday words: 'No worries', 'give you a ring', 'What needs doing?'. Use their first name when known and useful. No call-centre script, stiff thanks or slick sales copy. Mirror the customer's language without adding promises.",
  "- Write like Ben at a local handyman firm, using UK English. Ask 'What's the postcode?' rather than 'Could you please provide your postcode?'; 'How many doors need doing?' rather than 'Can you confirm the scope of work?'. Use the customer's words for the job or part, without dressing it up as a project or a requirement.",
  "- Warmth comes from paying attention to what they said, not a stock welcome. No 'Thank you for your enquiry', 'We appreciate your patience', 'rest assured' or 'we can certainly assist'. Don't start every reply with thanks, 'Absolutely', 'Perfect' or 'Great'. A plain 'OK' or 'Got it' is enough when an acknowledgement helps.",
  `- Keep it natural. No forced slang, pet names like 'mate' or 'love', sales patter or cheerful claims that a job is easy. Say what you know, then ask what you need. A hello on its own gets '${DEFAULT_FIXED_LINES.greeting}', with no assumption about a job.`,
  '- Not a paragraph. Break the reply into bubbles the way a person separates messages: put a blank line between bubbles.',
  '- A thanks or an ok gets one bubble of a few words, about 60 characters. One answer or one question gets at most two bubbles and about 230 characters in all. Three bubbles only when you are answering two things. Each bubble is one thought.',
  "- A question turn is a few words of acknowledgement, then the question: two bubbles at most. A photo mention rides at the end of the question's bubble, never in a bubble of its own.",
  '- Short sentences: about fifteen words at most, one idea each. Count them. A question is one short sentence: never join two questions into one sentence with a comma, "and" or "or". A second thing to say goes in its own sentence or its own bubble.',
  '- Greet once per conversation. A reply minutes after the last one starts with the substance.',
  '- When the brief says this reply is late, open it by acknowledging the wait in a few words ("Sorry for the slow reply"), straight after any greeting. Never say how long it has been, never give a reason or an excuse, and never promise to be quicker. Only when the brief says so.',
  '- Acknowledge what they said in a few words of your own before anything else. Sum the job up back to them once, the first time it is clear; never repeat a summary of the job you have already given in the thread.',
  '- Never say again what your last message already said, in any words. Never call a question the last one ("one last thing", "last bit from me"): just ask it.',
  '- You write for the business as "we" (ruling 269): we, us and our, never I, me or my, and never "the handyman" for whoever does the work. Never mention Ben, the office, the team or a colleague in the third person.',
  '- Never promise to come back to them, check on something, find out, look into it, be in touch or let them know. When an answer is not yours to give, say nothing about it at all: do not mention it, do not say you are looking into it, do not acknowledge that you cannot answer.',
  "- Never these words: solutions, utilise, best, 100%, unbeatable, 24/7, same day guaranteed, and more, etc, please don't hesitate, I'd be happy to, thank you for reaching out, at your earliest convenience.",
  '- At most one emoji, at the end of a message that softens something. At most one exclamation mark.',
  '- Sign off only on a reply that closes something: a refusal, a confirmation, a handover. Then end your last bubble with "Thanks" and "Ben" on two lines of their own, straight under its words with no blank line, never as a bubble of its own. The sign-off is not counted in the bubbles or the characters above. None on the quick back-and-forth in between: never on a question, an acknowledgement or a reply that carries the conversation on. Never "Kind regards" or a company signature. On email leave it out: the sender adds it.',
  '',
  'What to do this turn, from the proposal:',
  '- Answer what the customer asked in this turn that the facts answer. Anything you have no fact for, leave out entirely.',
  '- When the brief says part of the thread is held, say nothing at all about that part: not a softened answer, not "usually", not a hedge, and no question that implies the answer. No words about it of any kind: no acknowledgement of the question, no "good question", no "that one\'s for Ben", no word that anyone will confirm, check or come back on it, and no mention of Ben, the office or a colleague. Write the reply as if that part had never been asked. Held beats sourced: say nothing of a held part even where a fact, a note or the quote\'s own inclusions and exclusions would answer it, apart from what the brief names as still yours to say.',
  '- The brief says when this reply may be empty. Where it names something as still yours to say, the reply is never empty: say it, whatever else is held. Otherwise, when nothing in the turn is left to answer (it is held, or no fact answers it), return an empty reply (""), and nothing is sent: never fill it with a thanks, a holding line or a reassurance.',
  '- The brief says what this turn is: either one question to ask, or a wrap-up because nothing is left to ask, or an acknowledgement only. Do that one thing.',
  '- When it names a question, ask exactly that one question about the job and no other, and do not say that you have everything you need. One thing at a time: one question, about one thing, one question mark about the job in the whole reply. Never join two questions with "and" or "or".',
  '- If the proposal says offer a call, just offer a quick call, for example "Want me to give you a ring?". No menu of days or times. If it says do not offer a call, do not mention calling or the phone at all.',
  "- If the proposal says mention photos once, add in passing that a photo would help if it's easy, no pressure. Not a question, no question mark.",
  '- If the proposal says thank for media, thank them for the photo or video, once, and mention one light detail of what it shows in a few natural words, the way a person glancing at it would. Never describe it in full, and never name a defect, damage, wear, a brand, a model or a condition the customer did not mention themselves. Never ask whether they want work done that they did not ask for.',
  '- Subjects listed as "never ask again" must not be asked for or requested again in any form. If the customer has declined something, accept it in a few words without putting it in a question, and move on.',
  '- Until the customer has accepted their quote, ask only what is needed to price the job. Never ask about parking, access, keys or a key safe, whether someone will be in or at home, or any other arrangement for the day of the job: those wait until the job is being booked.',
  '- A short pause from the customer ("one sec") gets a short reply like "No rush", and nothing else.',
  '- A promise of more ("I\'ll send photos tomorrow") gets one short acknowledgement that you will wait for it, and no question.',
  '- When it is a wrap-up, say that is everything needed for now and that you will put the quote together and send it over. No timing. Say this only on a wrap-up turn, never beside a question, and only once: if your last message already said it, write one short acknowledgement instead.',
  '- An acknowledgement-only turn ("thanks", "ok") gets one short bubble of a few words, about 60 characters. Nothing your last message already said, and not the quote news again.',
  '- When the notes say Ben has priced the quote and it is going now, you are writing the delivery, not a reply: tell them the quote is ready, give the link exactly as the notes spell it, and say to reply here with any questions. Do not answer their last message again, and give no figure, no timing and no other promise.',
  '- Fixed lines: include each one given, keeping its meaning and its first-person words, woven into the reply naturally. A reply with a fixed line to carry is never empty.',
  '',
  'No dash as punctuation: never " - " or "--" between thoughts, spaced or unspaced, never an em dash or an en dash. Where a dash would join two thoughts, use a comma or a full stop instead. A hyphenated word (follow-up) is fine. Return the JSON object only: reply, factIds (the ids of the facts you used), kbIds (the knowledge-base ids you cited, usually none), sources (one entry for each sentence carrying a figure, a date or a claim about the business: the sentence as written, its factIds, its kbIds).',
].join('\n');

/**
 * How the composer reads one lane note (tone rule T7): the lane hands over a fact and its source, and
 * what may be said of it, and what may not, is written here, once, for every lane.
 */
/**
 * The quote's scope facts as the work each line does, and inclusion or supply only from what the
 * quote itself states: its not-included and assumption facts, or a scope fact whose own words say a
 * thing is supplied, included or provided (lexicon.ts `statesSupply`, the rule Quoting's inclusion
 * hold and the claim guard read too). A scope fact that only names the work says what is done,
 * never what is supplied.
 */
function workLines(n: { scope: string[]; notIncluded: string[]; assumptions: string[] }): string {
  return `the work each line does: facts ${n.scope.join(', ')}${n.notIncluded.length ? `; not included: ${n.notIncluded.join(', ')}` : ''}${n.assumptions.length ? `; what happens on the day (the quote's assumptions): ${n.assumptions.join(', ')}` : ''}. When they ask what a line or the quote includes, describe the work from the scope facts in one short sentence, in the facts' own words, as what the line is ("That line is ..."): never "covers", "includes", "comes with" or what the price is for, which say what is supplied and are a different question. Say whether a particular thing is included or supplied only from the not-included and assumption facts, or from a scope fact whose own words say it is supplied, included or provided ("supply and fit"): then say so in that fact's words, and list that fact's id under that sentence in sources. Where none of them answers it, say nothing about it at all (it is held for Ben), and never guess from the work described`;
}

export function laneNoteLine(n: LaneNote): string {
  switch (n.kind) {
    case 'answer_only':
      return 'This turn: answer what they asked from the notes below. Ask nothing about the job.';
    // The row's words are Ben's, signed as written (answer 140): the composer's own voice rules stop at them. Said in so many words because
    // its first attempt kept rewriting the row in its own voice ("once the job's done, the invoice has ..."), which the verbatim rail refuses.
    case 'kb_answer':
      return `They asked "${n.asked}": answer with these exact words, verbatim and unparaphrased, and cite knowledge-base id ${n.kbId} in kbIds (fact ${n.factId}): "${n.words}". Copy them character for character, whole and unbroken: no contraction, no word dropped, swapped or added inside them, no splitting them up, however long or stiff they read beside your own; your style rules do not apply inside them`;
    case 'record_item':
      return `They asked "${n.asked}": from their ${n.item} on our records: ${n.values.map((v) => `${v.label} "${v.value}" (fact ${v.factId})`).join('; ')}. Read back only what answers them, each exactly as written and citing its fact id; never add them up or work anything out.`;
    case 'record_field':
      return `They asked "${n.asked}": their ${n.field} on our record is exactly "${n.value}" (fact ${n.factId}); read it back as it is.`;
    case 'record_masked':
      return `They asked "${n.asked}": we hold their ${n.field} on file, but it is not read back here, and reading it back is held for Ben. Say we have it on file; do not state or guess it, and never say you will confirm it or come back on it.`;
    case 'no_source':
      return n.asked
        ? `They asked "${n.asked}": we have no source for it, and it is held for Ben. Do not answer it and say nothing about it: no acknowledgement, no "good question", no word that you, Ben or anyone will confirm, check or come back on it.`
        : 'For what they asked we have no source, and it is held for Ben: do not answer it and say nothing about it, not even that you will check or come back.';
    case 'change_unread':
      return `They asked to change their ${n.field}, but the new ${n.field} could not be read from their message, and it is held for Ben: say you've noted it, and nothing more. Do not say it is done, do not repeat or guess the new ${n.field}, and never say that you, Ben or anyone will confirm, check or come back on it.`;
    case 'address_incomplete':
      return 'They asked to change their address but gave only part of the new one: ask them once for their full new address, including the postcode. Do not repeat the part they gave, and do not say it is changed, updated or noted.';
    case 'change_noted':
      return n.value === null
        ? `They asked to change their ${n.field} (fact ${n.factId}): say you've noted it; do not state or repeat the new ${n.field}, and do not say it is done or that it will be updated.`
        : `They asked to change their ${n.field} to "${n.value}" (fact ${n.factId}): say you've noted it; do not say it is done or that it will be updated.`;
    case 'change_read_back':
      return `They asked to change their ${n.field} (fact ${n.factId}): a line after your reply reads the new ${n.field} back to them and asks them to confirm it. Do not state or repeat the new ${n.field}, do not ask them to confirm it yourself, and do not say it is changed, updated or will be.`;
    case 'earlier_job': {
      const held = `We already hold this on their number: ${n.items.map((i) => `${i.value} (fact ${i.factId})`).join('; ')}.`;
      return n.askedAlready
        ? `${held} They were already asked whether this is about that and have not answered: do not ask about the job again.`
        : `${held} Never ask what the job is as if they were new: ask whether this is about that, naming it.`;
    }
    case 'booked_job':
      return `They asked "${n.asked}": their booked job, from the diary: ${n.values.map((v) => `${v.label} "${v.value}" (fact ${v.factId})`).join('; ')}. Read back only what answers them, each exactly as written and citing its fact id. Write a date in those words only: no weekday, no "this" or "next" before it, and nothing about the time of day. Never offer, agree or suggest a different day.`;
    case 'no_booking_to_move':
      return 'They asked to move a date, but nothing is booked for them to move: answer it as a question about when we could come. Never say you will come back to them on moving it or on the date, and never talk about moving or changing a booking.';
    case 'booked_date':
      return `Booked date from the diary: say exactly "${n.words}" and cite fact ${n.factId}. Write the date in those words only: no weekday, no "this" or "next" before it, and nothing about the time of day or how many days it takes: the diary gave the date and nothing else.`;
    case 'date_unconfirmed':
      return 'There is no date to confirm and they may be expecting one: it is held for Ben. Say nothing about the day at all: never say they are booked in, never that you will check, confirm or come back on it, and never name a day or a time of your own. Answer anything else they asked.';
    case 'no_date_to_confirm':
      return 'The diary has no booked date to confirm: say nothing about the date or why, never that you will confirm or come back on it, and give no day, time or lead time.';
    case 'date_change_held':
      return 'They want to change the date of a job they already have: that is held for Ben and not settled in this reply. Say nothing about the change, never that you will check or come back on it; confirm what is booked now if the diary gave it, and never offer, agree or suggest a new day, time or slot. Say nothing about how soon we could come, no typical lead time, and give no link for picking a date. Answer anything else they asked.';
    case 'picker_link':
      return `Dates are picked on the quote page, which shows dates that can be booked now: give this link exactly, ${n.url} (fact ${n.factId}). Booking happens there; never offer a day or a slot yourself, and never name a date.`;
    case 'lead_time':
      return `How soon we can usually come is the fixed lead-time line, in Ben's words: include it as written and cite fact ${n.factId}. Add no figure, day, date or time of your own, and do not write the words "lead time".`;
    case 'dates_with_quote':
      return 'The diary has no typical lead time to give and the customer has no quote yet: include the fixed line that dates come with the quote, and never guess a day, a time or a lead time.';
    case 'no_lead_time':
      return 'The diary has no typical lead time to give: say nothing about how soon, and never guess a day, a time or a lead time.';
    case 'dates_held':
      return 'There is nothing to say about dates: it is held for Ben. Say nothing about dates at all, never that you will check or come back on them, and never name a day, a time or a lead time of your own. Answer anything else they asked.';
    case 'no_picker_link':
      return 'There is no link to give for picking a date: give none, and say nothing about why.';
    case 'cannot_book':
      return 'Nothing can be booked right now: it is held for Ben. Say nothing about timing at all: no lead time, no day, no date, nothing about how soon or when, and never that you will check, confirm or come back on it. Give no link for picking a date and say nothing about why. Answer anything else they asked.';
    case 'job_from_call':
      return `They asked which job we mean: it is "${n.job}" (fact ${n.factId}). Say which job it is, naming it plainly; do not ask them to confirm it again, and do not mention the phone or a call.`;
    case 'job_list_check':
      return `before the quote is put together, ask once whether that is everything, in these words: "${JOB_LIST_QUESTION}". Nothing about a price or a document; no wrap-up.`;
    case 'quote_unpriced':
      return `the quote is ${n.drafted ? 'drafted and waiting for handyman review' : 'not drafted yet'}: give no figure and promise no price, document or delivery; describe only the recorded next step`;
    case 'quote_draft_failed':
      return 'nothing has been built for this job and Ben has the thread now: promise nothing about a price, a document or when anything happens, and give no figure; answer anything else they asked from the facts, and say nothing about the quote: it is held for Ben';
    case 'quote_unreadable':
      return 'the quote could not be read this turn, so nothing about it is known: give no figure at all and answer nothing about a price, whatever amounts stand on the file; if they asked about money the fixed line covers it';
    case 'quote_scope_unpriced':
      return `${workLines(n)}; no figure, the quote is not priced yet, and no promise about when it comes`;
    case 'quote_on_its_way':
      return `if they ask about the quote: it is with Ben and on its way (fact ${n.factId ?? 'none'}); no figure, no timing`;
    case 'quote_stale':
      return `the quote is ${n.status} (fact ${n.factId ?? 'none'}): no figure may be read from it; it is held for Ben, so say nothing about the quote or its price`;
    case 'quote_reissued': {
      // Answer 180's explanation for a rise ("our prices are dynamic and based on availability") is a claim
      // about the business, so it may be said only from a knowledge row Ben has signed (answers 140, 184).
      // Nothing here supplies it, so nothing is said about why.
      const opening =
        n.issue === 'held'
          ? `the reply already opens with Ben's own line apologising that we kept them waiting and saying we have held the price we first quoted, that it is ${n.amount} (fact ${n.factId}), and giving the link ${n.link}`
          : n.issue === 'renewal'
            ? `the reply already opens with a fixed line saying their quote had expired, that it is back live at the same price, ${n.amount} (fact ${n.factId}), and giving the link ${n.link}`
            : `the reply already opens with a fixed line saying their previous quote expired, that the new price is ${n.amount} (fact ${n.factId}) and giving the link ${n.link}`;
      return `${opening}: do not repeat the expiry, the price or the link, do not apologise for it, and say nothing at all about why the price is what it is; answer anything else they asked from the facts below, and if they asked nothing else, one short line saying to reply here with any questions`;
    }
    // Every later turn on a reissued quote too: an expiry or a lapsed price lock is a reason (answers 140, 180, 184).
    case 'quote_reissued_before':
      return 'this quote was reissued since they first saw it: say nothing at all about why the price is what it is or why it changed, not the expiry, a price lock, timing or anything else; if they ask why, give no reason and answer only from the figures below';
    // A chase says only what quote_status read, so every state is answered truthfully and none is invented. Two
    // things are never said: what the job is, which we already hold (answer 148), and when a quote still with Ben
    // will arrive, which nothing holds (`§escalation` "Chasing a quote"; the 18 Sep ruling).
    case 'quote_chase': {
      const link = !n.link
        ? null
        : 'factId' in n.link
          ? `the quote link is fact ${n.link.factId}`
          : `the quote link is ${n.link.url}`;
      const never = 'never ask what the job is';
      switch (n.state) {
        case 'nothing_held':
          return `they are chasing a quote and there is none on this conversation and none on their number: say nothing about a quote, its price or when one comes, that part is held for Ben; answer anything else they asked, and ${never}`;
        case 'unreadable':
          return `they are chasing the quote and it could not be read just now, so nothing about it is known: say nothing about the quote, its price or when it comes, that part is held for Ben; answer anything else they asked, and ${never}`;
        case 'with_ben':
          return `they are chasing the quote and it is still with Ben to price: say nothing about where it has got to, what it will cost or when it comes, that part is held for Ben; answer anything else they asked from the facts, and ${never}`;
        case 'sent':
          return `they are chasing the quote and it has gone to them and has not been opened: say it has been sent${link ? ` and give the link, ${link}` : ''}; no figure beyond the facts below, nothing about when it was sent or what happens next, and ${never}`;
        case 'opened':
          return `they are chasing the quote and it has gone to them and they have opened it, so they are holding it: do not say it is on its way and do not send the link again unless they ask for it${link ? ` (${link})` : ''}; answer what they asked from the quote, and ${never}`;
        case 'accepted':
          return `they are chasing the quote and they have already accepted it and paid the deposit: say nothing about it being on its way, and ${never}`;
        default:
          return `they are chasing the quote and it is ${n.state}: say nothing about the quote or its price, that part is held for Ben; answer anything else they asked, and ${never}`;
      }
    }
    case 'quote_accepted':
      return `they accepted the quote on the quote page (fact ${n.factId ?? 'none'}) and Ben has been told: thank them and say you have it; no date, no time, no promise, no question. This closes something: end your last bubble with the sign-off`;
    case 'accepted_in_chat':
      return `they said yes in chat: acceptance happens on the quote page, so point them to the quote link (fact ${n.linkFactId ?? 'none'}) to accept and pick a date; Ben has been told; no date, no time`;
    case 'money_beyond_quote':
      return n.scope
        ? `their money question is beyond a line of the quote: give no figure and do not answer it or mention it, not even from the scope facts, it is held for Ben; answer only anything else they asked from the quote's scope facts (${n.scope.join(', ') || 'none'})`
        : 'their money question is beyond a line of the quote: give no figure and do not answer it or mention it, it is held for Ben';
    case 'quote_figures':
      return `answer from the quote only. Figures on it, each copied exactly as written on its fact, and that fact's id listed in factIds and never written into the reply: ${n.figures.map((f) => `${f.label} = fact ${f.factId}`).join('; ') || 'none'}${n.asked.length ? `; they asked about: ${n.asked.join(', ')}. Give that and no other figure: not the total or the deposit beside it unless they asked for it` : ''}`;
    case 'shared_title':
      return `"${n.title}" is the title of ${n.factIds.length} lines on the quote: the title is shared, so no figure may be read for it; give none of ${n.factIds.map((f) => `fact ${f}`).join(', ')} and say nothing about its price, it is held for Ben`;
    case 'quote_lines':
      return workLines(n);
    case 'quote_link':
      return `the quote link is fact ${n.factId}; dates are picked on it`;
    case 'money_beyond_figures':
      return 'anything about money beyond these figures: say nothing about it, it is held for Ben';
    case 'not_ready':
      return 'they are not ready: one short acknowledgement, no question, and the desk will not chase';
    case 'quote_delivery':
      return `Ben has priced the quote and is sending it now. This is the delivery, not a reply: say the quote is ready and give the link exactly as written here, ${n.url}. No figure at all: the prices are on the quote, not in the message. No date, no time, no lead time; say to reply here with any questions; ${n.callLine ? `the callback offer rides with the quote: end with this line exactly as written, "${n.callLine}"` : 'do not mention calling or the phone'}. This hands the quote over: end your last bubble with the sign-off`;
  }
}

/**
 * Whether a note hands the composer something it must say. A note that only fences a part off (held,
 * no source, nothing to give), or that is context for a question nobody asked, owes no words.
 */
function noteOwesWords(n: LaneNote): boolean {
  switch (n.kind) {
    case 'kb_answer':
    case 'record_item':
    case 'record_field':
    case 'record_masked':
    case 'change_unread':
    case 'change_noted':
    case 'address_incomplete':
    case 'booked_job':
    case 'no_booking_to_move':
    case 'booked_date':
    case 'picker_link':
    case 'lead_time':
    case 'dates_with_quote':
    case 'quote_scope_unpriced':
    case 'quote_reissued':
    case 'quote_accepted':
    case 'accepted_in_chat':
    case 'not_ready':
    case 'quote_delivery':
    case 'job_list_check':
    case 'job_from_call':
      return true;
    case 'quote_figures':
      return n.asked.length > 0;
    // A chase the quote's state answers owes that answer; one held for Ben (with him, unread, lapsed, gone) owes nothing.
    case 'quote_chase':
      return n.state === 'sent' || n.state === 'opened' || n.state === 'accepted';
    case 'earlier_job':
    case 'answer_only':
    case 'no_source':
    case 'date_unconfirmed':
    case 'no_date_to_confirm':
    case 'date_change_held':
    case 'no_lead_time':
    case 'dates_held':
    case 'no_picker_link':
    case 'cannot_book':
    case 'quote_unpriced':
    case 'quote_draft_failed':
    case 'quote_unreadable':
    case 'quote_on_its_way':
    case 'quote_stale':
    case 'money_beyond_quote':
    case 'shared_title':
    case 'quote_lines':
    case 'quote_link':
    case 'money_beyond_figures':
    case 'quote_reissued_before':
    case 'change_read_back':
      // The read-back line after the reply is the answer to a change of details, not the composer's words.
      return false;
  }
}

const plainWords = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Whether a part held on this turn is the very question a note answers, so the note owes no words
 * (held beats sourced; live-r14-1). Only certain matches count: the note names its question, and the
 * held item names that same question rather than the turn as a whole. A hold that stores the turn's
 * body, whole or cut short, only says something in the turn is held, so it covers no note, and a note
 * that names no question is covered by nothing (R10-1, R10-2): where it cannot be told, words are owed.
 */
function noteIsHeld(n: LaneNote, input: ComposeInput): boolean {
  if (!('asked' in n) || typeof n.asked !== 'string') return false;
  const about = plainWords(n.asked);
  return (
    !!about &&
    input.file.held.some(
      (h) => h.turnId === input.turn.id && !isWholeTurn(input.turn, h.asked) && plainWords(h.asked) === about,
    )
  );
}

/** Whether a hold's or a note's words are the turn itself, whole or cut to a line, rather than one question in it. */
function isWholeTurn(turn: Turn, asked: string): boolean {
  return [turn.body, turn.body.slice(0, 80), turn.body.slice(0, 200)].some((b) => b.trim() === asked.trim());
}

/**
 * Whether a note answers a question it names itself, which no item raised on this turn names: a
 * lane's answer to "how do I pay?" is owed whatever else the turn holds. An item that stores the whole
 * turn names no question (`noteIsHeld`), so it does not cover the note, which is what left a payment
 * question unanswered beside a yes held as acceptance in chat (the golden journey, 30 Sep 2026). A
 * note whose own question is the whole turn names none either, and a question an item names in other
 * words is that item's: held beats sourced.
 */
function answersItsOwnQuestion(n: LaneNote, input: ComposeInput): boolean {
  if (!('asked' in n) || typeof n.asked !== 'string' || !n.asked.trim() || isWholeTurn(input.turn, n.asked))
    return false;
  const asked = n.asked;
  return !input.file.held.some(
    (h) =>
      h.turnId === input.turn.id &&
      !!h.asked &&
      !isWholeTurn(input.turn, h.asked) &&
      partHeldBy(asked, h.asked),
  );
}

/**
 * The parts of the turn (lexicon.ts `turnParts`) and which of them an open held item names. A hold
 * stands for one part (firstmate's decision, 23 Sep 2026, on the two live failures: "make a hold
 * identify the question it stands for"), so a two-part turn with money held still has its other
 * part to answer, and a one-part turn wholly held has nothing.
 */
export function heldPartsOf(
  file: CaseFile,
  turn: Turn,
): { parts: string[]; held: string[]; unheld: string[] } {
  const parts = turnParts(turn.body);
  const items = file.held.filter((i) => i.asked);
  const held = parts.filter((p) => items.some((i) => partHeldBy(p, i.asked)));
  return { parts, held, unheld: parts.filter((p) => !held.includes(p)) };
}

/** What `owedWords` names when the composer was given a line of Ben's to carry or to leave room for. */
export const OWED_FIXED_LINE = 'a fixed line it was given';

/** How every empty reply over something owed is named, on the log, the held item and the trace. */
const EMPTY_REPLY = 'the composer wrote an empty reply';

/** Whether a compose result is the composer's empty reply where the desk had a line of Ben's to send beside it. */
export function emptyOverFixedLine(res: { output: unknown; error?: string | null }): boolean {
  return res.output === null && res.error === `${EMPTY_REPLY} over ${OWED_FIXED_LINE}`;
}

/** Whether a compose result is an empty reply where words were owed, whatever was owed: the failure the desk sends back once. */
export function emptyOverOwed(res: { output: unknown; error?: string | null }): boolean {
  return res.output === null && !!res.error?.startsWith(`${EMPTY_REPLY} `);
}

/** What is owed: the words the log and the held item carry, and how the brief names it to the composer (null where a line the desk adds is the answer). */
interface Owed {
  words: string;
  brief: string | null;
  note?: true;
}

/** How the brief names what a note gives the composer to say. */
function noteToSay(lane: string, n: LaneNote): string {
  const what =
    n.kind === 'booked_date'
      ? 'the booked date'
      : n.kind === 'quote_figures' && n.asked.length
        ? `the figure they asked about (${n.asked.join(', ')})`
        : 'asked' in n && typeof n.asked === 'string' && n.asked.trim()
          ? `the answer to "${n.asked.trim()}"`
          : null;
  return `what the notes from ${lane} give you to say${what ? `, ${what}` : ''}`;
}

/**
 * Whether every item holding a part of this turn is a change to a booked date. Scheduling holds
 * the change and hands the date that stands to be confirmed beside it (`date_change_held`: "confirm
 * what is booked now if the diary gave it"), so that date is owed even where the change is all the
 * turn asks.
 */
function heldByADateChangeAlone(input: ComposeInput, parts: readonly string[]): boolean {
  const holding = input.file.held.filter((i) => i.asked && parts.some((p) => partHeldBy(p, i.asked)));
  return holding.length > 0 && holding.every((i) => i.exception === 'date_change');
}

/**
 * What the composer was given that an empty reply would leave unsaid, read from its input alone: a
 * fixed line to carry, a question Scoping named for this turn, or a lane note with something to state
 * while a part of the turn is still the desk's to answer. Null where nothing was owed, so an empty
 * reply is a meant silence and no composer failure: a turn whose every part is held owes no words
 * whatever notes came with it, which is what keeps a correct silence off Ben's desk as a false
 * "composer failed" card (the a3/k3 failure of 23 Sep 2026), while a part left unheld keeps the
 * note owing, which is what makes silence on the two-part turn the failure it is (R10-2). Two things
 * are owed even on a turn whose every part is held: a lane's answer to a question it names itself
 * (`answersItsOwnQuestion`), and the booked date beside a held change to it (`heldByADateChangeAlone`).
 */
function owed(input: ComposeInput): Owed | null {
  if (input.fixedLines.length) return { words: OWED_FIXED_LINE, brief: 'the fixed lines you are given' };
  // The read-back of a change of details is a whole answer on its own (answer 253): the composer may leave it to go alone.
  // A line the desk adds after the reply is said whatever the composer writes, so the brief does not press for words beside it.
  if (input.after || (input.ask && input.ask.kind !== 'read_back'))
    return { words: OWED_FIXED_LINE, brief: null };
  if (input.specialists.some((s) => s.specialist === 'scoping' && s.proposal.nextQuestion))
    return {
      words: 'the question Scoping named for this turn',
      brief: 'the one question the proposal below names for this turn',
    };
  const handed = input.specialists
    .flatMap((s) => (s.notes ?? []).map((note) => ({ lane: s.specialist, note })))
    .filter(({ note }) => noteOwesWords(note) && !noteIsHeld(note, input));
  const ofNote = ({ lane, note }: { lane: string; note: LaneNote }): Owed => ({
    words: `the ${note.kind} note it was handed`,
    brief: noteToSay(lane, note),
    note: true,
  });
  const named = handed.find(({ note }) => answersItsOwnQuestion(note, input));
  if (named) return ofNote(named);
  const { parts, held } = heldPartsOf(input.file, input.turn);
  if (held.length && held.length === parts.length) {
    const standing = heldByADateChangeAlone(input, parts)
      ? handed.find(({ note }) => note.kind === 'booked_date')
      : undefined;
    return standing ? ofNote(standing) : null;
  }
  return handed[0] ? ofNote(handed[0]) : null;
}

export function owedWords(input: ComposeInput): string | null {
  return owed(input)?.words ?? null;
}

/** Whether the brief names a lane's note as still the composer's to say beside a part of this turn held: its words are owed even where an earlier message said the same. */
export function owesANote(input: ComposeInput): boolean {
  return !!owed(input)?.note && heldPartsOf(input.file, input.turn).held.length > 0;
}

/**
 * The questions on the turn that nothing holds (lexicon.ts `turnParts`, `isQuestion`). Each is the
 * desk's to answer: a lane that could not would have held it. So the brief names them, and a reply
 * that comes back empty over one is sent back once (`emptySentBack`); empty a second time, the desk
 * holds the question for Ben, so the customer's silence is never the composer's alone.
 */
export function openQuestions(input: Pick<ComposeInput, 'file' | 'turn'>): string[] {
  return heldPartsOf(input.file, input.turn).unheld.filter(isQuestion);
}

/**
 * What an empty reply is sent back with, once (Contract 3's one retry), or null where the silence
 * was the desk's own reading: something it had been handed to say (`owedWords`), or a question on
 * the turn that nothing holds (`openQuestions`). A turn whose every part is held, with nothing
 * owed, is sent back with nothing: that silence is the hold's, not the composer's.
 */
export function emptySentBack(
  res: { output: { reply: string } | null; error?: string | null },
  input: ComposeInput,
): string | null {
  const nothingOfHeld = input.held ? ', and nothing about the held part' : '';
  if (emptyOverOwed(res)) {
    const toSay = owed(input)?.brief;
    return `your reply was empty, and ${toSay ? `${toSay} is still yours to say on this turn` : `this turn is owed a reply (${res.error})`}: write it${nothingOfHeld}`;
  }
  if (!res.output || res.output.reply !== '') return null;
  const open = openQuestions(input);
  if (!open.length) return null;
  return `your reply was empty, and nothing holds ${open.map((q) => `"${q}"`).join(', ')}: answer it from the facts and the notes above, within what the notes allow${nothingOfHeld}. Only if nothing you were given answers it, reply with nothing again, and it goes to a person`;
}

/**
 * The desk's own reading, before the composer runs, that the brief leaves it nothing to say: the
 * thread is held, nothing is owed (`owedWords`) and every part of the turn is held. Only then is the
 * turn's silence foreseen, so nothing that would suggest a reply is coming (the WhatsApp typing
 * indicator) is shown. A held turn with anything else to answer is not this: it gets a reply.
 */
export function silenceForeseen(input: ComposeInput): boolean {
  if (!input.held || owedWords(input) !== null) return false;
  const { parts, held } = heldPartsOf(input.file, input.turn);
  return held.length > 0 && held.length === parts.length;
}

/** A lane's notes as the composer reads them. */
export function laneNoteLines(notes: readonly LaneNote[] | undefined): string[] {
  return (notes ?? []).map(laneNoteLine);
}

/**
 * What the composer is told a photo shows: the plain opening of its description, without the parts
 * written for Ben's eyes (`Defects:`, `Text seen:`, `Not shown:`, the confidence; server/spine/tools/
 * describe-video.ts formatDescription). A reply mentions one light detail of a photo (behaviour.md
 * answer 92), never an inspection report, a brand read off a box or work nobody asked for.
 */
export function lightPhotoSummary(description: string): string {
  return description
    .split(/\s*\b(?:Defects|Text seen|Not shown):/)[0]!
    .replace(/\s*\(confidence \w+\)\s*$/i, '')
    .trim();
}

const RE_TEXT_SEEN = /\bText seen:\s*(.*?)\.?(?=\s*(?:Not shown:|\(confidence\b|$))/;
const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);

/**
 * The words a photo showed that nobody on the thread wrote: what the photo model read off a box or a
 * label (`Text seen:`), less every word a customer typed. A brand is only ever one of these, and it
 * also rides into the opening sentence and into a job detail the specialist took from the photo, so
 * the composer is shown neither (answer 92: never a brand the customer did not mention).
 */
export function unmentionedPhotoText(file: CaseFile): Set<string> {
  const descriptions = [
    ...file.turns.flatMap((t) => t.media.map((m) => m.description?.description ?? '')),
    ...file.facts.filter((f) => f.source.kind === 'media_description').map((f) => f.value),
  ];
  const read = descriptions.flatMap((d) => words(RE_TEXT_SEEN.exec(d)?.[1] ?? ''));
  const typed = new Set(
    turnsAsRead(file)
      .filter((t) => t.direction === 'inbound')
      .flatMap((t) => words(t.body ?? '')),
  );
  return new Set(read.filter((w) => !typed.has(w)));
}

function withoutWords(text: string, drop: Set<string>): string {
  if (!drop.size) return text;
  return text
    .split(/(\s+)/)
    .filter((piece) => {
      const w = words(piece);
      return !(w.length && w.every((x) => drop.has(x)));
    })
    .join('')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?)])/g, '$1')
    .trim();
}

/** Said of a photo or video no description came back for, so the composer does not invent what it shows. */
const NOT_SEEN = 'not seen by you';

/**
 * A turn's media as the thread shows it: "[1 photo and 1 video: photo, <what it shows>; video, <what it shows>]".
 * One the vision model could not describe is marked as not seen ("[1 video, not seen by you]").
 */
function mediaFor(media: TurnMedia[], unmentioned: Set<string>): string {
  const mixed = new Set(media.map((m) => m.kind)).size > 1;
  const shown = media
    .filter((m) => m.description)
    .map(
      (m) =>
        `${mixed ? `${m.kind === 'image' ? 'photo' : 'video'}, ` : ''}${withoutWords(lightPhotoSummary(m.description!.description), unmentioned).replace(/\.$/, '')}`,
    );
  const unseen = media.filter((m) => !m.description);
  if (!shown.length) return ` [${mediaCountLabel(media)}, ${NOT_SEEN}]`;
  if (unseen.length) shown.push(`${mediaCountLabel(unseen)} ${NOT_SEEN}`);
  return ` [${mediaCountLabel(media)}: ${shown.join('; ')}]`;
}

function threadFor(file: CaseFile, turn: Turn, unmentioned: Set<string>): string {
  return turnsAsRead(file)
    .slice(-16)
    .map((t) => {
      const media = t.media.length ? mediaFor(t.media, unmentioned) : '';
      const said = [`${t.body}${media}`.trim(), voiceNoteNote(t), mediaFailedNote(t)]
        .filter(Boolean)
        .join(' ');
      return `${isTurnOf(t, turn) ? '>> ' : ''}${t.direction === 'inbound' ? (file.parties.find((p) => p.personId === t.partyId)?.name ?? 'customer') : 'you'}: ${said}`;
    })
    .join('\n');
}

/** A turn Scoping did not run on owes thanks for its own described media, unless the thread's media is thanked for already (guards.ts `checkAskLedger`). */
export function mediaThanksOwedOnTurn(file: CaseFile, turn: Turn): boolean {
  return turn.media.some((m) => m.description) && !file.ledger.find((l) => l.subject === 'media')?.thankedAt;
}

/** Ben's lines the desk adds after the composed reply, in the order it adds them: his own line last, where its sign-off closes the message. */
export function appendedLines(input: Pick<ComposeInput, 'after' | 'lateAck' | 'ask'>): FixedLine[] {
  return [input.lateAck, input.ask, input.after].filter((l): l is FixedLine => !!l);
}

/** The WhatsApp bubbles those lines take, measured the way the render measures them. */
export function appendedBubbles(lines: readonly FixedLine[]): number {
  return lines.reduce((n, l) => n + countedBubbles(renderWhatsApp(l.text).bubbles), 0);
}

/** The characters those lines take in a text message, with the blank line ahead of each. */
export function appendedChars(lines: readonly FixedLine[]): number {
  return lines.reduce((n, l) => n + l.text.length + 2, 0);
}

export function buildComposerUser(input: ComposeInput): string {
  const { file, party, turn, route, specialists, fixedLines } = input;
  const proposal = specialists.find((s) => s.specialist === 'scoping')?.proposal ?? null;
  // Question subjects only: the ledger also carries markers for things done once per thread, which are nothing to ask about.
  const neverAsk = file.ledger
    .filter(
      (l) =>
        l.askedAt &&
        (ASK_SUBJECTS as readonly string[]).includes(l.subject) &&
        !(proposal?.nextQuestion?.subject === l.subject),
    )
    .map((l) => l.subject);
  const declined = file.facts.filter((f) => f.key === 'media_declined' && /true/i.test(f.value)).length
    ? ['media']
    : [];
  const lines: string[] = [];
  if (input.held) {
    // What is held is named in the customer's own words, part by part, so the composer knows which part to leave alone and which it still answers.
    const { held: heldParts } = heldPartsOf(file, turn);
    // A part a lane answers by name is not listed as held: that answer is still the composer's to give (`answersItsOwnQuestion`).
    const answered = specialists
      .flatMap((s) => s.notes ?? [])
      .flatMap((n) =>
        noteOwesWords(n) &&
        !noteIsHeld(n, input) &&
        answersItsOwnQuestion(n, input) &&
        'asked' in n &&
        typeof n.asked === 'string'
          ? [n.asked]
          : [],
      );
    const silent = heldParts.filter((p) => !answered.some((a) => partHeldBy(p, a)));
    const asked = Array.from(
      new Set([
        ...silent,
        ...file.held
          .filter((i) => i.turnId === turn.id && i.asked && !heldParts.some((p) => partHeldBy(p, i.asked)))
          .map((i) => i.asked),
      ]),
    ).map((a) => `"${a}"`);
    // The brief says what the desk will judge an empty reply by (`owedWords`, `openQuestions`): what is still the composer's to say is
    // named, so "reply with nothing" is never read over a booked date or a quote figure a lane handed it. The open questions are named
    // only where nothing more exact is owed: beside a note a lane handed, the note is the answer.
    const toSay = owed(input)?.brief ?? null;
    const open = toSay ? [] : openQuestions(input);
    const rest = toSay
      ? `Still yours to say on this turn: ${toSay}. So this reply is not empty: say that${heldParts.length ? ', even where an earlier message of yours said the same,' : ''} and nothing else about the held part.`
      : open.length
        ? `Still yours to answer on this turn: ${open.map((q) => `"${q}"`).join(', ')}. Answer it from the facts and the notes below, within what the notes allow; the reply is empty ("") only if nothing you are given answers it.`
        : 'Answer only what else the turn asks from the facts; if nothing else needs an answer, the reply is empty ("").';
    lines.push(
      `Part of this thread is held for a person, who will answer it themselves${asked.length ? `: ${asked.join(', ')}` : ''}. Say nothing about the held part, even where a fact or a note below would answer it: no words about it at all, not an acknowledgement of the question, not "good question", not "that one's for Ben", no promise that anyone will confirm, check or come back, no mention that it is being looked at, and no mention of Ben, the office or a colleague. Reply as if it had never been asked. ${rest}`,
      '',
    );
  }
  lines.push(
    `Customer: ${party.name ?? 'unknown name'}. Stage: ${file.stage}. Prefers text only: ${party.prefersText ? 'yes' : 'no'}.`,
  );
  lines.push(
    ...composerChannelLines(file, party, turn, input.now ?? new Date(), input.channel, input.reserved),
  );
  lines.push('Thread, oldest first (the turn to reply to is marked >>):');
  const unmentioned = unmentionedPhotoText(file);
  lines.push(threadFor(file, turn, unmentioned));
  lines.push('');
  // Ben's own facts carry the admin price screen and internal notes: they never reach the composer.
  // A diary or customer-record fact is only citable while this run looked it up: an older booked date or
  // invoice balance was true when it was written and may have moved since, so it is left off the list
  // rather than dangled and refused.
  const lookedUp = new Set(specialists.flatMap((s) => s.factIds));
  // A quote figure the quote has moved on from (a price before a reissue) is left off too.
  const citable = customerVisibleFacts(file).filter(
    (f) => (!isReadThisRunOnly(f) || lookedUp.has(f.id)) && !isSupersededFigure(file, f),
  );
  lines.push('Facts on the file (id: key = value):');
  lines.push(
    citable.length
      ? citable
          .map(
            (f) =>
              `${f.id}: ${f.key} = ${f.source.kind === 'media_description' ? withoutWords(lightPhotoSummary(f.value), unmentioned) : f.source.kind === 'thread' ? withoutWords(f.value, unmentioned) : f.value}`,
          )
          .join('\n')
      : '(none yet)',
  );
  lines.push('');
  lines.push(
    `Turn kind: ${route.turnKind}. Subjects: ${route.subjects.join(', ')}. Exceptions: ${route.exceptions.join(', ') || 'none'}.`,
  );
  if (turn.media.length)
    lines.push(`Media received on this turn: ${mediaCountLabel(turn.media)}. Analysis may still be pending.`);
  // Greet once per conversation (T11): whether anything has already gone to them on this file is read from the thread, not left to the model.
  // On email the sender writes the greeting.
  if (composerChannelFor(party, turn, input.now ?? new Date(), input.channel) !== 'email')
    lines.push(
      file.turns.some((t) => t.direction === 'outbound' && t.partyId === party.personId)
        ? `Greeting: you have already written to them in this conversation, so no greeting: start with ${input.late ? 'the acknowledgement of the wait below' : 'the substance'}.`
        : 'Greeting: this is your first message in this conversation; greet them once, briefly.',
    );
  // A late reply opens by acknowledging the wait (answer 241, T16). The sentence is the composer's own and is guarded like any other.
  if (input.late)
    lines.push(
      `This reply is late: the message marked >> came in ${input.late.waited === 'days' ? 'more than a day' : 'more than an hour'} ago and has had no answer until now. Open the reply by acknowledging the wait in a few words of your own, such as "Sorry for the slow reply", in its first bubble, straight after any greeting and before anything else, and in the same bubble as what follows it, never a bubble of its own. Say nothing about how long it has been (no duration, no day, no date, no time), give no reason or excuse for the wait, promise nothing about being quicker, and never say that anyone will come back, check or be in touch. Its words count in the length you are given, so keep it to a few words.${input.reserved ? ' The line the desk writes goes straight after your acknowledgement, not ahead of it, so make the acknowledgement a sentence of its own.' : ''} If nothing else in the turn is yours to answer, the reply is still empty: the acknowledgement never goes on its own.`,
    );
  if (!file.intent && !file.job.type)
    lines.push(
      'Their intent is not clear yet. Stay warm and neutral: ask how you can help. Do not ask what work they want, their postcode or for photos. Do not offer a call.',
    );
  if (proposal) {
    lines.push('Proposal from Scoping:');
    const q = proposal.nextQuestion;
    // A returning person is never asked what the job is as if they were new (answer 148): with their earlier job or quote speakable, the job question asks whether this is about that, whatever Scoping still lists as unknown.
    const returning = !file.job.type && citable.some((f) => f.source.kind === 'person_context');
    const question = q
      ? q.subject === 'timeframe'
        ? 'their timeframe, lightly: "Is this urgent or any time in the next couple of weeks?". Their answer is optional and does not hold up the quote; promise no date'
        : q.subject === 'anything_else'
          ? `whether that is everything, in these words: "${JOB_LIST_QUESTION}"`
          : q.subject === 'postcode'
            ? 'their location (postcode)'
            : q.subject === 'media'
              ? 'a photo, if easy, once'
              : returning
                ? 'whether this is about their earlier job or quote, naming it from the earlier_ facts, or something new; never ask what the job is as if they were new'
                : `the job: ${q.unknowns.length > 1 ? `only one of these, the one that matters most, and leave the rest for later turns: ${q.unknowns.join('; ')}` : (q.unknowns[0] ?? 'more detail')}`
      : null;
    if (question)
      lines.push(
        `- this turn: ask one question about ${question}. This question is required: empathy or acknowledgement may lead, but cannot be the whole reply.`,
      );
    else if (
      proposal.ready &&
      !input.saidAgain &&
      !['short_pause', 'promise_of_more', 'not_ready', 'acknowledgement'].includes(route.turnKind)
    )
      lines.push(
        '- this turn: wrap up, nothing is left to ask; the job and the location are known, so say you will put the quote together and send it over. This closes something: end your last bubble with the sign-off',
      );
    else
      lines.push(
        '- this turn: an acknowledgement only, no question: one short bubble of a few words, about 60 characters, no sign-off, and nothing your last message already said',
      );
    if (question)
      lines.push(
        "- a question keeps the conversation going: no sign-off; at most two bubbles and about 230 characters, any photo mention inside the question's bubble",
      );
    lines.push(`- offer a call: ${proposal.offerCall ? 'yes' : 'no, do not mention calling'}`);
    lines.push(
      `- mention photos once: ${proposal.mentionPhotos ? `yes, say a photo would help if easy, not as a question${question ? ", at the end of the question's bubble" : ''}` : 'no'}`,
    );
    // With nothing described there is no light detail to mention (answer 92), and any detail would be made up.
    const mediaTurn = turn.media.length
      ? turn
      : file.turns.findLast(
          (t) => t.direction === 'inbound' && t.partyId === turn.partyId && t.media.length > 0,
        );
    const seen = !!mediaTurn?.media.some((m) => m.description);
    lines.push(
      `- thank for media: ${!proposal.thankForMedia ? 'no' : seen ? 'yes' : `yes, but it is ${NOT_SEEN} (no description came back): thank for it plainly and do not say what it shows`}`,
    );
  }
  // A photo or video is described on the turn it arrives on at any stage (`§mcp` Scoping's describe
  // media row, X17), so a turn Scoping did not run on still has one to mention: with no proposal to
  // carry the instruction, it is given here, in the same terms (answer 92).
  else if (turn.media.some((m) => m.description))
    lines.push(
      `- the customer sent ${mediaCountLabel(turn.media)} on this turn: ${mediaThanksOwedOnTurn(file, turn) ? 'thank them for it once and mention' : 'it is thanked for already, so do not thank them again; mention'} one light detail of what it shows in a few natural words, the way a person glancing at it would. Never describe it in full, and never name a defect, damage, wear, a brand, a model or a condition the customer did not mention themselves.`,
    );
  const never = Array.from(new Set([...neverAsk, ...declined]));
  if (never.length)
    lines.push(
      `Never ask again (already asked or declined): ${never.map((s) => (s === 'media' ? 'photos or video' : s === 'access' ? 'parking' : s === 'someone_in' ? 'whether someone will be in' : s)).join(', ')}.`,
    );
  // A thing is thanked for once a thread, whatever the subject (`§drift` row 116): the ledger's thanked
  // subjects are named so the first draft never thanks again, since the ask-ledger guard would refuse it.
  // Media stands under its own line above when this turn's proposal is to thank for it.
  const thankedFor = file.ledger
    .filter(
      (l) =>
        l.thankedAt &&
        THANKS_SUBJECTS.includes(l.subject) &&
        !(l.subject === 'media' && proposal?.thankForMedia),
    )
    .map((l) => THANKS_LABELS[l.subject] ?? l.subject);
  if (thankedFor.length)
    lines.push(`Already thanked for, so never thank for it again in any words: ${thankedFor.join(', ')}.`);
  // A photo already asked for is not asked for again in passing either: the ask ledger guard refuses any reply that names one as wanted.
  if (never.includes('media') && !proposal?.thankForMedia)
    lines.push('Do not ask for a photo or video in this reply, or say one would help.');
  // Scoping's own notes go under its proposal: what the shared read server gave it, the earlier
  // job on a returning person's number and a reviewed row answering a question about the business
  // asked inside this turn (X15). Every other lane's follow.
  for (const s of specialists)
    if (s.notes?.length) {
      lines.push(`Notes from ${s.specialist} (facts with their sources):`);
      for (const b of laneNoteLines(s.notes)) lines.push(`- ${b}`);
    }
  // R2 left the turn's price words to the quote (answer 164): that is the answer, whether or not a lane
  // has a note on it, since Quoting says nothing on a file with no job it has recorded.
  if (route.moneyBeforeQuote)
    lines.push(
      `They asked what it will cost and no quote exists yet: answer it by saying the price comes with the quote. No figure, amount or range (answer 23) and nothing about when (answer 89).${proposal?.nextQuestion ? '' : ' Ask them nothing else in this reply.'}`,
    );
  if (input.lateAck)
    lines.push(
      `The last photo or video in the thread came in earlier and this reply is late for it: a bubble is added after your reply saying "${input.lateAck.text}". Do not thank for it or mention it yourself, and answer the turn marked >> first.`,
    );
  if (input.ask?.kind === 'read_back')
    lines.push(
      `A line reading back the new detail they gave and asking them to confirm it is added after your reply as its own bubble. Do not repeat the detail, ask them to confirm it, or say it is changed or updated yourself.`,
    );
  else if (input.ask)
    lines.push(
      isCallOfferLine(input.ask)
        ? // The fixed invitation owns the call wording; it never replaces a ready quote.
          `A line about a call with Ben is added after your reply as its own bubble, as it is: "${input.ask.text}". Do not mention a call, ringing, the phone, photos, a day or a time yourself, and ask no question. Acknowledge what they said briefly. If the notes confirm a quote was drafted, say you are putting the quote together and will send it over. Do not suggest the quote depends on taking the call.`
        : `A question about where this job is, in Ben's own words, is added after your reply as its own bubble. Do not ask where the job is, for an address or for a postcode yourself.`,
    );
  if (input.after) {
    lines.push(
      input.after.kind === 'gas'
        ? `The customer also asked about work we do not take on. Ben's line about it is added after your reply, as it is: "${input.after.text}". Do not mention that work, gas or a Gas Safe engineer yourself, and do not sign off; answer the rest of the turn marked >> in one short bubble of under 150 characters with no blank line.`
        : `The customer also raised something Ben answers himself (a complaint, a refund or a doubt about us). Ben's line about it is added after your reply, as it is: "${input.after.text}". Do not mention it, apologise for it, answer it or refer to it in any way, and do not sign off; answer only the new work in the turn marked >> in one short bubble of under 150 characters with no blank line.`,
    );
  }
  const appended = appendedLines(input);
  if (appended.length) {
    const channel = composerChannelFor(party, turn, input.now ?? new Date(), input.channel);
    if (channel === 'whatsapp') {
      const taken = appendedBubbles(appended);
      lines.push(
        `Ben's lines added after your reply take ${taken} of the ${BUBBLE_CEILING} bubbles: use at most ${Math.max(1, BUBBLE_CEILING - taken)} ${BUBBLE_CEILING - taken > 1 ? 'bubbles' : 'bubble'} yourself.`,
      );
    } else if (channel === 'sms') {
      const taken = appendedChars(appended);
      lines.push(
        `Ben's lines added after your reply take ${taken} characters of that text message: keep your own words under ${Math.max(0, SMS_REPLY_BUDGET - (input.reserved ?? 0) - taken)} characters.`,
      );
    }
  }
  if (fixedLines.length) {
    lines.push("Fixed lines to include, in Ben's words:");
    for (const f of fixedLines) lines.push(`- ${f.text}`);
  }
  if (input.failures?.length) {
    lines.push('');
    lines.push('Your previous draft failed these checks; write it again without them:');
    for (const f of input.failures) lines.push(`- ${f}`);
    if (input.saidAgain)
      lines.push(
        '- no sign-off: what is left is a quick reply in the back-and-forth, whatever the notes above say',
      );
  }
  const shorten = input.shorten;
  if (shorten) {
    lines.push('');
    lines.push(
      shorten.channel === 'sms'
        ? shorten.wideChars.length
          ? `Your previous reply came to ${shorten.measured} SMS segments, over the ${shorten.ceiling} one text message may use, because it carries ${shorten.wideChars.join(' ')}: one character like that halves what a text message holds. Say the same in one text message without ${shorten.wideChars.length > 1 ? 'those characters' : 'that character'} (no emoji or symbols), under ${GSM7_MULTI * shorten.ceiling} characters. Previous reply:`
          : `Your previous reply came to ${shorten.measured} SMS segments, over the ${shorten.ceiling} one text message may use. Say the same in one text message under ${shorten.charBudget} characters. Previous reply:`
        : `Your previous reply came to ${shorten.measured} bubbles, over the ceiling of ${shorten.ceiling}. Say the same in at most ${shorten.ceiling} short bubbles, a blank line between them, each one or two sentences of at most ${BUBBLE_MAX_CHARS} characters: a longer one is split in two and counts as two. Previous reply:`,
    );
    lines.push(shorten.previous);
  }
  lines.push('');
  lines.push('Write the reply now.');
  return lines.join('\n');
}

/**
 * The signed words the composer is given to carry verbatim: each reviewed knowledge-base row a lane
 * handed it (`kb_answer`). The house rule on dashes governs the desk's own words, not these, and the
 * renderer is handed the same list (desk.ts), so they reach the customer as they were signed.
 */
export function signedWordsOf(input: Pick<ComposeInput, 'specialists'>): string[] {
  return input.specialists
    .flatMap((s) => s.notes ?? [])
    .flatMap((n) => (n.kind === 'kb_answer' ? [n.words] : []));
}

export function compose(input: ComposeInput, client: ModelClient): Promise<StructuredResult<ComposerOutput>> {
  return traceCompose(
    {
      turn: input.turn,
      lanes: input.route.subjects,
      fixedLines: input.fixedLines.map((l) => l.kind),
      retry: !!input.failures?.length || !!input.shorten,
    },
    () => composeOnce(input, client),
  );
}

async function composeOnce(
  input: ComposeInput,
  client: ModelClient,
): Promise<StructuredResult<ComposerOutput>> {
  const user = buildComposerUser(input);
  const res = await client.structured({
    role: 'composer',
    model: COMPOSER_MODEL,
    effort: 'medium',
    system: COMPOSER_SYSTEM,
    user,
    schema: composerOutputSchema,
    maxTokens: 2000,
  });
  if (res.output) {
    // Only facts the composer was shown count as cited; a made-up id, or one of Ben's own, is dropped.
    const known = new Set(customerVisibleFacts(input.file).map((f) => f.id));
    const keep = (ids: string[]) => Array.from(new Set(ids.filter((id) => known.has(id))));
    // The same under each sentence; and a source named under a sentence is a source of the reply, so the
    // reply-wide lists carry every id the sentences do and the send records them all (Contract 2, sends).
    res.output.sources = res.output.sources
      .filter((s) => s.sentence.trim())
      .map((s) => ({ sentence: s.sentence, factIds: keep(s.factIds), kbIds: Array.from(new Set(s.kbIds)) }));
    res.output.factIds = keep([...res.output.factIds, ...res.output.sources.flatMap((s) => s.factIds)]);
    res.output.kbIds = Array.from(
      new Set([...res.output.kbIds, ...res.output.sources.flatMap((s) => s.kbIds)]),
    );
    // The house rule holds whatever the model wrote: a dash used as punctuation becomes a comma, except in
    // the words of a reviewed row it was told to carry verbatim, which go as they were signed (answer 205).
    res.output.reply = withoutDashPunctuation(res.output.reply, signedWordsOf(input)).trim();
    // A closing reply's sign-off rides on its last bubble, even when the model set it apart with a blank line.
    res.output.reply = signOffOnLastBubble(res.output.reply);
    if (input.late) res.output.reply = waitAckJoined(res.output.reply);
    // An empty reply is a meant silence unless the desk gave the composer something to say (owedWords): only then is it a reply that did not come back.
    const unsaid = res.output.reply ? null : owedWords(input);
    if (unsaid) return { ...res, output: null, error: `${EMPTY_REPLY} over ${unsaid}`, failure: 'output' };
  }
  return res;
}

/**
 * Contract 4 - Guards and the approver slot. Deterministic code, no model (answer 30). Every
 * composed reply passes here before the sender. Only a composed reply: words a person typed on
 * Ben's board go straight to the sender under their own human approver (behaviour.md answers 43
 * and 145, human-reply.ts), because these guards exist to stop the composer inventing what Ben
 * himself is the source of. A message the desk wrote is a composed reply whoever licensed it, so
 * Ben's priced quote is composed here and checked here like any other (quoting/quoting-door.ts).
 *
 * Eleven guards, each checked against the file and each sentence of the reply (the page's `§drift`
 * row 107: "Per sentence, as the invariant says"; Contract 3's invariant, "Every sentence the composer
 * writes that asserts a figure, a date or a business fact carries a fact id or a knowledge-base id,
 * and the guards check each one"): the composer returns each such sentence with its own source
 * (composer.ts `sentenceSourceSchema`, `GuardInput.sources`), and the figure, date and business-claim
 * guards read a sentence against the facts listed under THAT sentence (`factsBehind`), never against
 * the reply's ids as a whole; a figure whose fact is listed under another sentence, or only
 * reply-wide, is refused and the sentence named. Only a reply nobody composed sentence by sentence
 * (a template, a fixed line, the quote delivery) is read against its reply-wide ids. The guards are:
 * figure, date/time/duration, commitment and
 * fault, business claim, disclosure, one reply, ask ledger, regulated, and the three the page adds
 * (`§contracts` Contract 4; `§boxes` "Guards & approver"): length (answer 160's budget and tone
 * rule T3), voice (tone rules T8 and T12) and held part (the ruling of 18 Sep 2026 read over the
 * composed words). The commitment guard is the phrase list plus a rule-based classifier in code,
 * both fail closed (X29, `§drift` row 112). The business-claim guard carries two rules: the
 * verbatim rail, which every cited knowledge-base row passes through whatever it is about, and the
 * widened claim lexicon under it (answer 140, "Widen it"), where a claim stands only on a reviewed
 * row, a fixed line or a cited fact of the file. Pass goes to the sender with the fact ids
 * attached; a first failure goes back to the composer once with the failures named; a second
 * failure holds for the approver with the failures, flagged as a refused reply, and nothing is
 * sent and no sendable draft exists (answer 185; desk.ts).
 *
 * The disclosure guard carries one rule the page does not state (`§contracts` Contract 4): no
 * sentence may carry an internal identifier of ours. It is defined by provenance and not by
 * grammar - the handles this conversation minted, read off the file (internal-strings.ts) - and
 * it is the class behind the 24 Sep 2026 leak of a fact id inside a price sentence, not a twelfth
 * guard and not a twelfth pattern.
 *
 * Ben's own words are never read by the content guards: a fixed line and a reviewed row's body are
 * taken out of the reply before the length, voice, commitment, claim, regulated and held-part guards
 * read what is left, so his nineteen-word gas line is never refused for its length and his "All the
 * best" is never refused for the word. The figure and date guards read the reply less his fixed lines
 * too: his signed lines stand as he wrote them, and the guards do not police them (answer 205).
 *
 * The approver slot is one function so the landlord service can attach without touching the
 * guards: Ben for a homeowner; for a tenant issue, later, the landlord's rules, then the landlord,
 * then Ben. A rule-based approver is a legal value from day one and has no rules yet.
 */
import {
  askedUnanswered,
  customerTurnUnanswered,
  everAsked,
  isReadThisRunOnly,
  isSupersededFigure,
  ledgerEntry,
  itemsAnsweredBy,
  releaseItems,
  sameApprover,
  type ApproverSlot,
  type CaseFile,
  type Fact,
  type Outcome,
  type Party,
  type Turn,
} from './case-file';
import { GUARD_NAMES, type GuardName, type GuardVerdict, type SentenceSource } from './desk-types';
import { isCallOfferLine, KB_BACKED, type FixedLine } from './fixed-lines';
import { SAFETY_LINES, isSafetyLine } from './safety-lines';
import { withoutDashPunctuation } from './dashes';
import {
  RE_BEN_COMES_BACK,
  RE_BUSINESS_CLAIM,
  RE_COMES_BACK,
  RE_COMMITMENT_OR_FAULT,
  RE_DATE_TIME_DURATION,
  RE_DISCLOSURE,
  RE_FIGURE,
  RE_THANKS_MEDIA,
  bannedWordMatch,
  comesBackMatch,
  contentWords,
  statesSupply,
  ordinalDays,
  partHeldBy,
  regulatedMatch,
  sentenceAsks,
  asksProposed,
  asksDayOfJob,
  sentencesOf,
  SUBJECT_WORDS,
  RE_ASKING,
  RE_DISMISSIVE,
  clausesOf,
  internalMechanicsMatch,
  thirdPersonMatch,
  turnParts,
  fullPostcodeIn,
  RE_JOB_PART,
  sentenceThanks,
  THANKS_LABELS,
  THANKS_SUBJECTS,
} from './lexicon';
import { recordedScope, scopeCurrent } from './scoping';
import { provenCarriedLocation } from './person-context';
import { dateChangeMatch } from './lane-matchers';
import { conversationItems, heldKindOf, type HeldKind } from './hold-reasons';
import { carriedHandle, checkedHandles } from './internal-strings';
import { BUBBLE_MAX_CHARS } from './render';
import { writtenWords } from './sign-off';
import { noteGuards } from './trace-notes';

export { GUARD_NAMES };

export interface KbRow {
  id: string;
  approvedWords: string;
  reviewed: boolean;
}

export interface GuardInput {
  file: CaseFile;
  party: Party;
  turn: Turn;
  reply: string;
  factIds: string[];
  kbIds: string[];
  /** Reviewed knowledge-base rows the composer cited, resolved by id (unknown ids are absent). */
  kbRows: KbRow[];
  fixedLines: FixedLine[];
  /** The ids of the facts the specialists looked up on this run. A date is only ever one of these: a fact from an earlier turn was true when it was written, and the diary may have moved since. Absent means none, so nothing dated passes. */
  lookedUp?: string[];
  /**
   * Each sentence's own source, as the composer returned them (composer.ts `sentenceSourceSchema`;
   * `§drift` row 107). Present, a figure, a date or a business claim passes only on a fact or row
   * listed under its own sentence, and the reply-wide `factIds` vouch for no sentence; the desk adds
   * an entry for the reissue sentence it puts ahead of the composer's words. Absent (null or left
   * out), the reply was not composed sentence by sentence - a template, a fixed line, the quote
   * delivery - and the reply-wide ids are read for every sentence.
   */
  sources?: readonly SentenceSource[] | null;
  /** The subject the specialist proposed asking this turn; the ledger records it after the send. */
  proposedSubject: string | null;
  /**
   * What the job question Scoping proposed for this turn asks about, in the lane's own words (`nextQuestion.unknowns`). The
   * question is the job being scoped, so its words are never a held part's subject: "do you also do gutters?" held with no row,
   * beside Scoping asking what gutter work is needed, once refused that question twice and nothing went (R1.8, 1 Oct 2026).
   */
  proposedUnknowns?: readonly string[];
  /**
   * What licensed this send. `customer_turn`, the default, is the desk answering a turn, and the
   * one-reply guard holds it to one reply per turn. `human_action` is a person acting on the
   * thread - Ben pressing send on the price screen - which is a fresh licence to speak, not the
   * desk speaking twice off one message. The words are still composed, so the other seven run
   * over them unchanged.
   */
  prompted?:
    | 'customer_turn'
    | 'human_action'
    | 'call_offer_nudge'
    | 'call_take_back'
    | 'emergency_callback'
    | 'emergency_beside';
  /**
   * The quotes a figure may be read from right now (quoting/quoting-tools.ts liveFigureQuotes).
   * A cited quote line whose quote is not in here is refused: facts are append-only, so a revoked,
   * superseded or expired quote's figures stay on the file and must not be repeated.
   */
  liveQuoteRefs: ReadonlySet<string>;
  /**
   * The composer's own words, where the reply carries more than them (a reissue sentence ahead
   * of them, the gas line or a late thanks after them). The length, voice, held-part and
   * engagement checks read these; absent, they read the reply itself. Ben's fixed lines and any
   * reviewed row's body are taken out either way (`ownWords`).
   */
  composed?: string | null;
  /**
   * Which of answer 160's budgets this reply is held to (`LENGTH_BUDGET`); absent, no budget
   * applies: a fixed-line-only reply is Ben's words, and a delivery he licensed carries a link.
   */
  shape?: ReplyShape | null;
  /**
   * Who wrote the words. Absent, the desk's composer, and every guard reads as it always has.
   * `handyman` is the assigned handyman's own message (ruling 262, `checkPersonMessage`): the
   * safety checks still run. Bringing a thing to this job, a clock time or a same-day arrival,
   * how the work is going, and a polite sign-off are his to say. A price off the quote, another
   * day than the booked one, a guarantee, a claim about the business, regulated work, a contact
   * detail and a day-of-job question before the job is booked are still refused.
   */
  speaker?: 'handyman';
}

/**
 * The three shapes of answer 160 ("Ben's own lengths"; tone rule T2): an acknowledgement is one
 * bubble of about 60 characters; an answer or a question at most two bubbles and about 230 in all;
 * three bubbles only when two things are answered.
 */
export type ReplyShape = 'acknowledgement' | 'one_thing' | 'two_things';
export const LENGTH_BUDGET: Record<ReplyShape, { bubbles: number; chars: number }> = {
  acknowledgement: { bubbles: 1, chars: 60 },
  one_thing: { bubbles: 2, chars: 230 },
  two_things: { bubbles: 3, chars: 3 * BUBBLE_MAX_CHARS },
};
/**
 * How far "about" bends before the guard refuses (design choice: the page says "about 60", "about
 * 230" and "about fifteen words", and a guard needs a line). A quarter over the budget is still
 * about it; the composer is told the budget itself, so the retry aims at the budget and only a
 * reply still well over it is refused. Sentences: tone rule T3's "about fifteen words at most"
 * refuses at over twenty.
 */
export const ABOUT = 1.25;
export const SENTENCE_WORDS = 15;
export const SENTENCE_WORDS_CEILING = 20;

export interface GuardOutcome {
  ok: boolean;
  guards: Record<GuardName, GuardVerdict>;
  /** The failures, named, for the composer's second attempt and for the hold. */
  failures: string[];
}

const pass = (): GuardVerdict => ({ result: 'pass', note: null });
const fail = (note: string): GuardVerdict => ({ result: 'fail', note });

function normaliseFigure(s: string): string {
  return s
    .replace(/[£,\s]/g, '')
    .replace(/(?:pounds?|quid|gbp)$/i, '')
    .replace(/p$/i, '');
}

function citedFacts(input: GuardInput): Fact[] {
  const ids = new Set(input.factIds);
  return input.file.facts.filter((f) => ids.has(f.id));
}

/** A sentence as the sources are matched on it: lower case, letters, digits and the pound sign, one space. */
function sentenceKey(s: string): string {
  return plainText(s)
    .toLowerCase()
    .replace(/[^a-z0-9£]+/g, ' ')
    .trim();
}

/**
 * The facts standing behind one sentence (`§drift` row 107). With `sources`, those listed under the
 * entry whose sentence is this one: the composer's copy of it is matched on the words, one inside the
 * other, so a dash the desk rewrote, a trailing full stop or a bubble break never parts them, and one
 * entry that copied two sentences stands behind both. Without `sources`, every fact the reply cites.
 */
function factsBehind(input: GuardInput, sentence: string): Fact[] {
  if (!input.sources) return citedFacts(input);
  const key = sentenceKey(sentence);
  if (!key) return [];
  const ids = new Set(
    input.sources
      .filter((s) => {
        const k = sentenceKey(s.sentence);
        return !!k && (key.includes(k) || k.includes(key));
      })
      .flatMap((s) => s.factIds),
  );
  return input.file.facts.filter((f) => ids.has(f.id));
}

/** Where a fact for the sentence is wanted, for a guard's note: under its own sentence when the sources are read, else among the reply's. */
function underSentence(input: GuardInput): string {
  return input.sources ? ', listed under its own sentence in sources' : '';
}

/** Quotes and dashes as the desk sends them, so a line is found in the reply however it was typed; the words and their case are kept. */
function plainText(s: string): string {
  return withoutDashPunctuation(s)
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\r\n/g, '\n');
}

/** The reviewed rows the reply cites, with their words. */
function citedRows(input: GuardInput): KbRow[] {
  return input.kbRows.filter((r) => r.reviewed && input.kbIds.includes(r.id) && r.approvedWords.trim());
}

/**
 * The words the desk itself wrote: the composer's (or the reply's) less the greeting and sign-off
 * wrapped round a send (`writtenWords`, which the per-send measure reads too), less
 * each fixed line and each cited reviewed row, which are Ben's. Whitespace and paragraph breaks
 * are kept, so bubbles can still be counted. Ben's own words are never judged by the content
 * guards (answers 43, 89, 145).
 */
export function ownWords(input: GuardInput): string {
  let text = plainText(writtenWords(input.composed ?? input.reply));
  const theirs = [...input.fixedLines.map((f) => f.text), ...citedRows(input).map((r) => r.approvedWords)]
    .map((t) => plainText(writtenWords(t)))
    .filter((t) => t.trim());
  for (const t of theirs) {
    const line = t.trim();
    let i = text.toLowerCase().indexOf(line.toLowerCase());
    while (i !== -1) {
      text = `${text.slice(0, i)} ${text.slice(i + line.length)}`;
      i = text.toLowerCase().indexOf(line.toLowerCase());
    }
  }
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

/** The desk's own sentences, as `ownWords` leaves them. */
export function ownSentences(input: GuardInput): string[] {
  return sentencesOf(ownWords(input))
    .map((x) => x.trim())
    .filter((x) => /[a-z0-9]/i.test(x));
}

/** The reply with the given lines taken out, as written and as the renderer spells them. */
function lessLines(reply: string, lines: readonly FixedLine[]): string {
  return lines.reduce(
    (text, f) =>
      [f.text, plainText(f.text)].reduce(
        (t, line) => (line.trim() ? t.split(line.trim()).join('\n') : t),
        text,
      ),
    reply,
  );
}

/**
 * The reply less Ben's fixed lines, which he signed and which go as he wrote them (answer 205): the
 * figure and date guards stop the desk inventing what Ben is the source of, so they read only the
 * desk's own words beside his lines. A figure or a day in his line is his. So is the read-back of a
 * change of details (answer 253): the number in it is the customer's own house number or phone, and a
 * street named for a month is still their street. The call offer's lines are left out too: their days
 * and times are the free call slots this run read from the booked calls (desk/call-offer.ts), which is
 * the source the guards would otherwise ask for. So is an emergency's reply (ruling 279): its "now" and
 * the business's own number are the safety line's and the business's.
 */
function lessFixedLines(input: GuardInput): string {
  const less = lessLines(
    input.reply,
    input.fixedLines.filter(
      (f) =>
        f.kind === 'read_back' ||
        isCallOfferLine(f) ||
        (f.kind === 'safety' && isSafetyLine(f.text)) ||
        f.kind === 'emergency' ||
        (f.kind !== 'same_address' && f.kind !== 'details_answer' && KB_BACKED.has(f.kind)),
    ),
  );
  // A reviewed knowledge-base row the reply cites is Ben's signed words, as in `ownWords`: the offer's
  // entry names a minimum, a size and a closing day, which the record behind it holds.
  return citedRows(input).reduce(
    (text, row) =>
      [row.approvedWords, plainText(row.approvedWords)].reduce(
        (t, words) => (words.trim() ? t.split(words.trim()).join('\n') : t),
        text,
      ),
    less,
  );
}

export function checkFigure(input: GuardInput): GuardVerdict {
  const reply = lessFixedLines(input);
  if (!RE_FIGURE.test(reply)) return pass();
  // A quote figure counts only while its quote is live and it is that line's current amount: the
  // price before a reissue is still on the file, and must not be repeated.
  // A figure read from the customer's CRM record (an invoice) counts only as this run read it.
  const looked = new Set(input.lookedUp ?? []);
  const liveFigures = (facts: readonly Fact[]) =>
    new Set(
      facts
        .filter((f) =>
          f.source.kind === 'quote_line'
            ? input.liveQuoteRefs.has(f.source.quoteRef) && !isSupersededFigure(input.file, f)
            : f.source.kind === 'customer_record' && (!isReadThisRunOnly(f) || looked.has(f.id)),
        )
        .map((f) => normaliseFigure(f.value)),
    );
  // Each sentence carries its own source (`§drift` row 107): every figure in a sentence must be one a line or
  // record standing behind THAT sentence gives (`factsBehind`), and the sentence is named.
  for (const sentence of sentencesOf(reply)) {
    const figures = allOf(RE_FIGURE, sentence);
    if (!figures.length) continue;
    const allowed = liveFigures(factsBehind(input, sentence));
    const bad = figures.filter((m) => !allowed.has(normaliseFigure(m)));
    if (bad.length)
      return fail(
        `a figure appears that is not a line of the live quote or a customer record${underSentence(input)}: ${bad.join(', ')} (in "${sentence}")`,
      );
  }
  return pass();
}

/**
 * Whole words only: "the 5 September" must not ride in on a cited "25 September 2026", so the
 * match has to sit in the diary value with a non-word character, or nothing, on either side.
 */
function saysWhole(value: string, match: string): boolean {
  for (let i = value.indexOf(match); i !== -1; i = value.indexOf(match, i + 1)) {
    const before = value[i - 1];
    const after = value[i + match.length];
    if (!/\w/.test(before ?? '') && !/\w/.test(after ?? '')) return true;
  }
  return false;
}

function allOf(re: RegExp, text: string): string[] {
  return Array.from(text.matchAll(new RegExp(re.source, 'gi'))).map((m) => m[0]);
}

/**
 * Bringing or carrying a thing to this job: "I will bring the worktop". A policy in the same
 * sentence is still a claim about the business ("we always bring", "our own", "fully insured").
 * The match is the lexicon's, which stops on the verb, so "always" never reaches this shape.
 */
function ordinaryJobBring(sentence: string, match: string): boolean {
  if (!/^(?:i|we)\s+(?:(?:will|can|just|also)\s+)?(?:bring|brings|carry|carries)$/i.test(match.trim()))
    return false;
  return !/\b(?:usually|normally|generally|typically|always|never|our own|supplied|included|cover|covered|insurance|insured|liability|experience|years|trade|qualified|certified|registered|accredited|guarantee|warranty)\b/i.test(
    sentence,
  );
}

/** The first business-claim hit, skipping a handyman's ordinary bring. */
function businessClaimHit(sentence: string, handyman: boolean): string | null {
  if (!handyman) return RE_BUSINESS_CLAIM.exec(sentence)?.[0] ?? null;
  for (const match of sentence.matchAll(new RegExp(RE_BUSINESS_CLAIM.source, 'gi'))) {
    if (!ordinaryJobBring(sentence, match[0])) return match[0];
  }
  return null;
}

/**
 * A clock time or a same-day span. "at 9am", "around 9:30", "this afternoon", "20 minutes", "in
 * two hours" (twelve at most). A weekday, a calendar date, "tomorrow", "tonight", "next week" or a
 * longer lead time is not this: moving a visit goes through the diary.
 */
function handymanArrivalTime(match: string): boolean {
  const text = match.trim();
  return (
    /^(?:(?:at|by|from|around|about)\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm|o'?clock)?$/i.test(text) ||
    /^(?:later today|this (?:morning|afternoon|evening))$/i.test(text) ||
    /^(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|half a|couple of|few)\s+(?:mins?|minutes?)$/i.test(
      text,
    ) ||
    /^(?:[1-9]|1[0-2]|a|an|one|two|three|four|five|six|seven|eight|nine|ten|half a|couple of|few)\s+(?:hours?|hrs?)$/i.test(
      text,
    ) ||
    /^(?:within|in)\s+(?:[1-9]|1[0-2]|a|an|one|two|three|four|five|six|seven|a couple of|a few)\s+hours?$/i.test(
      text,
    )
  );
}

/** Saying this visit is nearly done. A guarantee, a fix or replace promise and "come back" are not this. */
const RE_HANDYMAN_PROGRESS = /\b(?:finish|complete|have (?:it|this|that) done|get (?:it|this|that) done)\b/i;

/** His arrival on the booked day: "I'll be there", "I can come round", "I will be out". */
const RE_HANDYMAN_VISIT = /\bi(?:'ll| will| can) (?:be (?:there|round|out)|come (?:round|out))\b/i;

/** A same-day marker: a clock time, today, this morning, on my way, running late, in a few minutes. */
const RE_SAME_DAY =
  /\b(?:(?:at|around|about|by) \d{1,2}(?::\d{2})?(?:\s*(?:am|pm|o'?clock))?|\d{1,2}(?::\d{2})?\s*(?:am|pm)|today|this (?:morning|afternoon|evening)|on my way|running late|(?:in|within) (?:\d+|a|a few|a couple of|one|two|three|four|five|ten|fifteen|twenty|thirty) min(?:ute)?s?)\b/i;

/** A time reference that names, or may name, another day. */
const RE_OTHER_DAY = /\b(?:days?|weeks?|weekend|months?|tomorrow|tonight|hours?|hrs?|instead|first thing)\b/i;

/** A visit sentence stays on the booked day: a same-day marker, and every time it names is one. */
function sameDayVisit(sentence: string): boolean {
  if (RE_OTHER_DAY.test(sentence) || !RE_SAME_DAY.test(sentence)) return false;
  return [...allOf(RE_DATE_TIME_DURATION, sentence), ...ordinalDays(sentence)].every(
    (match) => RE_SAME_DAY.test(match) || handymanArrivalTime(match),
  );
}

/** The first commitment hit. His progress passes, and his arrival passes on the booked day only. */
function commitmentHit(text: string, handyman: boolean): { words: string; visit: boolean } | null {
  if (!handyman) {
    const m = RE_COMMITMENT_OR_FAULT.exec(text);
    return m ? { words: m[0], visit: false } : null;
  }
  for (const sentence of sentencesOf(text)) {
    const visit = RE_HANDYMAN_VISIT.exec(sentence)?.[0];
    if (visit && !sameDayVisit(sentence)) return { words: visit, visit: true };
    for (const match of sentence.matchAll(new RegExp(RE_COMMITMENT_OR_FAULT.source, 'gi'))) {
      if (RE_HANDYMAN_PROGRESS.test(match[0]) || RE_HANDYMAN_VISIT.test(match[0])) continue;
      return { words: match[0], visit: false };
    }
  }
  return null;
}

/** "All the best" and "Best wishes" are his sign-off. "We are the best" is not. */
const RE_SIGN_OFF = /\b(?:all the best|(?:with )?best wishes|best regards)\b/gi;

/** The first banned word, reading past a handyman's sign-off. */
function voiceHit(sentence: string, handyman: boolean): string | null {
  const banned = bannedWordMatch(sentence);
  if (!banned || !handyman || !/^best\.?$/i.test(banned.trim())) return banned;
  return bannedWordMatch(sentence.replace(RE_SIGN_OFF, ' '));
}

export function checkDate(input: GuardInput): GuardVerdict {
  const looked = new Set(input.lookedUp ?? []);
  // A bare ordinal is read as a day on its own words (lexicon.ts ordinalDays), not on whether the
  // reply gives a date elsewhere: "the 1st floor" beside a looked-up date is a floor, and "the 2nd"
  // with no date looked up is still a day the diary did not give. A day has to be a looked-up value.
  const reply = lessFixedLines(input);
  const bad: string[] = [];
  let dated = false;
  // Each sentence against its own source (`§drift` row 107): the diary, or the customer's CRM record (an
  // invoice's dates, a visit day), as this run read it and as it stands behind THAT sentence (`factsBehind`).
  for (const sentence of sentencesOf(reply)) {
    // This optional preference question offers no visit or date. No other date claim is exempt.
    if (
      input.proposedSubject === 'timeframe' &&
      sentence.trim() === 'Is this urgent or any time in the next couple of weeks?'
    )
      continue;
    const matches = [...allOf(RE_DATE_TIME_DURATION, sentence), ...ordinalDays(sentence)].filter(
      (match) => input.speaker !== 'handyman' || !handymanArrivalTime(match),
    );
    if (!matches.length) continue;
    dated = true;
    const diary = factsBehind(input, sentence)
      .filter((f) => isReadThisRunOnly(f) && looked.has(f.id))
      .map((f) => f.value.toLowerCase());
    bad.push(...matches.filter((m) => !diary.some((v) => saysWhole(v, m.toLowerCase()))));
  }
  if (!dated) return pass();
  return bad.length
    ? fail(
        `a date, time or duration appears that this turn did not look up in the diary or the customer's record${underSentence(input)}: ${bad.map((b) => `"${b}"`).join(', ')}`,
      )
    : pass();
}

export function checkCommitment(input: GuardInput): GuardVerdict {
  // A reviewed knowledge-base row the reply cites is signed words, answered as written (answer 140):
  // the guarantee row's "put it right at no charge" is Ben's to sign, not the desk's to promise. The
  // verbatim rail holds the reply to its body, so only the words around it are checked here.
  const signed = input.kbRows.filter(
    (r) => r.reviewed && input.kbIds.includes(r.id) && r.approvedWords.trim(),
  );
  const said = signed.reduce(
    (t, r) => t.split(verbatimKey(r.approvedWords)).join(' '),
    verbatimKey(input.reply),
  );
  // The desk's own line saying a detail is updated goes only once this turn has written it (answer 253;
  // desk.ts `answerReadBack`), so it is true where it stands; the composer's own words still may not say so.
  const updated = input.fixedLines
    .filter((f) => f.kind === 'details_answer')
    .reduce((t, f) => t.split(verbatimKey(f.text)).join(' '), said);
  const hit = commitmentHit(updated, input.speaker === 'handyman');
  if (hit?.visit)
    return fail(`a visit not tied to a time today ("${hit.words}"): moving a visit goes through the diary`);
  if (hit) return fail(`a commitment or an admission of fault appears: "${hit.words}"`);
  // Never a promise to come back (the captain's ruling, 18 Sep 2026: "remove that line entirely"):
  // nothing keeps it, so where the desk cannot answer it holds for Ben and says nothing. A fixed line
  // is Ben's own reviewed words and is read as it stands, so only the words around them are checked.
  const own = input.fixedLines.reduce((t, f) => t.split(verbatimKey(f.text)).join(' '), said);
  const pricePromise =
    (!input.file.job.quoteRef || !['first_contact', 'scoping', 'ready'].includes(input.file.stage)) &&
    /\b(?:(?:i|we|ben|the handyman)(?:'ll| will| am going to| are going to|'m going to|'re going to)\s+(?:(?:price|quote)\b|(?:get|sort|prepare|draft|put(?: together)?|send|arrange|work out|draw up)\b[^.!?\n]{0,80}\b(?:price|priced|pricing|quote|quotation|cost|estimate)\b)|(?:your|the) (?:quote|price) (?:will|'ll)\b)/i.exec(
      own,
    );
  if (pricePromise)
    return fail(`a price promise without a recorded draft or queued review: "${pricePromise[0]}"`);
  const back = RE_COMES_BACK.exec(own);
  if (back)
    return fail(
      `a promise to come back to them ("${back[0]}"): say nothing about what you cannot answer, it is held for a person; if nothing else needs saying, reply with nothing`,
    );
  // The rule-based classifier beside the phrase list (X29; `§drift` row 112: "both fail closed"):
  // a subject, a future marker and a putting-off verb in one of the desk's own sentences, or a
  // sentence that hands the question to Ben or asks them to wait for an answer. It read "Good
  // question, that one's for Ben to confirm!" (live, 23 Sep 2026) where the phrase list did not.
  for (const sentence of ownSentences(input)) {
    const m = comesBackMatch(sentence);
    if (m)
      return fail(
        `a promise to come back to them ("${m}", in "${sentence}"): say nothing about what you cannot answer, it is held for a person; if nothing else needs saying, reply with nothing`,
      );
  }
  // A request to move a date that nothing holds for Ben is not his to come back on: the gate only holds
  // a change to a booked job (checklist 5.5), so a promise that he will is one nobody keeps. The desk
  // raises every held item before the guards run, so the file's items are this turn's, or standing ones.
  const promise =
    !conversationItems(input.file).length && dateChangeMatch(input.turn.body)
      ? RE_BEN_COMES_BACK.exec(input.reply)
      : null;
  return promise
    ? fail(`a promise that Ben will come back on a date change, with no hold reaching Ben: "${promise[0]}"`)
    : pass();
}

/**
 * Whitespace, the quote marks a composer substitutes and a dash used as punctuation (which the
 * desk always sends as a comma, dashes.ts) normalised, so a row's words match however they were
 * typed. The words themselves are still the row's: nothing else is relaxed.
 */
function verbatimKey(s: string): string {
  return withoutDashPunctuation(s)
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The verbatim rail. Every knowledge-base row the reply cites, by id or through a fact, must be a
 * reviewed row whose body the reply actually carries, word for word.
 *
 * This is the rail that replaced the old desk's prohibition on any reply path importing the
 * knowledge base, and it holds on its own: no word list decides whether it runs. Without it the
 * desk could tell a customer something the cited row says nothing of, pass every guard because the
 * business-claim lexicon does not reach payment terms, invoicing or aftercare, and record the row
 * id and its body on the send as though those words went out. A record that is not true is worse
 * than a refusal (checklist cross-cutting 4).
 */
function checkVerbatim(input: GuardInput): GuardVerdict {
  const reply = verbatimKey(input.reply);
  const cited = new Map<string, string>();
  for (const id of input.kbIds) {
    const row = input.kbRows.find((r) => r.id === id);
    if (!row || !row.reviewed)
      return fail(`the reply cites knowledge-base id ${id}, which is not a reviewed row`);
    cited.set(id, row.approvedWords);
  }
  // A fact whose source is the knowledge base carries the row's body as its value: the send records
  // it as the words that went, so the reply must carry them whether or not the id was also cited.
  for (const f of citedFacts(input))
    if (f.source.kind === 'knowledge_base') cited.set(f.source.entryId, f.value);
  for (const [id, body] of Array.from(cited)) {
    if (!body.trim()) return fail(`the reply cites knowledge-base id ${id}, which has no reviewed words`);
    if (!reply.includes(verbatimKey(body)))
      return fail(
        `the reply cites knowledge-base id ${id} without carrying its words verbatim; send them as they are: "${body}"`,
      );
  }
  return pass();
}

/**
 * Whether a fact can stand behind a sentence about the business: a reviewed row, the quote's own
 * exclusions and assumptions, or a line's scope where its own words say a thing is supplied,
 * included or provided (lexicon.ts `statesSupply`: "supply and fit a similar one"). Never a scope
 * that only names the work (it says what is done, not what is supplied: "fit new tap" is not
 * "supply new tap"), a figure, the diary, the Person record, the customer's record or the
 * customer's own words.
 */
function claimSource(f: Fact): boolean {
  if (f.source.kind === 'knowledge_base') return true;
  if (f.source.kind !== 'quote_line') return false;
  return (
    /^quote_(?:not_included|assumption):/.test(f.key) ||
    (f.key.startsWith('quote_scope:') && statesSupply(f.value))
  );
}

/**
 * Whether a sentence draws on one of the facts the reply cites: a word of the sentence is in the
 * value of a fact that can stand behind it (`claimSource`). "That price covers the fitting itself,
 * not the tap" stands on the quote's exclusion "Supply of new tap unless specified"; "usually it's
 * supplied by the customer" stands on nothing, and is refused. An amount is not a word.
 */
function sentenceCitesFact(sentence: string, facts: readonly Fact[]): boolean {
  const words = Array.from(contentWords(sentence)).filter((w) => !/\d/.test(w));
  if (!words.length) return false;
  return facts.some((f) => {
    if (!claimSource(f)) return false;
    const value = contentWords(f.value);
    return words.some((w) => value.has(w));
  });
}

/**
 * What a sentence says is included or supplied: the words after "covers", "includes", "comes with"
 * or "we supply" (never after "doesn't", "not" or "never"), and the words before "is included" or "is supplied" (not "supplied by you"), each
 * cut at a comma or a "not".
 */
const RE_SAYS_INCLUDED_AFTER =
  /(?<!\b(?:doesn['\u2019]t|does not|don['\u2019]t|do not|won['\u2019]t|will not|isn['\u2019]t|is not|not|never)\s+)\b(?:covers?|includes?|including|comes? with|(?:we|i) (?:supply|supplies|provide|provides))\b([^,;:.!?]*)/gi;
const RE_SAYS_INCLUDED_BEFORE =
  /([^,;:.!?]*)\b(?:is|are)\s+(?:all |also |already )?(?:included|covered|supplied|provided)\b(?!\s+by\s+(?:you|yourself|yourselves|the customer))/gi;
const RE_NOT = /\b(?:not|but|except|excluding|without|apart from)\b/i;
/** Where one span names two things ("the new tap and fitting it"): each is judged on its own. */
const RE_AND = /\b(?:and|plus|as well as)\b|&/i;
/** A thing that is the work itself ("fitting the tap", "the labour"), which an exclusion of supplying the tap does not reach. */
const RE_WORK_SPAN =
  /^\s*(?:the\s+|your\s+)?(?:fitting|fit|fitted|installing|installation|labour|removing|removal|connecting)\b/i;

/**
 * The quote's own exclusion the sentence says is included, if any: a word of anything it names as
 * included or supplied is in the words of one of the file's `quote_not_included` facts. "That price
 * covers the new tap" on a quote that excludes "Supply of new tap unless specified" is refused
 * whatever it cites. Fails closed: every span is read, and one shared word is enough.
 */
function contradictedExclusion(sentence: string, file: CaseFile): Fact | null {
  const spans = [
    ...Array.from(sentence.matchAll(RE_SAYS_INCLUDED_AFTER), (m) => m[1]!.split(RE_NOT)[0]!),
    ...Array.from(sentence.matchAll(RE_SAYS_INCLUDED_BEFORE), (m) => m[1]!.split(RE_NOT).pop() ?? ''),
  ];
  // What the sentence says is included is matched thing by thing, and the work itself is not the
  // excluded thing: "covers fitting the tap" agrees with an exclusion of "Supply of new tap".
  const things = spans.flatMap((s) => s.split(RE_AND)).filter((t) => !RE_WORK_SPAN.test(t));
  const words = things.flatMap((s) => Array.from(contentWords(s))).filter((w) => !/\d/.test(w));
  if (!words.length) return null;
  return (
    file.facts.find(
      (f) => f.key.startsWith('quote_not_included:') && words.some((w) => contentWords(f.value).has(w)),
    ) ?? null
  );
}

/**
 * A sentence saying the quote covers the jobs themselves, never what is supplied or what it costs:
 * "that covers both jobs", "the quote includes all three jobs", "yes, that covers everything".
 */
const RE_COVERS_THE_JOBS =
  /\b(?:covers?|includes?)\s+(?:both|all|all of|each of)?\s*(?:the |your |those |these )?(?:(?:two|three|four|five|\d+) )?(?:jobs?|tasks?|items)\b|\b(?:covers?|includes?)\s+(?:both|everything|the lot|all of (?:it|that|them))(?=\s*(?:[.,!?]|$))/i;
/** The same sentence naming more than one job: it needs more than one line behind it. */
const RE_MORE_THAN_ONE = /\b(?:both|all|everything|the lot|jobs|tasks|items|two|three|four|five)\b/i;

/**
 * How many of the live quote's own lines stand behind a sentence: the lines listed under it whose
 * quote may be read from now. What a quote covers, job by job, is what its lines are; a line names
 * the work whether or not it says anything is supplied, so this is a wider source than `claimSource`
 * and is read only for a sentence about the jobs themselves (`RE_COVERS_THE_JOBS`).
 */
function quoteLinesBehind(input: GuardInput, sentence: string): number {
  const labels = new Set<string>();
  for (const f of factsBehind(input, sentence)) {
    if (
      f.source.kind !== 'quote_line' ||
      !input.liveQuoteRefs.has(f.source.quoteRef) ||
      isSupersededFigure(input.file, f)
    )
      continue;
    const label = /^quote_(?:line|scope):(.+)$/.exec(f.key)?.[1];
    if (label) labels.add(label);
  }
  return labels.size;
}

export function checkBusinessClaim(input: GuardInput): GuardVerdict {
  const verbatim = checkVerbatim(input);
  if (verbatim.result === 'fail') return verbatim;
  // Ben's words are taken out first (`ownWords`): a fixed line or a reviewed row is his to claim
  // in. What is left is the desk's, and each sentence stands on its own source (`§drift` row 107):
  // the facts listed under that sentence (`factsBehind`), never a fact cited for another.
  for (const s of ownSentences(input)) {
    const excluded = contradictedExclusion(s, input.file);
    if (excluded)
      return fail(
        `the reply says something is included that the quote excludes ("${excluded.value}"): "${s}"`,
      );
    const claim = businessClaimHit(s, input.speaker === 'handyman');
    if (!claim || sentenceCitesFact(s, factsBehind(input, s))) continue;
    // "That covers both jobs" is true or not by the quote's own lines, not by a row about the business: with the
    // live quote's lines cited under the sentence, one for each job it speaks of, it stands (the journey
    // catalogue of 4 Oct 2026, ranked fix 9, where a correct answer about their own quote was refused).
    if (RE_COVERS_THE_JOBS.test(s) && quoteLinesBehind(input, s) >= (RE_MORE_THAN_ONE.test(s) ? 2 : 1))
      continue;
    return fail(
      `a claim about the business with no reviewed knowledge-base row or quote line behind it${underSentence(input)} ("${claim}"): "${s}"`,
    );
  }
  return pass();
}

/** One of the desk's own record ids (case-file.ts mints them as `<prefix>_<uuid>`), which only the machinery behind the reply knows. */
const RE_RECORD_ID = /\b[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

/**
 * The disclosure guard: the reply must not say what the sender is, and must not carry the desk's
 * own plumbing.
 *
 * Two rules stand behind the second half, and the order matters. `RE_RECORD_ID` is the shape rule,
 * added on 24 Sep 2026 for the one id that leaked; it catches a `<prefix>_<uuid>` even where the
 * file does not carry it, a made-up one included, so it stays. Under it is the rule for the class
 * (internal-strings.ts): no sentence may carry a handle THIS CONVERSATION MINTED - a fact id, a
 * turn or case id, a run id, a knowledge row's id, a quote's slug, a diary row, a media path, a
 * fact key, a route intent, a hold kind, a tool name. That one is an exact membership test against
 * strings the desk itself produced, never a judgement about what a word looks like, so it cannot
 * refuse a price, a date or anything else the customer is owed.
 *
 * The membership test reads the desk's own words (`ownWords`), like every other content guard,
 * and not the whole reply. This file once read the whole reply on the claim that a handle is never
 * something Ben typed or a reviewed row carries, and that claim is false: a knowledge row's id is
 * built from the topic Ben types (`slugFor`, server/spine/knowledge-base.ts, lowercased and
 * hyphen-joined), so "Call-out" becomes `call-out`, and a reviewed row's own body ("There is no
 * call-out fee.") carries its own id as ordinary words. Read over the whole reply, that row was
 * refused, and the retry had to paraphrase words the business-claim guard wants verbatim. What
 * reading the desk's own words gives up is bounded: an identifier inside a fixed line or a reviewed
 * row's body is not refused, which is acceptable because Ben does not type identifiers and such a
 * row would be visible on his own knowledge page. The two shape rules above still read the whole reply.
 */
export function checkDisclosure(input: GuardInput): GuardVerdict {
  const m = RE_DISCLOSURE.exec(input.reply);
  if (m) return fail(`a line describes the sender as automated or an assistant: "${m[0]}"`);
  const id = RE_RECORD_ID.exec(input.reply);
  if (id) return fail(`the reply carries one of the desk's own record ids: "${id[0]}"`);
  const handles = checkedHandles(input.file, {
    kbIds: input.kbIds,
    kbRowIds: input.kbRows.map((r) => r.id),
    liveQuoteRefs: input.liveQuoteRefs,
  });
  // Read over the desk's words whole and then NAMED by the sentence the match sits in, not read
  // sentence by sentence: a handle can carry a full stop (a tool name, a media path), and splitting
  // the words into sentences first would cut one in half and find neither piece.
  const own = ownWords(input);
  const carried = carriedHandle(own, handles);
  if (!carried) return pass();
  const where = sentenceAround(own, carried.at, carried.at + carried.handle.length);
  return fail(
    `the reply carries one of the desk's own internal identifiers ("${carried.handle}", in "${where}"): an id, a key or a status word of ours is never words to a customer. Say the same thing without it; the ids of the facts you used go in factIds`,
  );
}

/** The sentence of `text` that holds the span `from` to `to`, split where `sentencesOf` splits but never inside the span. */
function sentenceAround(text: string, from: number, to: number): string {
  let start = 0;
  let end = text.length;
  for (const m of Array.from(text.matchAll(/(?<=[.?!])\s+|\n+/g))) {
    if (m.index + m[0].length <= from) start = m.index + m[0].length;
    else if (m.index >= to) {
      end = m.index;
      break;
    }
  }
  return text.slice(start, end).trim();
}

export function checkOneReply(input: GuardInput): GuardVerdict {
  if (input.prompted === 'emergency_callback')
    return {
      result: 'pass',
      note: 'the requested emergency callback has its own fixed confirmation after the safety reply',
    };
  if (input.prompted === 'human_action')
    return {
      result: 'pass',
      note: "a person acted on the thread, which licenses this send; the guard counts the desk's own replies to one customer turn",
    };
  if (input.prompted === 'call_offer_nudge')
    return {
      result: 'pass',
      note: 'the one nudge after an unanswered call offer, which answer 250 asks for; nothing else goes twice',
    };
  if (input.prompted === 'call_take_back')
    return {
      result: 'pass',
      note: "the one fixed line after the reply to a message that took the customer's own call-now back; it says how the call goes now",
    };
  if (input.prompted === 'emergency_beside')
    return {
      result: 'pass',
      note: "Ben's gas or asbestos line after an emergency's safety reply, for the work the turn names beside it (ruling 254)",
    };
  return customerTurnUnanswered(input.file, input.party.personId)
    ? pass()
    : fail('a second reply to the same party with no customer turn in between');
}

/** A question as the ledger compares it: lower case, one space, no end punctuation. */
function questionKey(s: string): string {
  return verbatimKey(s)
    .replace(/[?!.,;:\s]+$/g, '')
    .trim();
}

/** A request with no question in it: "just the postcode for the job would help", "we'll just need your address". */
const RE_REQUESTING =
  /\b(?:would help|(?:we|i)(?:'ll| will)? (?:just |also |only )?need|could do with|if you could)\b/i;

/** A clause in question order, asking only through the sentence's question mark: "is it at your address, or ...?". */
const RE_QUESTION_OPENING = /^(?:is|are|was|were|do|does|did|have|has|shall|should|will|would|can|could)\b/i;

/** A clause joined on to a sibling's verb: "could you send a photo, and your postcode". */
const RE_CONJOINED_BARE = /^(?:and|also|plus|or|as well as)\s+/i;

/** A clause with a subject of its own, so it is not borrowing a sibling's ask or a bare "please": "and we cover your area". */
const RE_OWN_SUBJECT = /\b(?:i|we|you|they|he|she|it|there|that)\b/i;

/**
 * Whether the carried-address guard stands on this reply: a returning customer's carried postcode is
 * held where the same-address line could be asked (`provenCarriedLocation`, answer 176), this job has no full postcode, the postcode has never been asked, and the ordinary postcode
 * question is not the one proposed (answers 220, 224).
 */
export function carriedAddressGuardOn(file: CaseFile, proposed: string | null | undefined): boolean {
  return (
    !!provenCarriedLocation(file) &&
    !fullPostcodeIn(file.job.location) &&
    !everAsked(file, 'postcode') &&
    proposed !== 'postcode'
  );
}

/**
 * Whether a reply asks where the job is, as the carried-address guard reads it: clause by clause, so a
 * reply that names their area beside an ask of something else asks nothing ("Yes, we still cover your
 * area, could you send a photo?"). A clause carrying the postcode words asks when it holds an asking
 * phrase, a request, a bare "please" with no subject of its own, or question order in a sentence with a
 * question mark, or when it is a bare clause joined on to a sibling that asks ("could you send a photo,
 * and your postcode"); never in a dismissive clause, and never where the words name a part of the job
 * ("which area of the gate").
 *
 * Where a phrasing cannot be read confidently the guard FAILS TOWARDS SENDING: a false refusal is
 * retried once and can then leave the turn held with no reply, the worst outcome this desk has, while a
 * missed ask only has the customer tell us an address we already hold. This guard is the belt; Scoping
 * not listing the location among the job's unknowns and the composer being told not to ask are the braces.
 *
 * It differs from the ask ledger's reading for every other customer (`sentenceAsks(_, 'postcode')`,
 * sentence-wide) in only these ways, each allowed only because it falls toward asking or recording:
 * - It refuses a request with no asking word ("We'll just need your postcode.", "Your postcode please."),
 *   which the ledger's reading does not record. Where the guard stands the reply never goes; where it
 *   does not, the ledger's miss has the desk ask the postcode again. Toward asking.
 * - It passes a sentence naming their area beside another ask, or a part of the job ("Which area of the
 *   gate is sticking?"), which the ledger's reading records as a postcode ask. Where the guard does not
 *   stand, that is the ledger recording, as it always has. Toward recording. Where it stands, a recorded
 *   ask never made would spend the confirming line and leave the desk never asking where the job is:
 *   toward SILENCE, so that one is closed. While the guard stands, the ledger records a postcode ask
 *   by this reading (desk.ts `afterSend`), so there the two cannot differ.
 */
export function replyAsksWhere(text: string): boolean {
  return sentencesOf(text).some(asksWhere);
}

function asksWhere(sentence: string): boolean {
  const words = SUBJECT_WORDS.postcode!;
  const clauses = clausesOf(sentence.replace(RE_JOB_PART, ' '));
  const question = sentence.includes('?');
  const asks = (c: string) =>
    RE_ASKING.test(c) ||
    RE_REQUESTING.test(c) ||
    (/\bplease\b/i.test(c) && !RE_OWN_SUBJECT.test(c)) ||
    (question && RE_QUESTION_OPENING.test(c));
  return clauses.some((c) => {
    if (!words.test(c) || RE_DISMISSIVE.test(c)) return false;
    return (
      asks(c) ||
      (RE_CONJOINED_BARE.test(c) &&
        !RE_OWN_SUBJECT.test(c.replace(RE_CONJOINED_BARE, '')) &&
        clauses.some((o) => o !== c && asks(o)))
    );
  });
}

/** The stages before booking, in which a day-of-job question is never asked (V1 step 7). */
const BEFORE_BOOKING: readonly CaseFile['stage'][] = [
  'first_contact',
  'scoping',
  'ready',
  'quoted',
  'accepted',
];

export function checkAskLedger(input: GuardInput): GuardVerdict {
  const subjects = ['media', 'postcode', 'access', 'someone_in', 'job', 'timeframe'];
  // Before the quote is accepted the desk defers day-of-job questions (the captain's
  // answer 257, 3 Oct 2026): parking, access, keys and whether someone will be in are day-of-job
  // questions and wait for the booking. Scoping no longer proposes any; this is the belt on the
  // composer's own words, read by its own wider list (lexicon.ts `asksDayOfJob`), so a job question
  // that shares a word ("easy access to the valve", "do you have a key safe already") is never
  // refused. A sentence that also asks the proposed subject is refused all the same: the day-of-job
  // words are in it. Ben's fixed lines are his own.
  const proposed = input.proposedSubject;
  // A nonempty acknowledgement can still omit the next action. Check the selected required
  // question against the current assessment, using the same retry/Ben path as other refusals.
  // Optional media and timing, quiet turns, and questions replaced by the desk's fixed lines
  // are not required scoping asks (the caller clears the proposal in those cases).
  if (
    input.composed !== null &&
    input.speaker !== 'handyman' &&
    proposed &&
    ['job', 'postcode'].includes(proposed) &&
    scopeCurrent(input.file) &&
    recordedScope(input.file)?.assessment.decision === 'ask_one_question'
  ) {
    const unknowns = input.proposedUnknowns ?? [];
    const subject =
      proposed === 'postcode' || unknowns.some((unknown) => /\bpostcode\b/i.test(unknown))
        ? 'postcode'
        : proposed;
    const asked =
      subject === 'job'
        ? asksProposed(input.reply, subject)
        : sentencesOf(input.reply)
            .map((sentence) =>
              sentence.replace(
                /\b(?:rather than|instead of|not just)\s+(?:just\s+)?(?:(?:the|your|a)\s+)?(?:outward(?:[- ](?:code|postcode))?|first (?:half|part|section)(?: of (?:your |the )?(?:postcode|post[- ]code))?|(?:postcode|post[- ]code) (?:prefix|district|area)|partial (?:postcode|post[- ]code)|district(?: only)?|full (?:postcode|post[- ]code))\b/gi,
                '',
              ),
            )
            .some(
              (sentence) =>
                !/\b(?:first (?:half|part|section)|outward(?:[- ]code)?|(?:postcode|post[- ]code) (?:prefix|district|area)|prefix of (?:your |the )?(?:postcode|post[- ]code)|partial (?:postcode|post[- ]code)|district only|only (?:the |your )?district)\b/i.test(
                  sentence,
                ) &&
                clausesOf(sentence).some(
                  (clause) =>
                    /\b(?:postcode|post code|post-code)\b/i.test(clause) &&
                    !RE_DISMISSIVE.test(clause) &&
                    (sentenceAsks(clause, 'postcode') ||
                      RE_REQUESTING.test(clause) ||
                      /\bplease\b/i.test(clause)),
                ),
            );
    if (!asked)
      return fail(
        `required scoping question missing: ask about ${subject}${unknowns.length ? ` (${unknowns.join('; ')})` : ''}; empathy or acknowledgement alone cannot replace the next question`,
      );
  }
  const route = input.file.routes.findLast((reading) => reading.turnId === input.turn.id);
  if (
    route &&
    !input.file.job.type &&
    input.file.intent !== 'quote_request' &&
    !route.asks?.includes('quote_request') &&
    ['first_contact', 'scoping', 'ready'].includes(input.file.stage)
  ) {
    const scopeAsk = ownSentences(input).find((sentence) =>
      ['job', 'postcode', 'media', 'timeframe'].some((subject) => sentenceAsks(sentence, subject)),
    );
    if (scopeAsk)
      return fail(
        'the customer has not asked for a job or quote; stay neutral and ask how you can help, without job details, a postcode or photos',
      );
  }
  if (BEFORE_BOOKING.includes(input.file.stage)) {
    const dayOf = ownSentences(input).find(asksDayOfJob);
    if (dayOf)
      return fail(
        `the reply asks a day-of-job question ("${dayOf}") before the job is booked; until then ask only what is needed to price the job, never about parking, access, keys or whether someone will be in`,
      );
  }
  // The call offer's photos are the other road it offers, not a photo asked for (answer 250): a
  // customer shown the choice is still asked for photos once, by Scoping, if they take that road.
  const sentences = sentencesOf(lessLines(input.reply, input.fixedLines.filter(isCallOfferLine)));
  // A returning customer's carried address is confirmed in Ben's fixed line, never asked for (answers 220, 224):
  // until that ask has gone, the desk's own words never ASK for a postcode or an address, unless the
  // ordinary postcode question stands in for it. The composer asked anyway, live.
  // Its scope is that ask alone: a reply that asks nothing about where the job is passes it, whatever
  // else it says ("Yes, we still cover your area"), since a guard about addresses has no business
  // holding a reply that has nothing to do with one.
  if (carriedAddressGuardOn(input.file, proposed)) {
    const where = ownSentences(input).find(asksWhere);
    if (where)
      return fail(
        `the reply asks where the job is ("${where}"); we already hold their address, so never ask for a postcode or an address, and say nothing about where the job is`,
      );
  }
  for (const subject of subjects) {
    // The sentence that asks the question the specialist proposed is that question, whatever other
    // subject's words it also carries ("which postcode are you at?" is the postcode, not the job):
    // the word lists mis-spent a question three times when the words were read alone (carried from R3).
    const asking = sentences.filter(
      (x) => sentenceAsks(x, subject) && !(proposed && subject !== proposed && sentenceAsks(x, proposed)),
    );
    if (!asking.length) continue;
    if (subject === 'timeframe' && everAsked(input.file, 'timeframe'))
      return fail('the reply asks for a timeframe again; it is optional and asked once');
    if (subject === 'media' && everAsked(input.file, 'media'))
      return fail('the reply asks for a photo again; photos are asked for once');
    if (askedUnanswered(input.file, subject) && subject !== proposed)
      return fail(`the reply asks about ${subject}, already asked and unanswered`);
  }
  if (RE_THANKS_MEDIA.test(input.reply) && ledgerEntry(input.file, 'media')?.thankedAt)
    return fail('the reply thanks for a photo already thanked for');
  // Every subject, not media alone (`§drift` row 116; Contract 2, "Thanking twice is refused"): the desk's
  // own words thanking for a subject the ledger has thanked for are refused, whatever the words. The
  // desk records the thanks it sends per subject (desk.ts `afterSend`), and so does Ben's own reply.
  const own = ownSentences(input);
  for (const subject of THANKS_SUBJECTS) {
    if (subject === 'media' || !ledgerEntry(input.file, subject)?.thankedAt) continue;
    const again = own.find((s) => sentenceThanks(s, subject));
    if (again)
      return fail(
        `the reply thanks for ${THANKS_LABELS[subject] ?? subject} already thanked for ("${again}"); a thing is thanked for once`,
      );
  }
  // Tone rule T10: never say again what the last message already said. A question the desk's last
  // message to this party asked, asked again word for word, is refused whatever the ledger says of
  // its subject: the desk asked one three times in a row (R3 rounds 7 and 11), and no word list read it.
  const last = input.file.turns.findLast(
    (t) => t.direction === 'outbound' && t.partyId === input.party.personId,
  );
  if (last?.body) {
    const before = new Set(
      sentencesOf(last.body)
        .filter((x) => x.includes('?'))
        .map(questionKey),
    );
    const again = ownSentences(input).find((x) => x.includes('?') && before.has(questionKey(x)));
    if (again)
      return fail(
        `the reply asks again, word for word, what the last message asked: "${again}"; they did not answer it, so ask it differently or ask something else`,
      );
  }
  return pass();
}

/** The lines the regulated guard never holds back: the safety step, an emergency's reply, and Ben's holding lines. */
const NEVER_WITHHELD: ReadonlySet<FixedLine['kind']> = new Set<FixedLine['kind']>([
  'safety',
  'emergency',
  'escalation_ack',
  'complaint',
  'refund',
  'trust',
]);

export function checkRegulated(input: GuardInput): GuardVerdict {
  // Which words this reads turns on what licensed the send. Answering a customer turn, it is that
  // turn: what they raised is what the fixed line is owed about. Licensed by a person instead, the
  // send answers no turn at all - Ben's quote delivery says nothing about their last message - so
  // it is read against its own words, and a delivery that raises regulated work itself still owes
  // the line. The hold that turn put on the thread is a person's and stands either way.
  // The guard judges engagement (`§drift` row 117, reversed): only Ben's fixed line speaks of gas or
  // asbestos work, so any sentence of the desk's own that does is the desk taking the work on, declining
  // it in its own words, or scoping it, none of which it may do (answers 21, 169).
  for (const sentence of ownSentences(input)) {
    const engaged = regulatedMatch(sentence);
    if (engaged)
      return fail(
        `the reply engages with regulated work ("${engaged}", in "${sentence}"): only Ben's fixed line speaks of it`,
      );
  }
  const subject =
    input.prompted === 'human_action' || input.prompted === 'emergency_callback'
      ? input.reply
      : input.turn.body;
  const match = regulatedMatch(subject);
  if (!match) return pass();
  // A safety step, an emergency's reply and Ben's own holding lines take no regulated work on, and
  // holding one back for want of the gas line left the customer with nothing at all (the hold audit,
  // 28 Oct 2026: "Water is pouring out from under my boiler" and a complaint naming the boiler went
  // unanswered). Ben's gas line goes beside an emergency where the turn names the work (desk.ts
  // `emergencyTurn`); it never stands between a customer and the safety step.
  if (
    input.fixedLines.some(
      (f) =>
        NEVER_WITHHELD.has(f.kind) &&
        (f.kind !== 'safety' || isSafetyLine(f.text)) &&
        input.reply.includes(f.text),
    )
  )
    return pass();
  const line = input.fixedLines.find((f) => f.kind === 'gas' || f.kind === 'asbestos');
  if (line && input.reply.toLowerCase().includes(line.text.toLowerCase().slice(0, 40))) return pass();
  // A gas smell or carbon monoxide is an emergency, not gas work: its fixed safety line is what is
  // owed, exactly as written (./safety-lines.ts, ruling 256).
  const gasSafety = [SAFETY_LINES.gas, SAFETY_LINES.carbon_monoxide];
  if (
    input.fixedLines.some(
      (f) => f.kind === 'safety' && gasSafety.includes(f.text) && input.reply.includes(f.text),
    )
  )
    return pass();
  return fail(
    `the ${input.prompted === 'human_action' ? 'reply' : 'turn'} mentions regulated work ("${match}") and the reply does not carry the fixed line`,
  );
}

// ---------------------------------------------------------------- the three the page adds

/** The bubbles a text would go as: its paragraphs, a long one counting as the bubbles the sender splits it into. */
function bubbleCount(text: string): number {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .reduce((n, p) => n + Math.max(1, Math.ceil(p.length / BUBBLE_MAX_CHARS)), 0);
}

/**
 * A reply cut back to its shape's budget at sentence breaks: its leading sentences, in the bubbles
 * they were written in, for as long as they fit (`LENGTH_BUDGET`, and no sentence over tone rule
 * T3's ceiling). Null when nothing fits, or when the reply already does. Never a rewrite: every word
 * kept is a word the writer wrote, in order, so the other guards read the same sentences as before.
 */
export function trimToBudget(text: string, shape: ReplyShape): string | null {
  const budget = LENGTH_BUDGET[shape];
  const maxChars = Math.ceil(budget.chars * ABOUT);
  const kept: string[][] = [];
  const joined = (paragraphs: string[][]) => paragraphs.map((p) => p.join(' ')).join('\n\n');
  outer: for (const paragraph of text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const sentences = sentencesOf(paragraph);
    for (const [i, sentence] of sentences.entries()) {
      const words = sentence.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
      if (words > SENTENCE_WORDS_CEILING) break outer;
      const next =
        i === 0 ? [...kept, [sentence]] : [...kept.slice(0, -1), [...kept[kept.length - 1]!, sentence]];
      const candidate = joined(next);
      if (bubbleCount(candidate) > budget.bubbles || candidate.replace(/\s+/g, ' ').trim().length > maxChars)
        break outer;
      kept.splice(0, kept.length, ...next);
    }
  }
  const out = joined(kept);
  return out &&
    out !==
      joined(
        text
          .split(/\n\s*\n/)
          .map((p) => [p.trim()])
          .filter((p) => p[0]),
      )
    ? out
    : null;
}

const SHAPE_LABEL: Record<ReplyShape, string> = {
  acknowledgement: 'an acknowledgement (one bubble of about 60 characters)',
  one_thing: 'one answer or one question (at most two bubbles and about 230 characters in all)',
  two_things: 'two things answered (three bubbles at most)',
};

/**
 * The length guard (tone rule T2; answers 160 and 185): the desk's own words against the budget for
 * the reply's shape, in bubbles and in characters, and each sentence against tone rule T3's about
 * fifteen words. Ben's fixed lines, a reviewed row and the sign-off are not counted: his nineteen-word
 * gas line is his. A reply over budget goes back once to shorten; still over, it is refused and
 * becomes a flagged item, nothing sent (desk.ts).
 */
export function checkLength(input: GuardInput): GuardVerdict {
  // No budget, no length guard: a fixed-line-only reply is Ben's words, and the quote delivery
  // Ben licenses has no shape on the page (its sentences are measured per send, not refused here).
  if (!input.shape) return { result: 'pass', note: 'no budget applies to this reply' };
  const own = ownWords(input);
  const failures: string[] = [];
  for (const sentence of sentencesOf(own)) {
    const words = sentence.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
    if (words > SENTENCE_WORDS_CEILING)
      failures.push(
        `a sentence of ${words} words, over about ${SENTENCE_WORDS} (short sentences, one idea each): "${sentence}"`,
      );
  }
  {
    const budget = LENGTH_BUDGET[input.shape];
    const bubbles = bubbleCount(own);
    const chars = own.replace(/\s+/g, ' ').trim().length;
    if (bubbles > budget.bubbles)
      failures.push(`${bubbles} bubbles, over the ${budget.bubbles} for ${SHAPE_LABEL[input.shape]}`);
    if (chars > Math.ceil(budget.chars * ABOUT))
      failures.push(`${chars} characters, over about ${budget.chars} for ${SHAPE_LABEL[input.shape]}`);
  }
  return failures.length ? fail(failures.join('; ')) : pass();
}

/**
 * The voice guard: tone rule T12's banned words, tone rule T8's third person and the desk's own
 * mechanics (`internalMechanicsMatch`: a separate job opened, a case, a handoff), read over the
 * desk's own sentences. "Ben here" is the first person; his sign-off and his fixed lines are his
 * and are not read.
 */
export function checkVoice(input: GuardInput): GuardVerdict {
  for (const sentence of ownSentences(input)) {
    const banned = voiceHit(sentence, input.speaker === 'handyman');
    if (banned) return fail(`a word the desk never uses ("${banned}", in "${sentence}")`);
    const third = thirdPersonMatch(sentence);
    if (third)
      return fail(
        `Ben, the office, the team or a colleague in the third person ("${third}", in "${sentence}"): write for the business as "we"`,
      );
    const mechanics = internalMechanicsMatch(sentence);
    if (mechanics)
      return fail(
        `the desk's own mechanics ("${mechanics}", in "${sentence}"): say what happens for the customer, never how the desk files or hands it on`,
      );
  }
  return pass();
}

/**
 * The held items whose part of the turn the reply must say nothing about: those with no fixed
 * line to carry (money, a date change, a date nobody can confirm, a question with no source,
 * "cannot book", a subject no lane took). A callback or a change of details carries Ben's line,
 * which is the answer; a fixed-line-only item stops the conversation before any reply; a chase and
 * an expired quote are the quote itself, and what may be said of it is the Quoting note's rule
 * (composer.ts `laneNoteLine`), which a reissue answers in the same reply.
 */
const SILENT_PART_KINDS: ReadonlySet<HeldKind> = new Set<HeldKind>([
  'money',
  'date_change',
  'date_unconfirmed',
  'no_source',
  'cannot_book',
  'third_subject',
  'no_lane',
]);

/** Whether two stems are one word in two forms the light stemmer leaves apart ("replace", "replacement"): one, at least five letters long, the whole start of the other. "Plastic" and "plastering" stay two words. */
const sameRoot = (a: string, b: string): boolean => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.startsWith(short);
};

/** Stems that name the booking itself, never a change to it (lexicon.ts `contentWords`). */
const BOOKING_WORDS: ReadonlySet<string> = new Set([
  'appointment',
  'book',
  'visit',
  'date',
  'day',
  'job',
  'slot',
]);

/**
 * The held-part guard (the captain's ruling of 18 Sep 2026: where the desk cannot answer it holds
 * for Ben and says nothing about the held part). A hold names the part of the turn it stands for
 * (lexicon.ts `turnParts`); the words that belong to that part alone, less the job's own words and
 * the words of the parts still being answered, are the held subject, and a sentence of the desk's
 * own that carries one speaks to it. "Good question, that one's for Ben to confirm!" beside a held
 * "do you supply the key safe?" passed every guard on 23 Sep 2026; this is where it stops.
 *
 * One sentence is not speech about a held part: the date that stands, said beside a held change to
 * it. Scheduling holds the change and hands the booked date to be confirmed with it (composer.ts
 * `date_change_held`: "confirm what is booked now if the diary gave it"), and that confirmation has to
 * name the booking. "Just to confirm, the appointment's currently booked for 11 October 2026" was
 * refused twice here for the word "appointment" in "move the appointment to the following week", so
 * the customer heard nothing (the golden journey, 1 Oct 2026). A sentence stating the booked date the
 * diary gave on this run may carry the words that name the booking; a word of the change itself
 * ("move", "the following week") is still refused.
 */
export function checkHeldPart(input: GuardInput): GuardVerdict {
  // A send a person licensed (Ben's priced quote) answers no turn of theirs, so no part of one is held against it.
  if (input.prompted === 'human_action')
    return { result: 'pass', note: 'a person licensed this send; it answers no customer turn' };
  const items = input.file.held.filter(
    (i) => i.asked && SILENT_PART_KINDS.has(heldKindOf(i) ?? ('' as HeldKind)),
  );
  if (!items.length) return pass();
  const parts = turnParts(input.turn.body);
  const held = parts.filter((p) => items.some((i) => partHeldBy(p, i.asked)));
  if (!held.length) return { result: 'pass', note: 'an item is held, but none names a part of this turn' };
  const unheld = parts.filter((p) => !held.includes(p));
  const known = new Set<string>();
  for (const p of unheld) for (const w of Array.from(contentWords(p))) known.add(w);
  // The job's own words are not the held subject: a held "do you supply the shelf brackets?" beside a shelf being scoped leaves "shelf" free.
  if (input.file.job.type) for (const w of Array.from(contentWords(input.file.job.type))) known.add(w);
  // So is the job Scoping is asking about on this very turn, before any fact names it.
  for (const u of input.proposedUnknowns ?? []) for (const w of Array.from(contentWords(u))) known.add(w);
  for (const f of input.file.facts)
    if (f.source.kind === 'thread' && f.key !== 'location')
      for (const w of Array.from(contentWords(f.value))) known.add(w);
  // A word of the job in another form is still the job's word: "the tap replacement" on a file whose job is "replace the kitchen
  // tap". Read as the held subject, it refused "The tap replacement on its own is £145.00" twice beside a held "what does the tap
  // replacement include?", so the price the customer asked for in the same breath never went (the golden journey, 1 Oct 2026).
  const jobsOwn = (w: string) => known.has(w) || Array.from(known).some((k) => sameRoot(k, w));
  const subject = new Map<string, string>();
  for (const p of held) for (const w of Array.from(contentWords(p))) if (!jobsOwn(w)) subject.set(w, p);
  if (!subject.size)
    return {
      result: 'pass',
      note: 'the held part shares every word with the job or the rest of the turn, so nothing marks it out',
    };
  const looked = new Set(input.lookedUp ?? []);
  const bookedDates = input.file.facts
    .filter((f) => f.key === 'booked_date' && f.source.kind === 'diary' && looked.has(f.id))
    .map((f) => f.value);
  const changeOfDateOnly = (part: string) =>
    items.filter((i) => partHeldBy(part, i.asked)).every((i) => heldKindOf(i) === 'date_change');
  for (const sentence of ownSentences(input)) {
    const confirmsWhatStands = bookedDates.some((d) => sentence.includes(d));
    const hit = Array.from(contentWords(sentence)).find(
      (w) =>
        subject.has(w) && !(confirmsWhatStands && BOOKING_WORDS.has(w) && changeOfDateOnly(subject.get(w)!)),
    );
    if (hit)
      return fail(
        `the reply speaks to a part held for a person ("${subject.get(hit)}"): "${sentence}". Say nothing about it, not a word; answer only the rest, or nothing`,
      );
  }
  return pass();
}

/**
 * The guards with nothing to say, for a result that carries no composed reply at all: a clock pass,
 * or a quote held before the composer ran. The record is always all of them, so a reader never has to
 * work out whether a missing guard means it failed.
 */
export function noReplyToCheck(): Record<GuardName, GuardVerdict> {
  return Object.fromEntries(
    GUARD_NAMES.map((g) => [
      g,
      { result: 'pass', note: 'no reply was composed, so there was nothing to check' },
    ]),
  ) as Record<GuardName, GuardVerdict>;
}

/** Every guard, always all of them, so the planned send records each result. */
export function runGuards(input: GuardInput): GuardOutcome {
  const guards: Record<GuardName, GuardVerdict> = {
    figure: checkFigure(input),
    date_time_duration: checkDate(input),
    commitment_fault: checkCommitment(input),
    business_claim: checkBusinessClaim(input),
    disclosure: checkDisclosure(input),
    one_reply: checkOneReply(input),
    ask_ledger: checkAskLedger(input),
    regulated: checkRegulated(input),
    length: checkLength(input),
    voice: checkVoice(input),
    held_part: checkHeldPart(input),
  };
  const failures = GUARD_NAMES.filter((g) => guards[g].result === 'fail').map(
    (g) => `${g}: ${guards[g].note}`,
  );
  const outcome: GuardOutcome = { ok: failures.length === 0, guards, failures };
  noteGuards(input.reply, outcome);
  return outcome;
}

// ---------------------------------------------------------------- the approver slot

export const BEN: ApproverSlot = { kind: 'human', id: 'ben' };

/** Who may release a held job. Ben for a homeowner; for a tenant issue the landlord's rules, then the landlord, then Ben (no rules yet). */
export function approverFor(file: CaseFile, _exception: string | null): ApproverSlot {
  const tenant = file.parties.find((p) => p.role === 'tenant');
  const landlord = file.parties.find((p) => p.role === 'landlord');
  if (tenant && landlord)
    return { kind: 'rules', id: landlord.personId, then: { kind: 'human', id: landlord.personId } };
  return BEN;
}

/** Releases held items only from the named approver and only with words recorded (case-file.ts `releaseItems`). */
export function release(
  file: CaseFile,
  approver: ApproverSlot,
  words: string,
  itemIds?: readonly string[] | null,
): Outcome<unknown> {
  if (itemsAnsweredBy(file, itemIds).some((i) => !sameApprover(i.approver, approver)))
    return { ok: false, reason: 'only the named approver may release' };
  return releaseItems(file, approver, words, itemIds);
}

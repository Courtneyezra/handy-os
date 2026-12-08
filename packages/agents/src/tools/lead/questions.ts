/**
 * The questions the agent asked on the thread that the customer has not answered yet (the captain's
 * bench, 22 Oct 2026: the agent said the quote would follow while "is that everything?" and "will
 * you be supplying the new toilet seat?" were unanswered, and asked the shelves supply question again
 * in new words as if it were new).
 *
 * What was asked is read off the thread: every scoping question in the agent's messages, a call
 * invitation aside, and never one in the customer's own words that an approved copy quotes back to
 * them (`ourWords`: the web form's acknowledgement quoting "can somebody help with a job?" held the
 * lead out of ready on a question nobody asked them). A later question that asks the same thing
 * again is a reminder of the first, not a question of its own, and a question that asks two things
 * joined by "and" is two (`askParts`). A question is settled when the agent marked it settled
 * (`update_brief`'s `settled_questions`), which the case record keeps (`LeadCase.settledQuestions`)
 * for every later turn.
 *
 * "Is that everything?" is never open: the captain's 23 Oct 2026 answer ("(b) Never ask it",
 * superseding answer 187) makes the job list what the customer has described, so one asked on an
 * older thread waits on nothing and is never reminded.
 *
 * Pure: it reads the case and nothing else.
 */
import { APPROVED_TEMPLATES } from '@handy-os/contracts';
import { contentWords, sentencesOf } from '@handy-os/desk';
import { RE_JOB_LIST_QUESTION } from '../../quoting/job-list';
import type { LeadCase } from './types';

/** A question the agent asked that is still waiting on the customer. */
export interface OpenQuestion {
  id: string;
  message: number;
  text: string;
  /** Times it has been put to the customer: 1, then one more for each reminder. */
  asked: number;
  /** The message that last put it to them. */
  lastAsked: number;
}

/** A reply that says it is coming back to something already asked. */
export const RE_REMINDER =
  /\b(?:just (?:checking|to check|a reminder|following up)|(?:going|coming) back to|as I asked|I asked (?:earlier|before)|from earlier|you didn['’]?t say|did you (?:get a chance|see)|still need to know|one thing I still need|reminder|when you get a (?:chance|moment)|in case (?:it|my (?:last )?message) (?:got|was) missed)\b/i;

/** A reply that tells the customer the quote is coming. */
export const RE_QUOTE_PROMISE =
  /\b(?:quote|price)s?\b[^.?!]{0,40}\b(?:follows?|following|on (?:its|the) way|coming|will be (?:with you|sent|ready)|shortly|soon)\b|\b(?:send|get|have) (?:you |over )?(?:the|your|a) (?:quote|price)\b/i;

/**
 * Words that say the quote is still to come, beyond `RE_QUOTE_PROMISE`: the quote-link line and the
 * wait line too. Never true once a version has gone to her, nor in the message that carries it.
 */
export const RE_QUOTE_COMING = new RegExp(
  [
    RE_QUOTE_PROMISE.source,
    String.raw`\bon (?:its|the) way\b`,
    String.raw`\bwithin the hour\b`,
    String.raw`\bcome as a link\b`,
    String.raw`\bonce it['’]?s priced\b`,
  ].join('|'),
  'i',
);

const RE_SUPPLY_WORDS =
  /\b(?:suppl(?:y|ies|ied|ying)|provid(?:e|es|ed|ing)|bought|buy(?:ing)?|purchas(?:e|ed|ing)|sourc(?:e|ed|ing))\b/gi;

/** The words a question is about, with every way of saying "supply" as one. */
export function askWords(text: string): Set<string> {
  return contentWords(text.replace(/\bhow many\b/gi, ' count ').replace(RE_SUPPLY_WORDS, ' supply '));
}

const subjectWords = (text: string, job: string) => {
  const jobWords = askWords(job);
  // "Just checking, ..." says it is a reminder; it is not what the question is about.
  const words = askWords(text.replace(new RegExp(RE_REMINDER.source, 'gi'), ' '));
  return {
    property: new Set([...words].filter((word) => !jobWords.has(word))),
    item: new Set([...words].filter((word) => jobWords.has(word))),
  };
};

const includesAll = (a: Set<string>, b: Set<string>) => [...a].every((word) => b.has(word));
const matchingWords = (a: Set<string>, b: Set<string>) =>
  a.size > 0 && b.size > 0 && (a.size <= b.size ? includesAll(a, b) : includesAll(b, a));

export function sameAsk(a: string, b: string, job: string): boolean {
  const x = subjectWords(a, job);
  const y = subjectWords(b, job);
  for (const property of ['count', ...askWords('supply')])
    if (x.property.has(property) !== y.property.has(property)) return false;
  if (!matchingWords(x.property, y.property)) return false;
  if (!x.item.size && !y.item.size)
    return job.split(';').filter((part) => part.trim()).length === 1 && x.property.size === y.property.size;
  return matchingWords(x.item, y.item);
}

const QUESTION_START =
  '(?:do|does|did|is|are|was|were|am|have|has|had|can|could|will|would|shall|should|may|might|must|what|when|where|which|who|whom|whose|why|how)\\b';
const RE_COMPOUND_ASK = new RegExp(`\\b(?:and|or|but)\\b|[,;]\\s*${QUESTION_START}`, 'i');

/** Whether a question asks only whether the job list is complete, with no other ask after it. */
function onlyJobListAsk(question: string): boolean {
  const asks = [...question.matchAll(new RegExp(RE_JOB_LIST_QUESTION.source, 'gi'))];
  const last = asks.at(-1);
  return (
    !!last &&
    /^\s*(?:just\s+(?:checking|to\s+check)(?:\s+again)?\s*,?\s*)?(?:(?:is|are)\s+there|have\s+you\s+got)?\s*$/i.test(
      question.slice(0, last.index),
    ) &&
    !RE_COMPOUND_ASK.test(question.slice(last.index + last[0].length))
  );
}

/** Where a second question is joined on by "and": "Is it just the one door, and is it an internal door?". */
const RE_SECOND_ASK = new RegExp(`,?\\s+and\\s+(?=${QUESTION_START})`, 'i');

/** A question that asks the customer's name, in the words a reply uses for it. */
export const RE_NAME_ASK =
  /\b(?:your (?:first |full )?name|name (?:to put|should (?:i|we)|shall (?:i|we)|for the quote|to put it under)|(?:what|how|who) (?:should|shall|can|may|do) (?:i|we)[^?.]{0,24}\b(?:call you|your name|address you)|who (?:am i|are we|i['’]m|we['’]re) (?:speaking|talking|chatting|dealing) (?:to|with)|who (?:should|shall|can|may|do) (?:i|we) (?:make|write|put|address|send) (?:the |this |that |it )?(?:quote |price )?(?:it )?(?:out to|under|to)\s*(?=[?.!]*\s*$)|who is the quote for(?=\s*[?.!]*\s*$)|what name (?:is|should) (?:it|the (?:quote|job)) (?:be )?(?:under|in|made out to)|who is this(?=\s*[?.!]*\s*$))\b/i;

/**
 * A question as the parts it asks, each its own question: a customer who answers one part of
 * "Is it just the one door, and is it an internal door?" has not answered the other, so the other
 * stays open however the agent marks the first (the local messaging bench, 23 Oct 2026: "yes just
 * one door please" settled both, and the quote was promised while the door type was unknown).
 */
export function askParts(question: string): string[] {
  const parts = question
    .split(RE_SECOND_ASK)
    .map((part) => part.trim().replace(/[,;:]+$/, ''))
    .filter(Boolean);
  if (parts.length < 2) return [question];
  // The name asked beside the postcode is one question (HAO-651), not a second one.
  if (
    parts.length === 2 &&
    parts.some((part) => /\bpost\s?code\b/i.test(part)) &&
    parts.some((part) => RE_NAME_ASK.test(part))
  )
    return [question];
  return parts.map((part) => {
    const asked = part.charAt(0).toUpperCase() + part.slice(1);
    return asked.endsWith('?') ? asked : `${asked}?`;
  });
}

/**
 * Whether any question in these words asks the customer's name. The pattern's end-of-question anchors
 * are tested one sentence and one and-joined part at a time, so a name asked first in a combined
 * question, or followed by a sentence of thanks, is still a name ask.
 */
export function asksForName(text: string): boolean {
  return sentencesOf(text).some((sentence) =>
    sentence.split(RE_SECOND_ASK).some((part) => RE_NAME_ASK.test(part.trim())),
  );
}

const RE_CLOSING_LINE =
  /^(?:any (?:other )?questions?\b|(?:just )?(?:let us know|give us a shout|shout) if\b|(?:is|does) (?:that|this) (?:all )?(?:ok|okay|alright|all right|sound (?:ok|okay|good|alright|all right)|help|work for you)\b|(?:sound|all) (?:ok|okay|good)\b)/i;

const literally = (copy: string) =>
  copy
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');

/**
 * Each approved copy that quotes the customer in quotation marks (the web form's acknowledgement,
 * `We got your message: "{{2}}"`), as the copy either side of the quote. Greedy, because their
 * words may hold quotation marks of their own.
 */
const RE_QUOTES_CUSTOMER = [
  ...new Set(
    Object.values(APPROVED_TEMPLATES).flatMap(({ body }) =>
      [...body.matchAll(/"\{\{\d+\}\}"/g)].map((slot) => {
        const before = body.slice(0, slot.index).split('}}').at(-1)!;
        const after = body.slice(slot.index + slot[0].length).split('{{')[0]!;
        return `(${literally(before)}\\s*")[\\s\\S]*("\\s*${literally(after)})`;
      }),
    ),
  ),
].map((source) => new RegExp(source));

/** A message without the customer's words an approved copy quotes back: a question there is theirs. */
function ourWords(text: string): string {
  return RE_QUOTES_CUSTOMER.reduce((words, quote) => words.replace(quote, '$1$2'), text);
}

function questionSentence(text: string): boolean {
  return text.trimEnd().endsWith('?');
}

export function questionParts(text: string): string[] {
  return sentencesOf(ourWords(text))
    .filter(questionSentence)
    .flatMap(askParts)
    .filter((part) => !RE_CLOSING_LINE.test(part.trim()));
}

/**
 * A reminded question with a later customer reply needs no further ask, and once the one question
 * after the postcode has its reply (`afterPostcodeAnswered`, ruling 268) neither does any question
 * with a later reply. Nor does one asked before the photo or video ask they answered with a photo or
 * video (`mediaAnswered`, that ask's message): what we asked them to film is their answer (live runs
 * of scenarios 219 and 220 on main, 6 Dec 2026: the photo of the cupboard under the sink came, and
 * the access question asked before the video ask was put to them again in place of the quote). The
 * turn must check that reply before settling it: preserve a supplied answer, otherwise record not
 * known for the handyman to confirm on arrival.
 */
const letGo = (
  q: OpenQuestion,
  thread: LeadCase['thread'],
  afterPostcodeAnswered: boolean,
  mediaAnswered: number | null,
): boolean =>
  (q.asked >= 2 || afterPostcodeAnswered || (mediaAnswered !== null && q.lastAsked < mediaAnswered)) &&
  thread.some((m) => m.from === 'customer' && m.n > q.lastAsked);

/**
 * The questions still waiting on the customer, oldest first: never one let go after its reminder.
 * `isInvitation` tells apart what is never a scoping question, such as the call offer's invitation.
 */
export function openQuestionsOf(
  c: Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'>,
  isInvitation: (q: string, message: number) => boolean,
  afterPostcodeAnswered = false,
  required: (q: OpenQuestion) => boolean = () => false,
  mediaAnswered: number | null = null,
): OpenQuestion[] {
  return askedQuestionsOf(c, isInvitation, required).filter(
    (q) => required(q) || !letGo(q, c.thread, afterPostcodeAnswered, mediaAnswered),
  );
}

/** Questions awaiting settlement from a later reply, which may supply the answer (`letGo`). */
export function letGoQuestionsOf(
  c: Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'>,
  isInvitation: (q: string, message: number) => boolean,
  afterPostcodeAnswered = false,
  required: (q: OpenQuestion) => boolean = () => false,
  mediaAnswered: number | null = null,
): OpenQuestion[] {
  return askedQuestionsOf(c, isInvitation, required).filter(
    (q) => !required(q) && letGo(q, c.thread, afterPostcodeAnswered, mediaAnswered),
  );
}

function askedQuestionsOf(
  c: Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'>,
  isInvitation: (q: string, message: number) => boolean,
  required: (q: OpenQuestion) => boolean,
): OpenQuestion[] {
  const settled = new Set(c.settledQuestions ?? []);
  const job = String(c.brief.fields.job_type?.value ?? '');
  const open: OpenQuestion[] = [];
  for (const m of c.thread) {
    if (m.from !== 'agent') continue;
    sentencesOf(ourWords(m.text))
      .filter(questionSentence)
      .forEach((sentence, i) => {
        askParts(sentence).forEach((text, part) => {
          if (!questionParts(text).length || onlyJobListAsk(text) || isInvitation(text, m.n)) return;
          const again = open.find((q) => sameAsk(text, q.text, job));
          if (again) {
            again.asked++;
            again.lastAsked = m.n;
            return;
          }
          const suffix = part === 0 ? '' : String.fromCharCode(97 + part);
          open.push({ id: `q${m.n}.${i + 1}${suffix}`, message: m.n, text, asked: 1, lastAsked: m.n });
        });
      });
  }

  return open.filter((q) => required(q) || !settled.has(q.id));
}

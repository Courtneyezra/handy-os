/**
 * The questions the agent asked on the thread that the customer has not answered yet (the captain's
 * bench, 22 Oct 2026: the agent said the quote would follow while "is that everything?" and "will
 * you be supplying the new toilet seat?" were unanswered, and asked the shelves supply question again
 * in new words as if it were new).
 *
 * What was asked is read off the thread: every scoping question in the agent's messages, a call
 * invitation aside. A later question that asks the same thing again is a reminder of the first, not
 * a question of its own. A question is settled when:
 *
 *   answered  a yes or no immediately after a single question, an explicit supply statement,
 *             or a postcode given in reply to a postcode question;
 *   listed    for "is that everything?", the customer saying that is all or naming more work;
 *   marked    the agent marked it settled (`update_brief`'s `settled_questions`), which the case
 *             record keeps (`LeadCase.settledQuestions`) for every later turn.
 *
 * Pure: it reads the case and nothing else.
 */
import { contentWords, isQuestion, sentencesOf } from '@handy-os/desk';
import { RE_JOB_LIST_QUESTION } from '../../quoting/job-list';
import type { LeadCase } from './types';

/** A question the agent asked that is still waiting on the customer. */
export interface OpenQuestion {
  /** `q<message>.<place>`: the message it was first asked in and its place among that message's questions. */
  id: string;
  message: number;
  text: string;
  /** Times it has been put to the customer: 1, then one more for each reminder. */
  asked: number;
}

/** A reply that says it is coming back to something already asked. */
export const RE_REMINDER =
  /\b(?:just (?:checking|to check|a reminder|following up)|(?:going|coming) back to|as I asked|I asked (?:earlier|before)|from earlier|you didn['’]?t say|did you (?:get a chance|see)|still need to know|one thing I still need|reminder|when you get a (?:chance|moment)|in case (?:it|my (?:last )?message) (?:got|was) missed)\b/i;

/** A reply that tells the customer the quote is coming. */
export const RE_QUOTE_PROMISE =
  /\b(?:quote|price)s?\b[^.?!]{0,40}\b(?:follows?|following|on (?:its|the) way|coming|will be (?:with you|sent|ready)|shortly|soon)\b|\b(?:send|get|have) (?:you |over )?(?:the|your|a) (?:quote|price)\b/i;

/** A short reply that answers a yes-or-no question, or says the customer cannot. */
const RE_YES_NO =
  /^\s*(?:yes|yeah|yep|yup|yes please|no|nope|nah|no thanks|sure|not sure|no idea|(?:i )?don['\u2019]?t know|ok(?:ay)?|correct|that['’]?s (?:right|correct|all|it|everything)|just (?:those|these|that|the two|both)|nothing else)\b/i;

/** An opener any reply answers. */
const RE_OPENER =
  /\b(?:how can (?:we|i) help|what can (?:we|i) do for you|(?:anything|what) (?:else )?(?:we|i) can help(?: you)? with)\b/i;

/** The customer answering "is that everything?": that is all, or more work. */
const RE_JOB_LIST_ANSWER =
  /\b(?:that['’]?s (?:all|everything|it)|that is (?:all|everything|it)|just (?:those|these|the two|both|that)|nothing else|(?:also|as well|one more|another (?:job|thing))\b)/i;

/** One word for supplying something, so "will you supply" meets "have you got" and "do you need us to provide". */
const RE_SUPPLY_WORDS =
  /\b(?:suppl(?:y|ies|ied|ying)|provid(?:e|es|ed|ing)|bought|buy(?:ing)?|purchas(?:e|ed|ing)|sourc(?:e|ed|ing)|got|getting)\b/gi;

/** The words a question is about, with every way of saying "supply" as one. */
export function askWords(text: string): Set<string> {
  return contentWords(text.replace(RE_SUPPLY_WORDS, ' supply '));
}

/** Whether two questions ask the same thing, in the same words or new ones: most of their subject in common. */
export function sameAsk(a: string, b: string): boolean {
  const x = askWords(a);
  const y = askWords(b);
  if (!x.size || !y.size) return false;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size) >= 0.75;
}

const RE_COMPOUND_ASK =
  /\b(?:and|or|but)\b|[,;]\s*(?:will|would|is|are|do|does|have|has|can|could|what|when|where|who|how)\b/i;

const scopingQuestions = (text: string, isInvitation: (q: string) => boolean) =>
  sentencesOf(text).filter((s) => isQuestion(s) && !isInvitation(s));

/**
 * The questions still waiting on the customer, oldest first. `isInvitation` tells a call invitation
 * apart, which is the call offer's and never a scoping question.
 */
export function openQuestionsOf(
  c: Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'>,
  isInvitation: (q: string) => boolean,
): OpenQuestion[] {
  const settled = new Set(c.settledQuestions ?? []);
  let open: OpenQuestion[] = [];
  let lastAsked: OpenQuestion[] = [];
  let firstReply = true;
  let singleAsk = false;
  for (const m of c.thread) {
    if (m.from === 'agent') {
      lastAsked = [];
      firstReply = true;
      const questions = scopingQuestions(m.text, isInvitation);
      singleAsk = questions.length === 1 && !RE_COMPOUND_ASK.test(questions[0]!);
      questions.forEach((text, i) => {
        const again = open.find((q) => sameAsk(text, q.text));
        if (again) {
          again.asked++;
          lastAsked.push(again);
          return;
        }
        const q = { id: `q${m.n}.${i + 1}`, message: m.n, text, asked: 1 };
        open.push(q);
        lastAsked.push(q);
      });
      continue;
    }
    if (m.from !== 'customer') continue;
    const answered = new Set<OpenQuestion>();
    if (
      singleAsk &&
      lastAsked.length === 1 &&
      !isQuestion(m.text) &&
      RE_YES_NO.test(m.text) &&
      (firstReply || [...askWords(lastAsked[0]!.text)].some((word) => askWords(m.text).has(word)))
    )
      for (const q of lastAsked) answered.add(q);
    for (const q of open) {
      if (RE_COMPOUND_ASK.test(q.text)) continue;
      if (RE_OPENER.test(q.text)) answered.add(q);
      const supplied = /^\s*i (?:will supply|will provide|am supplying|am providing)\s+(.+?)[.!]?$/i.exec(
        m.text,
      );
      const item = /\b(?:supply|supplying|provide|providing)\s+(.+?)[?]?$/i.exec(q.text);
      if (singleAsk && lastAsked[0] === q && supplied && item && !isQuestion(m.text)) {
        const askedItem = contentWords(item[1]!);
        const suppliedItem = contentWords(supplied[1]!);
        if (
          askedItem.size &&
          askedItem.size === suppliedItem.size &&
          [...askedItem].every((word) => suppliedItem.has(word))
        )
          answered.add(q);
      }
      if (/\bpostcode\b/i.test(q.text) && /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(m.text))
        answered.add(q);
      if (
        singleAsk &&
        lastAsked[0] === q &&
        !isQuestion(m.text) &&
        RE_JOB_LIST_QUESTION.test(q.text) &&
        RE_JOB_LIST_ANSWER.test(m.text)
      )
        answered.add(q);
    }
    open = open.filter((q) => !answered.has(q));
    firstReply = false;
  }
  return open.filter((q) => !settled.has(q.id));
}

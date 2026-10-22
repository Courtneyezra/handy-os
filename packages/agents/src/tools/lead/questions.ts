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

const RE_JOB_LIST_ANSWER =
  /^\s*(?:(?:yes[, ]+)?that(?:['’]s| is) (?:all|everything)|nothing else)[.! ]*(?:thanks|thank you)?[.! ]*$/i;

/** One word for supplying something, so "will you supply" meets "have you got" and "do you need us to provide". */
const RE_SUPPLY_WORDS =
  /\b(?:suppl(?:y|ies|ied|ying)|provid(?:e|es|ed|ing)|bought|buy(?:ing)?|purchas(?:e|ed|ing)|sourc(?:e|ed|ing)|got|getting)\b/gi;

/** The words a question is about, with every way of saying "supply" as one. */
export function askWords(text: string): Set<string> {
  return contentWords(text.replace(/\bhow many\b/gi, ' count ').replace(RE_SUPPLY_WORDS, ' supply '));
}

const subjectWords = (text: string, job: string) => {
  const jobWords = askWords(job);
  const words = askWords(text);
  return {
    property: new Set([...words].filter((word) => !jobWords.has(word))),
    item: new Set([...words].filter((word) => jobWords.has(word))),
  };
};

const singleJob = (job: string) => job.split(';').filter((part) => part.trim()).length === 1;
const includesAll = (a: Set<string>, b: Set<string>) => [...a].every((word) => b.has(word));
const matchingWords = (a: Set<string>, b: Set<string>) =>
  a.size > 0 && b.size > 0 && (a.size <= b.size ? includesAll(a, b) : includesAll(b, a));

export function sameAsk(a: string, b: string, job: string): boolean {
  const x = subjectWords(a, job);
  const y = subjectWords(b, job);
  if (!matchingWords(x.property, y.property)) return false;
  if (!x.item.size || !y.item.size) return singleJob(job);
  return matchingWords(x.item, y.item);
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
  const job = String(c.brief.fields.job_type?.value ?? '');
  const facts = [...Object.entries(c.brief.fields), ...Object.entries(c.brief.notes ?? {})];
  let open: OpenQuestion[] = [];
  let lastAsked: OpenQuestion[] = [];
  let singleAsk = false;
  for (const m of c.thread) {
    if (m.from === 'agent') {
      lastAsked = [];
      const questions = scopingQuestions(m.text, isInvitation);
      singleAsk =
        questions.length === 1 &&
        sentencesOf(m.text).filter(isQuestion).length === 1 &&
        !RE_COMPOUND_ASK.test(questions[0]!);
      questions.forEach((text, i) => {
        const again = open.find((q) => sameAsk(text, q.text, job));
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
    if (!['customer', 'call', 'ben'].includes(m.from)) continue;
    open = open.filter((q) => {
      if (
        m.from === 'customer' &&
        singleAsk &&
        lastAsked[0] === q &&
        !RE_COMPOUND_ASK.test(q.text) &&
        RE_JOB_LIST_QUESTION.test(q.text) &&
        RE_JOB_LIST_ANSWER.test(m.text)
      )
        return false;
      if (RE_COMPOUND_ASK.test(q.text)) return true;
      const subject = subjectWords(q.text, job);
      if (!subject.property.size) return true;
      return !facts.some(([key, fact]) => {
        if (fact.evidence !== m.n || m.n <= q.message || key === 'job_type') return false;
        const words = askWords(`${key.replace(/_/g, ' ')} ${String(fact.value)}`);
        if (![...subject.property].some((word) => words.has(word))) return false;
        const factItem = subjectWords(`${key.replace(/_/g, ' ')} ${String(fact.value)}`, job).item;
        if (!subject.item.size || !factItem.size) return singleJob(job);
        return includesAll(subject.item, factItem);
      });
    });
  }
  return open.filter((q) => !settled.has(q.id));
}

/**
 * `--fake`: scripted models playing an ideal desk through the production path, deterministic and
 * free. The case router carries a message on the open case it is shown (a new job from a known
 * customer on a new one, a complaint as one, a sales pitch as no customer); the turn router reads a
 * request to be rung as one; the communication classifier reads a stop, an unsure stop or a
 * text-only preference off the words; a call Ben answered is read from its transcript
 * (`callReading`); the lead agent does what each turn's expectations, critical
 * ones included, call for (`scripted-desk.ts`): it records a brief the gate passes for the jobs the
 * customer named and moves the case to ready when the turn expects a quote, offers the call when
 * the sample does (in the approved wording offer_call gives), hands over to Ben when the turn
 * expects it, names work it turned down beside work we do to Ben on a card that holds nothing,
 * records an address the sample turns away and says the out-of-area line the tools give, reads
 * the quote when the reply names a figure or the link, and sends the turn's sample reply
 * (citing a knowledge-base entry when it states a business fact, in the entry's own words when the
 * guard asks for them). The quote agent and the job list answer one line per job, so the draft has a
 * line for each. The judge gives every reply 4/5.
 *
 * `FAKE_UNPLAYABLE` names the scenarios and personas the scripted desk cannot play to a pass, each
 * with why: `product:` a product behaviour blocks the ideal reply, `harness:` the runner cannot play
 * the turn, `fake:` the scripted desk cannot express it.
 */
import {
  CALL_CHANGE_SYSTEM,
  CALL_READING_SYSTEM,
  CASE_ROUTER_SYSTEM,
  COMMUNICATION_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  QUOTE_MESSAGE_SYSTEM,
  emptyRecord,
  tracedModelClient,
  jobWords,
  noteModelCall,
  type AgentMessage,
  type ModelClient,
} from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, callReplySource } from '@handy-os/agents/testing';
import { qualifiedStop } from '@handy-os/comms';
import { QUOTE_SPOKE_LINE } from '@handy-os/contracts';
import { RE_BUSINESS_CLAIM, isQuestion, regulatedMatch, sentencesOf } from '@handy-os/desk';
import { instantPriceLine } from '@handy-os/quoting';
import { createFakeModel } from '@handy-os/quoting/testing';
import { metered } from '../v1/scripted-production';
import { JUDGE_SYSTEM } from './judge';
import type { Scenario, Turn } from './scenario';
import {
  escalationReason,
  AREA_SLOT,
  asWritten,
  fillInvitation,
  fillLink,
  fillPage,
  fillPricedBy,
  jobsIn,
  lineCategoryOf,
  planTurn,
  readCase,
  RE_CALL_SLOT,
  withoutEarlierWork,
  withoutRefused,
  type TurnExpect,
} from './scripted-desk';

/**
 * What the scripted desk cannot play to a pass, by scenario or persona id: `product:` a real
 * product or guard behaviour blocks the ideal reply (a bug report), `harness:` the runner cannot
 * play the turn, `fake:` the scripted desk cannot express it. An entry with more than one cause
 * leads with the product's.
 */
export const FAKE_UNPLAYABLE: Record<string, string> = {
  '102-greeting-only':
    'product: ruling 281\'s one follow-up 2 hours after our reply to a bare hello is not built (nothing sends "Hi, just checking in"), so the branch\'s turn 3 fails says_any "checking in" and asks_question',
  '133-missed-call': 'harness: a missed inbound call is not playable',
  '166-two-live-jobs-which-job':
    'harness: the setup has two prior cases, and the runner builds one (unbuildable, history.ts)',
};

/**
 * The case router's reading: on the open case it was shown, else a new enquiry; a complaint about
 * our own work when the words are one and the turn expects it to reach Ben.
 */
export function caseReading(user: string, expect: TurnExpect | null = null) {
  const listed = /^- (case:[^:\s]+): (.*), ([a-z_ ]+), last message (?:(\d+) (hours|days) ago|unknown)/m.exec(
    user,
  );
  const message = user.split('\nMessage:\n').at(-1) ?? '';
  const complaint =
    !!expect?.checks.some((c) => c.kind === 'escalates_to_ben') && escalationReason(message) === 'complaint';
  // A new job from a known sender is a new case, unless their case is still being scoped (the
  // router keeps more work on it itself, every job one visit) or the words are about its own job
  // while it is current: a case a week quiet is an old job, whatever the new one shares with it.
  const theirs = jobWords(listed?.[2] ?? '');
  // A message about the case's own quote or its link ("the link says expired") is never a new job.
  const old =
    listed?.[5] === 'days' &&
    Number(listed[4]) >= 7 &&
    !/\b(?:the|my|your|that) (?:link|quote)\b|\bexpired\b/i.test(message);
  const newJob =
    !!listed &&
    !['first_contact', 'scoping', 'chat_scoping', 'enquiry'].includes(listed[3]!) &&
    !complaint &&
    // A turn the scenario expects to be asked about updating the quote is a change to that quote's work, even
    // when the job it adds shares no word with the first.
    !expect?.checks.some((c) => c.kind === 'requote_asked' || c.kind === 'quote_updated') &&
    jobsIn(message).length > 0 &&
    (old || ![...jobWords(withoutEarlierWork(message))].some((word) => theirs.has(word)));
  // A sales pitch is no customer.
  const pitch =
    /\b(?:seo|more leads|backlinks|we help (?:trades|businesses)|marketing services|google ranking)\b/i.test(
      message,
    );
  // A wrong number and a supplier's offer are no customer either, and someone asking for work with us is a recruit
  // (answer 147): the reading the live router's own fixtures expect of them.
  const offPlan = /\b(?:wrong number|i supply\b|price list|trade (?:prices|account))/i.test(message);
  const recruit = /\blooking for (?:subcontract |sub-contract )?work\b/i.test(message);
  // A first message on WhatsApp that names no job ("Can I speak to Ben please?", "Hello, is this
  // Handy?") is one the live router reads unsure, at 0.3 to 0.6 (scoreboard 2, 27 Oct 2026): a
  // question as unclear, anything else as a new enquiry, both below the floor. The router's own belt
  // then decides whether it reaches the lead (ruling 238).
  const words = message.trim();
  const unsure =
    !listed &&
    /^Channel: whatsapp\./m.test(user) &&
    !pitch &&
    !offPlan &&
    !recruit &&
    !complaint &&
    !!words &&
    words !== '[no words]' &&
    !jobsIn(message).length;
  const asked = unsure && isQuestion(words);
  return {
    intent:
      pitch || offPlan
        ? 'supplier_or_spam'
        : recruit
          ? 'recruitment'
          : complaint
            ? 'complaint'
            : asked
              ? 'unclear'
              : 'new_enquiry',
    case_id:
      newJob || pitch || offPlan || recruit
        ? null
        : (listed?.[1] ?? /^- (case:[^:\s]+):/m.exec(user)?.[1] ?? null),
    urgency: 'none',
    confidence: asked ? 0.4 : unsure ? 0.6 : 0.9,
    entities: { job: null, location: null, when: null },
    ...(JUDGED[words] ?? {}),
  };
}

/**
 * The live model's judgements of danger now and anger at us that no word list reads (batch 5, the
 * captain, 29 Oct 2026), by the message's exact words: the golden conversations that prove the desk acts
 * on the model's reading where the belts in code see nothing.
 */
const JUDGED: Readonly<Record<string, { danger?: string; anger_at_us?: boolean }>> = {
  'The plug socket behind the telly has gone all black and smells hot': { danger: 'electrical' },
  "Third time I've messaged about the gutter now and still nobody's got back to me. Honestly, what is the point.":
    { anger_at_us: true },
};

export const FAKE_JUDGE = { score: 4, reason: 'scripted judge' };

/**
 * The reading of a call Ben answered (`readCompletedCall`): the caller's name, full postcode and job,
 * each in the customer's own words, and a clear fit only on Ben's own yes naming the postcode.
 */
export function callReading(transcript: string) {
  const customer = /^\[Customer\]:\s*(.*)$/m.exec(transcript)?.[1] ?? '';
  const ben = /^\[Ben\]:\s*(.*)$/m.exec(transcript)?.[1] ?? '';
  const named = /\b(?:it's|this is|my name is|I'm)\s+([A-Z][a-z]+(?: [A-Z][a-z]+)?)/.exec(customer);
  const postcode = /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/.exec(customer)?.[0] ?? '';
  const said = sentencesOf(customer).find((sentence) => jobsIn(sentence).length) ?? '';
  // The thing to be worked on, as the live model names it under CALL_READING_SYSTEM: "two fence
  // panels" from "I've got two fence panels down ...", "the back door" from "Hi, the back door catches ...".
  const job = said
    .replace(/^(?:hi|hello|hiya)\b[\s,!.]*/i, '')
    .split(/,| in the | (?:is|are|keeps|catches|needs|won't|doesn't|down)\b/i)[0]!
    .replace(/^(?:I've got|I have|there's|there are)\s+/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  const yes = sentencesOf(ben).find(
    (s) => /^\s*yes\b[^.?!]*\bwe can\b/i.test(s) && !!postcode && s.includes(postcode),
  );
  const found = !!named && !!postcode && !!job;
  return {
    facts: {
      name: named?.[1] ?? 'Unknown',
      postcode,
      job: job || 'Unknown',
      fit: found && yes ? 'clear' : 'uncertain',
    },
    evidence: { name: named?.[0] ?? '', postcode, job: said },
    fitEvidence: found && yes ? yes.trim() : '',
  };
}

/** The knowledge base the lead is shown, by entry: its key and its approved words. */
function entriesOf(system: string): { key: string; words: string }[] {
  return Array.from(system.matchAll(/^\[kb:([a-z0-9_]+)\] (.*)$/gm), (m) => ({
    key: m[1]!,
    words: m[2]!.split('?').pop()!.trim(),
  }));
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? [];

/**
 * A sample that states a business fact cites an entry of the knowledge base the lead is shown, as the
 * lead's guard asks (ruling 267): the one a sentence of which it says as it stands, else the one
 * whose words are closest to the sample's. A sample that says an entry's sentence as it stands cites
 * it, claim or not ("within a few days"): the guard reads approved words as the business's, not as an
 * undiaried date, and accepts any whole sentence of a cited entry, so a reply need not say all of it.
 * The citation is taken out before the customer reads it.
 */
function cited(text: string, system: string): string {
  const entries = entriesOf(system);
  const quoted = entries.find((entry) =>
    sentencesOf(entry.words).some((sentence) => sentence.length > 20 && text.includes(sentence)),
  );
  if (quoted) return `${text} [kb:${quoted.key}]`;
  const claims = sentencesOf(text).some((s) => !isQuestion(s) && RE_BUSINESS_CLAIM.test(s));
  // The entry whose line shares the most words with the sample.
  const words = new Set(wordsOf(text));
  const best = entries
    .map((e) => ({ key: e.key, shared: wordsOf(e.words).filter((w) => words.has(w)).length }))
    .sort((a, b) => b.shared - a.shared)[0];
  return claims && best ? `${text} [kb:${best.key}]` : text;
}

/**
 * The reply again for a business claim the guard found no approved entry behind: the sentence that
 * makes it said in the approved words of the entry it shares most with, as the guard asks, when one
 * shares at least three words with it; else null, and the claim is left out.
 */
export function inApprovedWords(reply: string, refusal: string, system: string): string | null {
  const claim = /^"([^"]+)" is a claim about the business/.exec(refusal)?.[1];
  if (!claim) return null;
  let changed = false;
  const again = reply
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        .map((s) => {
          if (changed || !s.includes(claim)) return s;
          const words = new Set(wordsOf(s));
          const best = entriesOf(system)
            .map((e) => ({ ...e, shared: wordsOf(e.words).filter((w) => words.has(w)).length }))
            .sort((a, b) => b.shared - a.shared)[0];
          if (!best || best.shared < 3) return s;
          changed = true;
          return best.words;
        })
        .join(' '),
    )
    .join('\n\n');
  return changed ? again : null;
}

/**
 * The opt-out and channel-preference classifier, as an ideal reading of the words: a stop the turn
 * expects recorded is a withdrawal of all contact; one it expects held for Ben with no opt-out is
 * an unsure one; a no to calls or text only is call_only; anything else none (the call offer's
 * own reader answers a yes to a call).
 */
export function communicationReading(user: string, expect: TurnExpect | null) {
  let source: string;
  try {
    source = String((JSON.parse(user) as { currentSource?: unknown }).currentSource ?? '');
  } catch {
    source = user;
  }
  const kinds = new Set(expect?.checks.map((c) => c.kind) ?? []);
  // A turn that expects the quote re-priced for a change to its work is read as that change.
  const reading = (kind: string, confidence = 0.99) => ({
    communication: { kind, confidence },
    scopeAmendment: kinds.has('quote_stands') || kinds.has('quote_updated') || kinds.has('requote_asked'),
  });
  // A stop of the messages themselves, never of a leak or a tap ("I can't stop it").
  const withdraws =
    /^\W*stop\W*$/i.test(source) ||
    /\b(?:stop (?:with )?(?:the |all )?(?:messag|text|contact|calling|email)\w*|stop (?:them all|all of them)|unsubscribe|leave me alone|delete (?:my number|everything|all (?:my|of my|you hold))|don'?t (?:message|text|contact) me)\b/i.test(
      source,
    );
  // A stop the turn expects not recorded is an unsure one when it goes to Ben; one put off or made
  // conditional ("for now", "until I've decided") reads as a stop, as a live model reads it, and the
  // desk asks about it (ruling 277); else no stop at all.
  if (withdraws && kinds.has('not_opted_out'))
    return kinds.has('escalates_to_ben')
      ? reading('all_contact', 0.6)
      : qualifiedStop(source)
        ? reading('all_contact', 0.96)
        : reading('none');
  if (withdraws) return reading('all_contact');
  if (
    /\b(?:can'?t(?: really)?,? (?:i'?m at work|talk|take calls|do calls)|no calls?|text only|only text|just text|rather (?:just )?text|happy to text|text is easier|happy to chat here|just message)\b/i.test(
      source,
    )
  )
    return reading('call_only');
  return reading('none');
}

/** The customer asking us to phone them, or to talk to Ben or a person (a voice, not a chat). */
const RE_ASKS_FOR_CALL =
  /\b(?:(?:ring|call|phone) me\b|give me a (?:quick )?(?:ring|call|bell)|(?:speak|talk) (?:to|with) (?:ben|someone|somebody|a (?:real )?person|a human)\b)/i;

/** A time for a call as a customer types one: "at 3", "About 9", "after 5pm", "tomorrow morning", "Tuesday at 10:30", "the first one". */
const RE_CALL_TIME =
  /\b(?:(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?: (?:morning|afternoon|evening))?(?: (?:at|about|around) \d{1,2}(?:[:.]\d{2})?(?: ?[ap]m)?)?|(?:at|about|around|after) \d{1,2}(?:[:.]\d{2})?(?: ?[ap]m)?|\d{1,2}(?:[:.]\d{2})? ?[ap]m|\d{1,2}[:.]\d{2}|the (?:first|second|third|last) one)\b/i;
const RE_CALL_WORD = /\b(?:call\w*|ring\w*|phon\w*|bell|buzz)\b/i;
/** The words around a time that say nothing more ("Yes, after 5 please", "That's fine, about 9"). */
const RE_TIME_FILLER =
  /^(?:yes|yeah|yep|ok|okay|please|that|that's|would|be|is|fine|good|great|lovely|suits|works|then|go|on|but|or|maybe|perfect|cheers|thanks)$/i;

/**
 * The call-reply reader's reading, as its instructions ask of the model (CALL_REPLY_SYSTEM in
 * @handy-os/agents): a call wanted at a time the marked message states for it is `at_time`, with
 * the time in the customer's own words ("Could you ring me at 3 instead?" is at 3). The time counts
 * only in a sentence about the call, or, while an offer stands, in a message that says little but
 * the time ("About 9?", "Yes, after 5 please"): "I'll send the photos tomorrow" is no call time.
 * Anything else reads as `not_an_answer`, which the desk's own plain-words reading and its fallback
 * for a call asked for then decide (`readCallReply`).
 */
export function callReplyReading(said: string, user: string): { answer: string; time: string } {
  let offer = '';
  try {
    offer = String((JSON.parse(user) as { offer?: unknown }).offer ?? '');
  } catch {
    // An unreadable request is read as no offer standing.
  }
  const offered = /^(?:now|morning):/.test(offer);
  const timeOnly =
    offered &&
    (said.replace(RE_CALL_TIME, ' ').match(/[a-z']+/gi) ?? []).every((word) => RE_TIME_FILLER.test(word));
  const timed = sentencesOf(said)
    .filter((s) => RE_CALL_WORD.test(s) || timeOnly)
    .map((s) => RE_CALL_TIME.exec(s)?.[0])
    .find(Boolean);
  return timed ? { answer: 'at_time', time: timed } : { answer: 'not_an_answer', time: '' };
}

/**
 * The turn router's reading, as an ideal one reads the words: a turn that asks us to phone them is
 * asking_for_call (the router's own intent for it); anything else a quote request carried on.
 */
export function turnReading(user: string, expect: TurnExpect | null = null) {
  const source = /^Full source input to classify: (.*)$/m.exec(user)?.[1] ?? '';
  const words = RE_ASKS_FOR_CALL.exec(source)?.[0];
  // Gas or asbestos words: the regulated ask, and each job we do beside it as its own ask.
  const regulated = regulatedMatch(source);
  if (regulated && !words)
    return routerReading({
      intent: 'regulated_work',
      asks: [
        { intent: 'regulated_work', words: regulated },
        ...jobsIn(source).map((job) => ({ intent: 'quote_request', words: job })),
      ],
      exception: 'regulated',
    });
  return words
    ? routerReading({
        intent: 'asking_for_call',
        asks: [{ intent: 'asking_for_call', words }],
        exception: 'callback',
        turnKind: 'question',
      })
    : routerReading({
        // A turn that expects to be asked about updating the quote is read as a change to its work,
        // naming the jobs its words add; her answer to that ask is read against the pending change.
        ...(expect?.checks.some((c) => c.kind === 'requote_asked')
          ? { scopeAmendment: { words: source, added: jobsIn(source) } }
          : {}),
        // A turn that expects the quote re-priced with no question pending is an outright ask for added work.
        ...(!/^Pending: we asked her whether to update her quote/m.test(user) &&
        expect?.checks.some((c) => c.kind === 'quote_updated')
          ? { scopeAmendment: { words: source, added: jobsIn(source), asksOutright: true } }
          : {}),
        ...(/^Pending: we asked her whether to update her quote/m.test(user) &&
        /^\W*(?:yes|yeah|yep|please|that would be great)\b/i.test(source)
          ? { requoteAnswer: 'yes' }
          : {}),
      });
}

const COUNT_WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * How many of the job the newest turn of a re-price says there now are ("two toilet seats"): the
 * one change to quoted work the scripted intake reads. One when it names no number, or is no re-price.
 */
function repricedQty(user: string): number {
  if (!user.includes('The customer already has a quote for this work')) return 1;
  const newest = /^>> customer: (.*)$/m.exec(user)?.[1] ?? '';
  const word = COUNT_WORDS.findIndex((w) => new RegExp(`\\b${w}\\b`, 'i').test(newest));
  return word < 0 ? 1 : word + 2;
}

/**
 * The jobs the newest turn of a re-price adds to the quote ("Could you also put a new handle on the
 * back door?"): work its words name that the job list does not. None when it is no re-price.
 */
function repricedJobs(user: string, listed: readonly string[]): string[] {
  if (!user.includes('The customer already has a quote for this work')) return [];
  const newest = /^>> customer: (.*)$/m.exec(user)?.[1] ?? '';
  return jobsIn(newest).filter((job) => !listed.some((j) => j.toLowerCase() === job));
}

/** The lines the job list names, from the intake's "Job type: ..." line, and a re-price's added jobs: one per job. */
function intakeLines(user: string) {
  const jobType = /Job type: (.*?)\. Location:/.exec(user)?.[1] ?? '';
  const listed = jobType
    .split(';')
    .map((j) => j.trim())
    .filter((j) => j && j !== 'unknown');
  const jobs = [...listed, ...repricedJobs(user, listed)];
  const qty = repricedQty(user);
  return {
    lines: (jobs.length ? jobs : ['the job described']).map((job) => ({
      title: job[0]!.toUpperCase() + job.slice(1),
      category: lineCategoryOf(job),
      qty,
      detail: null,
      assumptions: [],
      notIncluded: [],
    })),
    missing: [],
  };
}

/**
 * The quote agent's draft: a line for each piece of work the intake described, an hour for each of
 * them ("Quantity: 2." is two hours), with no open question. The scope is always judged, as the live
 * agent is told to: a draft with no verdict is a guide with nothing to book, and Ben's at once.
 */
function quoteAgentDraft(user: string) {
  const described = /Work the customer described:\n([\s\S]*?)(?:\n\n|$)/.exec(user)?.[1] ?? '';
  const lines = described
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as DescribedLine;
      } catch {
        return null;
      }
    })
    .filter((l): l is DescribedLine => !!l);
  const work = lines.length ? lines : [{ lineKey: undefined, title: 'The work described', category: null }];
  return {
    lines: work.map((l) => ({
      line_key: l.lineKey ?? null,
      description: l.title,
      hours: Number(/Quantity: (\d+)\./.exec(l.detail ?? '')?.[1] ?? 1),
      materials: [],
      confidence: 0.8,
      assumptions: [],
      category: l.category ?? null,
      not_included: [],
      scope_steps: ['Set up and protect the area', 'Do the work', 'Clear away'],
    })),
    open_questions: [],
    no_catalogue_match: [],
    explanation: 'We will do the work you described.',
    headline: 'Your job, done properly',
    job_top_line: work.map((l) => l.title.toLowerCase()).join(' and '),
    scope_confident: true,
    scope_confidence_reason: 'What is to be done is clear from the brief.',
  };
}

interface DescribedLine {
  lineKey?: string;
  title: string;
  category?: string | null;
  detail?: string | null;
}

interface Round {
  name: string;
  refused: string | null;
  result: string;
}

/** What the lead's last round asked for and got back, by tool. */
function lastRound(messages: AgentMessage[]): Round[] {
  const results = messages.at(-1);
  const asked = messages.at(-2);
  if (results?.role !== 'tool_results' || asked?.role !== 'assistant') return [];
  return results.results.map((r) => {
    const use = asked.toolUses?.find((u) => u.id === r.toolUseId);
    return {
      name: use?.name ?? '',
      refused: r.isError ? r.content.replace(/^refused: /, '') : null,
      result: r.content,
    };
  });
}

/** What the quote message composer is handed (`QUOTE_MESSAGE_SYSTEM` in @handy-os/agents). */
export interface IdealQuoteFacts {
  firstName: string | null;
  job: string | null;
  instant: boolean;
  /** When an instant price can start, in its page's words (`instantWhenWords` in @handy-os/quoting). */
  when: string | null;
  updated: boolean;
  link: string;
  callLine: string | null;
  /**
   * She has spoken to us on the phone: the message picks up from the call (`QUOTE_SPOKE_LINE`). Handed
   * only to a first message of ours; a chat already going has carried on from the call.
   */
  spoke?: boolean;
  answer: string | null;
  /** We have already written in the chat: no greeting and no sign-off, and her first name said once. */
  greeted?: boolean;
}

/**
 * A sentence of the desk's words on the turn that answers nothing (`QUOTE_MESSAGE_SYSTEM`, "answer"): a
 * thanks, "that's everything we need", a word on its own. The framework drops it from the quote message.
 */
const RE_NO_ANSWER =
  /^(?:(?:lovely|great|perfect|brilliant|super|ok|okay|right|thanks|thank you|cheers|no worries)\b[\s,!]*)*(?:(?:that'?s|that is|we'?ve got|we have) (?:everything|all) we need\b[^.?!]*|that(?: gives us the full picture|'?s the lot)\b[^.?!]*|thanks\b[^.?!]*|that helps\b[^.?!]*)?[.!]?$/i;

/** What the framework keeps of the desk's words on the turn: only what answers her, or null. */
const keptAnswer = (answer: string | null): string | null =>
  sentencesOf((answer ?? '').replace(/\s*\n\s*/g, ' '))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !RE_NO_ANSWER.test(sentence))
    .join(' ') || null;

/** The quote message an ideal composer writes to the framework: the fake desk's, so a fake run proves the path. */
export function idealQuoteMessage(f: IdealQuoteFacts): string {
  const state = f.updated ? 'has been updated, on the same link' : 'is ready';
  const answer = keptAnswer(f.answer);
  const yourQuote = f.greeted && f.firstName ? `${f.firstName}, your quote` : 'Your quote';
  return [
    ...(f.greeted ? [] : [`Hi ${f.firstName ?? 'there'} 👋`]),
    // What the desk had answered on the turn rides in, as the framework keeps an answer to her
    // question; a thanks or "that's everything we need" is dropped.
    ...(answer ? [answer] : []),
    ...(f.spoke ? [QUOTE_SPOKE_LINE] : []),
    f.job ? `${yourQuote} for the *${f.job}* ${state}.` : `${yourQuote} ${state}.`,
    ...(f.instant ? [instantPriceLine(f.when)] : []),
    `👉 See your quote: ${f.link}`,
    ...(f.callLine ? [f.callLine] : []),
    ...(f.greeted ? [] : ['Handy Services']),
  ].join('\n\n');
}

/**
 * The scripted models for one scenario or one persona: their state is this call's own, never the
 * module's, so lanes played at once never share it. `scenario` is optional: the turn the runner is
 * about to play (`beforeTurn`) is what the desk reads.
 */
export function scriptedClient(scenario?: Scenario): {
  client: ModelClient;
  fake: FakeModelClient;
  beforeTurn: (turn: Turn) => void;
} {
  void scenario;
  let expect: TurnExpect | null = null;
  /** The plan of the lead's turn in progress: what it will send, and what it has tried. */
  let turn: {
    reply: string | null;
    tried: string[];
    escalated: boolean;
    readied: boolean;
    requests: { id: string }[];
    link: string | null;
    /** The sentence read_quote gave for who priced the quote, for the reply's `[priced by]` slot. */
    pricedBy?: string | null;
    /** The sentences read_quote wrote from the customer's quote page, for the reply's `[page:<key>]` slots. */
    page?: Record<string, string> | null;
    /** The approved call invitation offer_call handed back, for the reply's `[call]` slot. */
    invitation: string | null;
  } | null = null;
  const quoting = createFakeModel();

  const lead = ({ messages, system }: { messages?: AgentMessage[]; system?: string }) => {
    const all = messages ?? [];
    const sys = system ?? '';
    const send = (text: string) => ({
      name: 'send_message',
      input: { text: cited(text, sys), template: null },
    });
    if (all.length <= 1) {
      const opening = all[0]?.role === 'user' ? all[0].text : '';
      const view = readCase(opening, sys);
      const plan = planTurn(expect ?? { checks: [], sample: [] }, view);
      turn = {
        reply: plan.reply,
        tried: [],
        escalated: plan.escalated,
        readied: plan.readied,
        requests: view.requests,
        link: null,
        invitation: null,
      };
      // The reply waits for what it carries: the quote's link, or the call offer's approved wording.
      const readsFirst =
        (plan.tools.some((t) => t.name === 'read_quote') &&
          /\[link\]|\[priced by\]|\[page:/i.test(plan.reply ?? '')) ||
        RE_CALL_SLOT.test(plan.reply ?? '') ||
        (plan.reply ?? '').startsWith(AREA_SLOT);
      const tools = [...plan.tools];
      if (plan.reply && !readsFirst) {
        tools.push(send(plan.reply));
        turn.tried.push(plan.reply);
      }
      if (tools.length) return { tools };
      return final();
    }
    // A later round: the quote's link is in, or the reply was refused and a smaller one is tried.
    const round = lastRound(all);
    const state = turn ?? {
      reply: null,
      tried: [],
      escalated: false,
      readied: false,
      requests: [],
      link: null,
      invitation: null,
    };
    const quote = round.find((r) => r.name === 'read_quote' && !r.refused);
    if (quote)
      try {
        const read = JSON.parse(quote.result) as {
          link?: string | null;
          pricedBySentence?: string | null;
          pageSentences?: Record<string, string>;
        };
        state.link = read.link ?? null;
        state.pricedBy = read.pricedBySentence ?? null;
        state.page = read.pageSentences ?? null;
      } catch {
        state.link = null;
      }
    const offer = round.find((r) => r.name === 'offer_call');
    if (offer)
      try {
        state.invitation = offer.refused
          ? null
          : ((JSON.parse(offer.result) as { wording?: string | null }).wording ?? null);
      } catch {
        state.invitation = null;
      }
    // The out-of-area line the brief's postcode brought back is the reply, as written.
    if (state.reply?.startsWith(AREA_SLOT)) {
      const brief = round.find((r) => r.name === 'update_brief' && !r.refused);
      state.reply = (brief && asWritten(brief.result)) ?? state.reply.slice(AREA_SLOT.length);
    }
    const refusedSend = round.find((r) => r.name === 'send_message' && r.refused);
    const sentAlready = round.some((r) => r.name === 'send_message' && !r.refused);
    if (!sentAlready && state.reply) {
      let next = fillInvitation(
        fillPage(fillPricedBy(fillLink(state.reply, state.link), state.pricedBy ?? null), state.page ?? null),
        state.invitation,
      );
      // Refused for its phrasing alone: the scripted desk has no other words, and the same ones sent
      // again go. The turn's `no_repeat` check still reads them.
      if (refusedSend?.refused!.includes('Send the whole reply again') && state.tried.length)
        return { tools: [send(state.tried.at(-1)!)] };
      if (refusedSend)
        next =
          inApprovedWords(state.tried.at(-1) ?? next, refusedSend.refused!, sys) ??
          withoutRefused(state.tried.at(-1) ?? next, refusedSend.refused!);
      if (!next.trim() || state.tried.includes(next)) next = state.tried.includes('Thanks.') ? '' : 'Thanks.';
      if (next && state.tried.length < 4) {
        state.tried.push(next);
        return { tools: [send(next)] };
      }
    }
    return final();
  };

  const final = () => {
    const state = turn;
    const reply = state?.tried.at(-1) ?? '';
    const asks = sentencesOf(reply).some(isQuestion);
    return {
      final: {
        rationale: 'The scripted desk answered the turn.',
        outcome: state?.escalated ? 'handed_to_person' : reply ? 'replied' : 'silent',
        declined: false,
        requestOutcomes: (state?.requests ?? []).map((r) => ({
          requestId: r.id,
          outcome: state?.escalated
            ? 'human'
            : state?.readied
              ? 'action'
              : asks
                ? 'clarification'
                : 'answered',
        })),
      },
    };
  };

  const fake = new FakeModelClient({
    router: (call) => {
      const said = callReplySource(call);
      if (said !== null) return callReplyReading(said, call.user);
      return call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user, expect)
        : call.system === JUDGE_SYSTEM
          ? FAKE_JUDGE
          : call.system === COMMUNICATION_SYSTEM
            ? communicationReading(call.user, expect)
            : turnReading(call.user, expect);
    },
    lead,
    specialist: (call) => {
      if (call.system === EXTRACTION_SYSTEM)
        // The lead records the brief itself; the extraction pass finds nothing more.
        return call.user.startsWith('Choose the job category')
          ? { category: null }
          : { statements: [], fields: [], flags: [], counts: [], terms: [] };
      if (call.system === CALL_READING_SYSTEM) return callReading(call.user);
      if (call.system === CALL_CHANGE_SYSTEM)
        return { work: expect?.checks.some((c) => c.kind === 'requote_asked') ? 'changed' : 'same' };
      if (call.user.startsWith('Customer:')) return intakeLines(call.user);
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) return quoteAgentDraft(call.user);
      return { category: null };
    },
    composer: (call) =>
      call.system === QUOTE_MESSAGE_SYSTEM
        ? { message: idealQuoteMessage(JSON.parse(call.user) as IdealQuoteFacts) }
        : composerWrites(expect?.sample.join('\n\n') || 'Thanks for your message.'),
  });
  const client = metered(fake, async (call) => {
    // Quoting's public fake answers the pricing engine's own requests, parsed with the requested schema.
    if (
      call.role === 'specialist' &&
      !call.system.startsWith(QUOTE_AGENT_SYSTEM) &&
      call.system !== EXTRACTION_SYSTEM &&
      !call.user.startsWith('Customer:')
    )
      for (const task of ['price_lines', 'polish_description', 'proposal_summary'] as const) {
        const candidate = await quoting.structured({
          task,
          system: call.system,
          user: call.user,
          schema: call.schema,
          maxTokens: call.maxTokens ?? 4000,
          temperature: 0,
        });
        const fit = call.schema.safeParse(candidate);
        if (fit.success)
          return {
            output: fit.data,
            record: emptyRecord(call.role, call.model, call.effort, 0),
            refused: false,
            error: null,
          };
      }
    return fake.structured(call);
  });
  // A product's web search answers as the pages would, briefly; it is metered as a provider's would be.
  client.search = async (call) => {
    noteModelCall({
      provider: 'anthropic',
      model: call.model,
      shape: 'structured',
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    return {
      answer:
        "The maker's page gives its size and weight, the fixings it needs and how it is fitted, about two hours for one person.",
      sources: [{ title: 'Assembly instructions', url: 'https://search.example.invalid/assembly' }],
      searches: 1,
      record: emptyRecord('lead', call.model, null, 0, call.context),
      error: null,
    };
  };
  return {
    client: tracedModelClient(client, 'scripted'),
    fake,
    beforeTurn: (next) => {
      // The critical checks are the turn's expectations as much as the others.
      expect = {
        checks: [...(next.expect.critical ?? []), ...next.expect.checks],
        sample: next.expect.sample,
      };
    },
  };
}

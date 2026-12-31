import {
  hiddenDetails,
  invalidatedJobFields,
  jobFieldKey,
  listedJobs,
  OPEN_FIELD_VALUES,
} from '@handy-os/domain';
/**
 * The lead agent's typed tools (docs/handover/WORK-PACKAGES.md WP3; EVALS.md section 2's closed
 * vocabulary). Each has a strict input schema (TECHNICAL-DECISIONS.md 7) and a guard in code: a call
 * the guard refuses has no effect, and the reason goes back to the model as the tool's result so it
 * can do something else. There is no price tool: nothing here writes a figure, and `send_message`
 * refuses any figure that is not one `read_quote` read from the case's own quote on the same turn
 * (PRD.md section 7, rule 1).
 *
 * The rules each guard holds, and the test that proves it, are listed in the package README under
 * "The lead agent". The guards read the case the turn was handed; the reads go through `LeadPorts`;
 * every change is a `LeadEffect` the caller applies after the loop.
 */
import {
  APPROVED_TEMPLATES,
  CustomerTimeframe,
  DEFAULT_HOUSE_RULES,
  knownName,
  GATE_TAXONOMY,
  ESCALATION_TARGETS,
  LEAD_STATES,
  LEAD_TRANSITION_AUTONOMY,
  launchAutonomy,
  type AutonomyLevel,
  type HouseRules,
  type LadderAction,
  type LeadTool,
  parseTenantDaysNote,
  TENANT_DAYS_NOTE,
  LANDLORD_PAGE_TABS,
  type LandlordPageTab,
} from '@handy-os/contracts';
import {
  BUBBLE_CEILING,
  BUBBLE_MAX_CHARS,
  RE_BUSINESS_CLAIM,
  RE_DATE_TIME_DURATION,
  RE_FIGURE,
  asksForCall,
  contentWords,
  internalMechanicsMatch,
  isSafetyLine,
  SAFETY_LINES,
  stopcockSentence,
  render,
  sentencesOf,
  unacceptedHandymanNamed,
  withoutEmergencyNumbers,
  withoutImmediateAction,
  treeWorkAsked,
} from '@handy-os/desk';
import {
  acceptedFields,
  assumedFields,
  gate,
  listedValue,
  questionBudgetOf,
  ADDED_JOB_QUESTIONS,
  requiredFields,
  tradeDetailsAsked,
  transition as jobTransition,
  type GateMissingField,
  type GateResult,
} from '@handy-os/domain';
import { z } from 'zod';
import { RE_JOB_LIST_QUESTION } from '../../quoting/job-list';
import { RE_REQUOTE_ASK } from '../../requote';
import { approvedFacts, citationsIn, FACT_TOPICS, withoutCitations } from './business-facts';
import {
  caseStanding,
  guaranteeIn,
  paymentTermsIn,
  priceInWordsIn,
  pricingTermsIn,
  unsupportedStateClaim,
} from './commitments';
import {
  RE_QUOTE_COMING,
  RE_QUOTE_PROMISE,
  RE_REMINDER,
  letGoQuestionsOf,
  openQuestionsOf,
  sameAsk,
  questionParts,
  type OpenQuestion,
  asksForName,
} from './questions';
import {
  RE_BRIEF_POSTCODE,
  briefFieldKeys,
  briefPostalAddress,
  categoryFields,
  typedBriefNote,
} from './brief-schema';
import type {
  BriefField,
  BriefValue,
  EscalationReason,
  FlagReason,
  LeadCase,
  LeadMessage,
  LeadQuoteRef,
  LeadToolContext,
  LeadToolDef,
  ToolRun,
} from './types';
import { LANDLORD_CHANGE_TOOLS } from './landlord-changes';
import { landlordBooked, landlordDays, landlordHalves, landlordPence, rosterFor } from './landlord';
import { linkIsUsable } from './types';
import { pageSentenceList, pageStartDay, quotePageSentences } from './quote-page';
import { nameAgain, ownToAnswer, unsureOfVideo, WHO_PRICED_SENTENCE, whoPricedAsked } from './own-to-answer';
import { namesReading } from '../../turn/reply-style';
import { repeatedPhrasing, saidOnceAlready } from './repeats';
import { newBuildOf, scopingBriefOf } from './new-build';

/** What the lead is told when it would hand Ben what is its own to answer (the founder, 26 Nov 2026). */
const OWN_TO_ANSWER: Record<'price_shock' | 'ai_question', string> = {
  price_shock:
    "shock at a price, or haggling, is ours to answer, never a complaint and never Ben's (ruling 277): read_quote, say plainly what drives the price from the quote's own lines, and give the saving their page offers in pageSentences; hand nothing over",
  ai_question:
    "a question about whether they are talking to AI is ours to answer, honestly and warmly: we're Handy AI, Handy's assistant, a real person here sees every message and can step in. Offer no call for it; a customer who asks is rung. Asked who or what priced a quote they have been sent, read_quote and send its pricedBySentence word for word instead (when it gives none, say we don't have that detail to hand and flag_human with fact_not_approved); hand nothing over",
};

/**
 * What the case's own quote includes or covers: "the quote covers both jobs", "the tap is included".
 * Once read_quote has read that quote on the turn it is a fact of the quote, not of the business.
 */
const RE_QUOTE_CONTENT =
  /\b(?:is|isn'?t|is not|are|aren'?t|are not|be|was|were|comes?|come)\s+(?:all |already |not |also |usually |normally |typically |generally )?(?:included|covered|extra|additional|part of the (?:quote|price|job|cost)|in the (?:quote|price)|on top)\b|\b(?:price|quote|cost|figure|total|that|this|it|which)\s+(?:only |also |just )?(?:covers|includes|excludes|doesn'?t (?:cover|include)|does not (?:cover|include)|won'?t (?:cover|include)|will not (?:cover|include))\b/i;

/** The first claim about the business a sentence makes, or null; with the quote read, what it covers is the quote's. */
function businessClaimIn(sentence: string, quoteRead: boolean): string | null {
  for (const match of sentence.matchAll(new RegExp(RE_BUSINESS_CLAIM.source, 'gi'))) {
    const prefix = sentence
      .slice(0, match.index)
      .split(/[,;:?!]|\b(?:and|but|or)\b/i)
      .at(-1)!
      .trim();
    if (
      /^(?:(?:what|which|how)(?:\s+\w+){0,2}\s+)?(?:do|does|did|is|are|can|could|should|would|will|shall|have|has)\s*$/i.test(
        prefix,
      )
    )
      continue;
    if (!(quoteRead && RE_QUOTE_CONTENT.test(match[0]))) return match[0];
  }
  return null;
}

/**
 * A reply less every whole sentence of the approved words it cites. A long entry is quoted a
 * sentence to a bubble, so for a payment term a sentence of it, as approved, stands like the whole.
 */
function withoutApprovedSentences(text: string, approvedWords: readonly string[]): string {
  return approvedWords
    .flatMap((words) => sentencesOf(words.replace(/\s+/g, ' ')))
    .sort((a, b) => b.length - a.length)
    .reduce(
      (rest, sentence) =>
        rest.replace(
          new RegExp(
            // Only where a sentence starts: at the head of the reply, or after one that ended or an emoji.
            '(?<=(?:^|[.?!]|\\p{Extended_Pictographic}\\uFE0F?)\\s*)' +
              sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
              (/[.?!]$/.test(sentence) ? '' : '(?=\\s|$)'),
            'gu',
          ),
          ' ',
        ),
      text,
    );
}

/** Why a reply does not yet answer who priced their quote, or null: the fixed sentence, once read. */
function whoPricedRefusal(ctx: LeadToolContext, text: string): string | null {
  const { quote, identity } = ctx.leadCase;
  if (!quote || quote.status === 'draft' || !linkIsUsable(quote)) return null;
  // Only where read_quote can run: a refusal nothing could satisfy would leave them with no reply.
  if (!identity.proven || !ctx.config.tools.includes('read_quote') || !whoPricedAsked(ctx.leadCase))
    return null;
  const sentence = ctx.state.pricedBySentence;
  if (sentence === undefined)
    return 'they ask who or what priced their quote: read_quote first, then send its pricedBySentence word for word';
  return sentence && !text.replace(/\s+/g, ' ').includes(sentence)
    ? `they ask who or what priced their quote: the reply must say "${sentence}" word for word; send the whole reply again with it`
    : null;
}

/** The honest no to work we don't take on, which names no fact about the business beyond it. */
const RE_HONEST_DECLINE =
  /\b(?:isn['’]?t|is not|aren['’]?t|are not|not) something we (?:do|take on)\b|\bwe (?:don['’]?t|do not) (?:do|take on)\b/gi;

const ok = (result: unknown): ToolRun => ({ ok: true, result });
const refuse = (refused: string): ToolRun => ({ ok: false, refused });
const priceRefusals = new WeakSet<ToolRun>();
/** A refusal for a price the reply may not give: the reply is rewritten whole, never left in its parts. */
const refusePrice = (refused: string): ToolRun => {
  const run = refuse(refused);
  priceRefusals.add(run);
  return run;
};

/**
 * The action's level on the autonomy ladder, read through the port when a tool decides it and kept
 * for the rest of the turn; never cached past it, so a level a person moved holds from the next turn.
 */
export async function ladderLevel(ctx: LeadToolContext, action: LadderAction): Promise<AutonomyLevel> {
  const levels = (ctx.state.levels ??= {});
  const seen = levels[action];
  if (seen) return seen;
  const level = ctx.ports.autonomy ? await ctx.ports.autonomy(action) : launchAutonomy(action);
  levels[action] = level;
  return level;
}

/** An address outside the service area is work we do not do, turned away at the ladder's level. */
async function turnAwayOutOfArea(ctx: LeadToolContext) {
  const level = await ladderLevel(ctx, 'transition.not_serviceable');
  ctx.effects.push({
    kind: 'transition',
    to: 'not_serviceable',
    autonomy: level === 'auto' ? 'auto' : 'approve',
  });
}

/** The knowledge base as this turn read it, once: the approved entries. */
export async function knowledgeFor(ctx: LeadToolContext) {
  return (ctx.state.knowledge ??= await ctx.ports.knowledge());
}

/** The ladder action a reply is: a nudge's reply is a nudge, any other a message. */
export const replyAction = (ctx: Pick<LeadToolContext, 'trigger'>): 'nudge' | 'send_message' =>
  ctx.trigger === 'nudge' ? 'nudge' : 'send_message';

const atNever = (action: LadderAction, instead: string) =>
  refuse(`the autonomy ladder has ${action} at never, so it is a person's: ${instead}`);

/** The most questions one reply may put to a customer: one useful question, and at most one more beside it. */
export const MAX_QUESTIONS_PER_REPLY = 2;

/** The most sentences one reply may carry: a WhatsApp message, not a letter. */
export const MAX_REPLY_SENTENCES = 4;

/**
 * The approved templates the lead agent may send a customer when the window is shut: utility copy
 * that reopens the conversation truthfully. The desk fills their variables (the customer's name, the
 * job); the agent names only which. Staff templates and marketing templates are never the agent's.
 */
export const LEAD_TEMPLATES = [
  'answer_ready_reopen_v1',
  'holding_line_v1',
  'web_enquiry_ack_context',
] as const;

/** A phone number or an email address in words a model wrote (PRD.md section 7, rule 6). */
export const RE_CONTACT_DETAIL =
  /(?:\+?44\s?\(?0?\)?|\b0)\s?\d(?:[\s-]?\d){8,10}\b|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;

/**
 * The words without the case's own desk email address, the one address a reply may carry, written
 * whole: a longer address it is part of is left for the contact check to refuse.
 */
const withoutDeskEmail = (text: string, desk: string | undefined): string =>
  desk
    ? text.replace(
        new RegExp(`(?<![\\w.%+-])${desk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-]|\\.\\w)`, 'gi'),
        '',
      )
    : text;

const RE_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Every figure of money in a text, in pence. */
export function figuresIn(text: string): number[] {
  const global = new RegExp(RE_FIGURE.source, 'gi');
  return Array.from(text.matchAll(global)).map((m) => {
    const raw = m[0].toLowerCase();
    const digits = Number(raw.replace(/[^0-9.]/g, ''));
    return raw.endsWith('p') && !raw.includes('£') ? Math.round(digits) : Math.round(digits * 100);
  });
}

/** The questions a reply asks, one per sentence that asks. */
export function questionsIn(text: string): string[] {
  return questionParts(text);
}

/** The call offers, in the business's "we" (ruling 269): never "Ben will call". */
const CALL_NOW_INVITATIONS = ['Fancy a quick call?', 'Shall we give you a ring now?'] as const;
/** The offers the desk sent before (a named morning, third person, then Ben's "I"), still read as offers on a thread that carries one. */
const RE_MORNING_INVITATION =
  /^shall (?:we|i) give you a ring (?:this morning|tomorrow morning|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) morning)\?$/;
const EARLIER_INVITATIONS = [
  'shall i give you a ring now?',
  'would you like ben to call now?',
  'would you like ben to call next working morning?',
];

/** Whether the words are a call offer. `now` takes only the wording `offer_call` authorizes today. */
export function isCallInvitation(text: string, when?: 'now'): boolean {
  const said = text.trim().toLowerCase();
  if (CALL_NOW_INVITATIONS.some((phrase) => phrase.toLowerCase() === said)) return true;
  return !when && (RE_MORNING_INVITATION.test(said) || EARLIER_INVITATIONS.includes(said));
}

/** The most sentences one WhatsApp bubble carries (ruling 93: about 160 characters, one or two sentences). */
export const MAX_BUBBLE_SENTENCES = 2;

/**
 * A reply as the short bubbles a person sends (rulings 2, 93): a paragraph of more than two sentences
 * is broken into bubbles of two, and a call offer the model wrote inside a paragraph with other words
 * is lifted out into a bubble of its own, last.
 */
export function asBubbles(text: string): string {
  let offer: string | null = null;
  const bubbles = text.split(/\n\s*\n+/).flatMap((paragraph) => {
    // Lines a paragraph breaks itself (a sign-off) stay as written.
    if (paragraph.trim().includes('\n')) return [paragraph];
    const sentences = sentencesOf(paragraph);
    const invitation = sentences.find((sentence) => isCallInvitation(sentence));
    if (sentences.length < 2) return [paragraph];
    if (invitation) offer = invitation.trim();
    const rest = sentences.filter((sentence) => sentence !== invitation);
    if (!invitation && rest.length <= MAX_BUBBLE_SENTENCES) return [paragraph];
    const out: string[] = [];
    for (let i = 0; i < rest.length; i += MAX_BUBBLE_SENTENCES)
      out.push(rest.slice(i, i + MAX_BUBBLE_SENTENCES).join(' '));
    return out;
  });
  return (offer ? [...bubbles, offer] : bubbles).join('\n\n');
}

/**
 * Whether the customer asked for a call: the router read a call request on this turn, or a message
 * of theirs since anyone else last wrote asks for one. An ask lets the call be offered on the first
 * reply, or again after they declined it (ruling 250: "never offered again in that job unless they ask").
 */
export function customerAskedForCall(leadCase: Pick<LeadCase, 'requests' | 'thread'>): boolean {
  if (leadCase.requests?.some((request) => request.intent === 'asking_for_call')) return true;
  const since = leadCase.thread.findLastIndex((m) => m.from !== 'customer');
  return leadCase.thread.slice(since + 1).some((m) => asksForCall(m.text));
}

/** A sentence asking the customer for a photo or a video. */
export const RE_MEDIA_ASK =
  /\b(?:send|share|snap|take|grab|pop|attach|upload)\b[^.?!\n]*\b(?:photos?|pictures?|pics?|images?|videos?)\b|\b(?:record|film|shoot|capture|do|make|get)\b[^.?!\n]*\bvideos?\b|\bvideo[ -]?walk-?through\b|\b(?:photos?|pictures?|pics?|videos?)\b[^.?!\n]*\b(?:(?:would|will|that'?d|it'?d)\s+(?:(?:really|also|very|so|be)\s+)*(?:help|helpful|useful|great))\b/i;

/** Words a field's label uses to frame the question, not to name what it is about. */
export const FRAMING_WORDS: ReadonlySet<string> = new Set(['whether', 'which', 'what']);

/** A customer saying photos or a video are on their way ("I'll send one tonight", "will do later"). */
const RE_MEDIA_PROMISE =
  /\b(?:i['’]?ll|i will|gonna|going to)\s+(?:send|share|attach|upload|get|grab|take|snap)\s+(?:(?:you|a|an|the|some|quick)\s+)*(?:photos?|pictures?|pics?|images?|videos?|snaps?)\b/i;
const RE_MEDIA_ACCEPTANCE =
  /^(?:will do|(?:i['’]?ll|i will) send (?:one|it|them))(?:\s+(?:later|tonight|tomorrow|in a bit))?[.!]*$/i;

const RE_MEDIA_NEGATION = /\b(?:not|no|never|cannot|unable)\b|n['’]t\b/i;

/**
 * Ben's asks count as ours: the automatic photo or video request after his call, or one he typed,
 * counts toward the same ask and reminder limits as an agent message.
 */
const isMediaAsk = (m: Pick<LeadMessage, 'from' | 'text'>) =>
  (m.from === 'agent' || m.from === 'ben') && RE_MEDIA_ASK.test(m.text);

/**
 * The message of our photo or video ask that the customer has since answered with a photo or video,
 * or null: what we asked before it is then read from what they sent (`letGo` in questions.ts).
 */
export function mediaAnsweredAt(
  thread: readonly Pick<LeadMessage, 'n' | 'from' | 'text' | 'media'>[],
): number | null {
  const ask = thread.findLast(
    (m, i) => isMediaAsk(m) && thread.slice(i + 1).some((r) => r.from === 'customer' && r.media.length > 0),
  );
  return ask?.n ?? null;
}

/** How many of our messages asked for a photo or a video: the ask, then at most one reminder. */
export function mediaAsksIn(thread: readonly Pick<LeadMessage, 'from' | 'text'>[]): number {
  return thread.filter(isMediaAsk).length;
}

/**
 * Whether the one photo or video ask is spent: we asked for one, the customer has written since,
 * and nothing they sent after the ask carries a photo or video. A promise that one is coming is
 * waited for (answer 19) until they write again without it. The gate then takes a photo field
 * from their description (`photoAskSpent` in @handy-os/domain's gate).
 */
export function photoAskSpent(thread: readonly Pick<LeadMessage, 'from' | 'text' | 'media'>[]): boolean {
  const ask = thread.findIndex(isMediaAsk);
  if (ask < 0) return false;
  const replies = thread.slice(ask + 1).filter((m) => m.from === 'customer');
  if (!replies.length || replies.some((m) => m.media.length > 0)) return false;
  const reply = replies[replies.length - 1]!.text;
  // Negation anywhere deliberately spends the ask; phrase-scoped checks risk blocking a quote on a refusal.
  return (
    RE_MEDIA_NEGATION.test(reply) || !(RE_MEDIA_PROMISE.test(reply) || RE_MEDIA_ACCEPTANCE.test(reply.trim()))
  );
}

/**
 * Whether what we asked about the job has run its course, so a field the taxonomy settles by a
 * photo is taken from the description (`photoAskSpent` in @handy-os/domain's gate): the one photo
 * or video ask is spent, or, with the postcode in, a question we reminded them of went unanswered
 * (the first live run of golden conversation 166, 26 Oct 2026: the posts were asked about in words,
 * reminded, then left, and a first photo ask after the postcode held up the quote).
 */
export function evidenceAskSpent(leadCase: Pick<LeadCase, 'thread' | 'brief'>): boolean {
  if (photoAskSpent(leadCase.thread)) return true;
  if (!leadCase.brief.fields.postcode) return false;
  // Settled or not: a question they were reminded of and wrote past stays asked.
  return (
    letGoQuestionsOf(
      { ...leadCase, settledQuestions: [] },
      (q) => !jobDetailAsks(q).length,
      false,
      (q) => questionRequiredForReady({ ...leadCase, settledQuestions: [] }, q),
    ).length > 0
  );
}

/**
 * Whether the call is still to be offered on this case (rulings 250, 266): call-first is on, the case
 * is being scoped, and nothing bars the offer. A photo or video ask waits until the offer is turned
 * down or left unanswered, so evidence intake never goes ahead of the call.
 */
/**
 * Why one of a reply's questions is not the customer's to answer, or null: it asks what a wall is on
 * a new build, which the quote assumes, or something only a trade can judge. A detail the case's own
 * fields name (the frame under a deck) is the gate's to ask for.
 */
function unaskableOfCustomer(
  c: Pick<LeadCase, 'brief' | 'thread'>,
  questions: readonly string[],
): string | null {
  const asks = (pattern: string) => questions.some((q) => new RegExp(pattern, 'i').test(q));
  if (assumedFields(GATE_TAXONOMY, scopingBriefOf(c)).some((f) => f.newBuild && asks(f.newBuild.askMatch)))
    return 'their home is a new build, so the quote assumes a plasterboard wall and says so: never ask what the wall is';
  const own = [...acceptedFields(GATE_TAXONOMY, c.brief), ...(c.brief.reopened?.fields ?? [])];
  const trade = questions
    .flatMap((q) => tradeDetailsAsked(GATE_TAXONOMY, q))
    .find((detail) => !own.some((f) => new RegExp(detail.askMatch, 'i').test(f.label)));
  return trade
    ? `a customer cannot be expected to judge this (a board's profile or thickness, what lies under a floor), so never ask it: ask for a short video of it if the one video ask is still to come, otherwise record it as "${NOT_KNOWN}" or leave it for the handyman to check on arrival`
    : null;
}

/** The business's house rules for this case: its settings, or the defaults where none reached the case. */
export const rulesOf = (c: Pick<LeadCase, 'houseRules'>): HouseRules => c.houseRules ?? DEFAULT_HOUSE_RULES;

/** A customer saying the job is hard to explain in writing. */
export const RE_STRUGGLING =
  /\b(?:hard|difficult|tricky) to (?:explain|describe|put into words)\b|\b(?:not sure|don['’]?t know|no idea) how to (?:explain|describe|put it)\b|\bcan(?:['’]?t|not) (?:really |quite )?(?:explain|describe) (?:it|this|properly|what)\b|\beasier to (?:explain|talk it through) (?:on|over) the phone\b/i;

/**
 * Whether the chat cannot get what the price needs (ruling 289), so a call is worth offering unprompted:
 * the customer says the job is hard to explain, or the job is still unnamed after we asked what it is
 * and asked for a video (ruling 273). Never once a photo or video is in. A customer who asks is rung
 * regardless; the number of jobs, the likely size and the question budget are no longer reasons.
 */
export function callEarned(c: Pick<LeadCase, 'brief' | 'thread'>): boolean {
  if (c.thread.some((m) => m.media.length > 0)) return false;
  if (c.thread.some((m) => m.from === 'customer' && RE_STRUGGLING.test(m.text))) return true;
  return !c.brief.fields.job_type && photoAskSpent(c.thread);
}

/**
 * Whether the house rules want the call before photos on this case: when the chat cannot scope the job
 * (`callEarned`, ruling 289) under the default rule, any described job when every new job is offered
 * one, never when it is offered only on request.
 */
export function callWantedFirst(c: Pick<LeadCase, 'brief' | 'houseRules' | 'thread'>): boolean {
  const policy = rulesOf(c).callOffer;
  return policy === 'every_new_job' ? !!c.brief.fields.job_type : policy === 'selective' && callEarned(c);
}

/**
 * Call first (rulings 258, 266): the job is on the brief and the desk has already answered once, so
 * the customer has said what they want and this is not the first reply. The scoping state only, for
 * a customer the call may be offered to.
 */
export function callDue(c: LeadCase): boolean {
  return (
    !!c.callFirst &&
    c.workingHours &&
    callWantedFirst(c) &&
    c.state === 'chat_scoping' &&
    !c.callOffered &&
    !c.prefersText &&
    !c.spokeToPerson &&
    (!!c.brief.fields.job_type || callEarned(c)) &&
    weHaveReplied(c)
  );
}

/** A customer saying they cannot send a photo or video, asked or not: "I can't really get a photo right now". */
const RE_MEDIA_DECLINED =
  /\b(?:can['’]?t|cannot|can not|won['’]?t|unable to|not able to|don['’]?t have)\b[^.?!\n]{0,30}\b(?:photos?|pictures?|pics?|images?|videos?|snaps?)\b|\bno (?:photos?|pictures?|pics?|videos?|camera)\b/i;

/**
 * The photo ask is due (rulings 3, 265, 270): the job is described and we have replied once, no photo
 * or video was asked for (by us or by Ben), sent, or said by the customer to be out of reach (they
 * hesitate or say no, and Ben does not insist: ruling 265; golden 01's "no photo" branch), and no call
 * is still to come first (several jobs wait for the call to be offered and turned down or left).
 */
export function photoDue(c: LeadCase): boolean {
  return (
    c.state === 'chat_scoping' &&
    !c.workElsewhere &&
    !!c.brief.fields.job_type &&
    weHaveReplied(c) &&
    !c.thread.some((m) => m.media.length > 0) &&
    !c.thread.some((m) => m.from === 'customer' && RE_MEDIA_DECLINED.test(m.text)) &&
    mediaAsksIn(c.thread) === 0 &&
    (!callWantedFirst(c) ||
      !c.callFirst ||
      c.callOffered ||
      c.prefersText ||
      c.spokeToPerson ||
      !c.workingHours)
  );
}

async function callStillToCome(ctx: LeadToolContext): Promise<boolean> {
  const c = ctx.leadCase;
  if (!c.callFirst || c.state !== 'chat_scoping' || !callWantedFirst(c)) return false;
  if (c.callOffered || c.prefersText || c.spokeToPerson || !c.workingHours) return false;
  return (await ladderLevel(ctx, 'offer_call')) !== 'never';
}

/** What a tool tells the agent when the address is outside the service area (Q6a). */
const outOfAreaNote = (line: string | undefined) =>
  line
    ? `This address is outside the area we cover. Reply with this line as written: "${line}" No call offer, no promise to check or come back, no quote, no question about the job.`
    : 'This address is outside our service area. Tell the customer honestly that we cannot take the job and no quote will be issued.';

function isOutOfAreaReply(text: string, line: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized === line) return true;
  if (!normalized.endsWith(` ${line}`)) return false;
  const prefix = normalized.slice(0, -line.length).trim();
  return /^(?:Thanks|Thank you)(?: for (?:the details|the information|letting us know))?[.!]$/i.test(prefix);
}

export function reconcileOutOfAreaReply(ctx: LeadToolContext) {
  for (let i = ctx.effects.length - 1; i >= 0; i--)
    if (ctx.effects[i]!.kind === 'offer_call') ctx.effects.splice(i, 1);
  const reply = ctx.state.reply;
  if (!reply) return;
  const line = ctx.state.outOfAreaLine;
  const invitesCall = sentencesOf(reply.text).some((sentence) => isCallInvitation(sentence));
  if (!ctx.leadCase.window.open) {
    if (reply.template !== null) return;
    ctx.state.reply = null;
  } else if (line && !isOutOfAreaReply(reply.text, line)) ctx.state.reply = { text: line, template: null };
  else if (invitesCall) ctx.state.reply = null;
  for (let i = ctx.effects.length - 1; i >= 0; i--) {
    if (ctx.effects[i]!.kind !== 'reply') continue;
    if (ctx.state.reply) ctx.effects[i] = { kind: 'reply', ...ctx.state.reply };
    else ctx.effects.splice(i, 1);
  }
}

/** The emojis a reply may carry (ruling 264): a wave, a smile or a laugh, one at most. */
export const ALLOWED_EMOJIS = ['👋', '🙂', '😂'] as const;

/** The fewest letters or digits a bubble carries: "Hi" goes, "x" or "?" never reaches the customer. */
export const MIN_BUBBLE_LETTERS = 2;

const bubblesOf = (text: string) => text.split(/\n\s*\n+/).map((bubble) => bubble.trim());

/** Whether a bubble says something: enough letters or digits, or one allowed emoji on its own. */
export function hasWords(bubble: string): boolean {
  if ((ALLOWED_EMOJIS as readonly string[]).includes(bubble.trim().replace('\uFE0F', ''))) return true;
  return (bubble.match(/[\p{L}\p{N}]/gu) ?? []).length >= MIN_BUBBLE_LETTERS;
}
const RE_EMOJI = /\p{Extended_Pictographic}(?:\uFE0F)?/gu;

/**
 * Words standing in for a message, not a message: a staged "placeholder" bubble once reached a
 * customer (the sweep's s011), as could an unfilled token or a bracketed gap.
 */
const RE_PLACEHOLDER =
  /\bplaceholder\b|\bTODO\b|\bTBC\b|\blorem ipsum\b|\[(?:\.\.\.|…|insert\b[^\]]*|[A-Z][A-Z_ ]{2,})\]|\{\{?[a-z_]+\}?\}|<(?:insert|your|name|date)\b[^>]*>/i;

/** What is wrong with a reply's emojis, or null. */
export function emojiProblem(
  text: string,
  serious: boolean,
  style: HouseRules['emoji'] = 'friendly',
): string | null {
  const found = text.match(RE_EMOJI) ?? [];
  if (!found.length) return null;
  if (style === 'none') return 'no emoji: the business has set its house rules to use none';
  if (serious) return 'no emoji in a serious message (a complaint, an emergency, a stop, a hand-over to Ben)';
  const other = found.find(
    (emoji) => !(ALLOWED_EMOJIS as readonly string[]).includes(emoji.replace('\uFE0F', '')),
  );
  if (other) return `"${other}" is not one of ours: only ${ALLOWED_EMOJIS.join(' ')}, where it fits`;
  if (found.length > 1) return 'one emoji at most in a reply';
  return null;
}

const RE_FIRST_PERSON_SINGULAR =
  /(?<![\p{L}'’])(?:I(?:['’](?:m|ll|ve|d))?|[Mm]e|[Mm]y|[Mm]yself)(?![\p{L}'’])/u;

/** The first "I", "me" or "my" in a reply, links aside, or null: the desk speaks as "we" (ruling 269). */
export function firstPersonSingular(text: string): string | null {
  return RE_FIRST_PERSON_SINGULAR.exec(text.replace(/\bhttps?:\/\/\S+/gi, ' '))?.[0] ?? null;
}

/** "The handyman" for whoever does the work: the desk says "we" (ruling 269). */
export const RE_THE_HANDYMAN = /\b(?:the|your|our) handyman\b/i;

/** Whether the case has a postcode for the quote: the brief's field, the service address's, or the job's location. */
export function briefHasPostcode(leadCase: Pick<LeadCase, 'brief' | 'location'>): boolean {
  const field = leadCase.brief.fields.postcode?.value;
  if (typeof field === 'string' && RE_BRIEF_POSTCODE.test(field.trim())) return true;
  if (leadCase.location && RE_BRIEF_POSTCODE.test(leadCase.location.trim())) return true;
  const address = leadCase.brief.notes?.service_address?.value;
  if (typeof address !== 'string') return false;
  try {
    const postcode = (JSON.parse(address) as { postcode?: unknown }).postcode;
    return typeof postcode === 'string' && RE_BRIEF_POSTCODE.test(postcode.trim());
  } catch {
    return false;
  }
}

export function scopingQuestionsIn(text: string): string[] {
  return jobDetailAsks(text);
}

/** A name asked without a postcode beside it: no question about the job, and the question budget does not count it. */
const nameOnlyAsk = (q: string): boolean => asksForName(q) && !/\bpost\s?code\b/i.test(q);

/** The say-back lines `draftLandlordChange` writes (@handy-os/orchestration): a confirmation of their own record, never a question about a job. */
const RE_LANDLORD_ASK =
  /^Shall we (?:(?:book|move) the visit |add ".*" to the next visit |note for .* where to find |add this to the list for |file the .* running out on )/i;

/**
 * The questions that count as asked about the job: the budget, the questions waiting on the customer
 * and the one after the postcode. A photo or video request worded as a question is none of them: it is
 * never insisted on and never holds up the quote (ruling 282), and has its own limit (`mediaAsksIn`).
 */
export function jobDetailAsks(text: string): string[] {
  // A name asked on its own is no question about the job: it is asked only once scoping needs
  // nothing more (below), and the quote never waits for it.
  // "Shall we update your quote?" is the desk's confirmation, never a question about the job: it does
  // not count against any budget (the captain, HAO-846; Niro's was refused with all 5 spent).
  return questionParts(text).filter(
    (q) =>
      !isCallInvitation(q) &&
      !RE_MEDIA_ASK.test(q) &&
      !nameOnlyAsk(q) &&
      !RE_REQUOTE_ASK.test(q) &&
      !RE_LANDLORD_ASK.test(q),
  );
}

type QuestionsCase = Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'> &
  Partial<Pick<LeadCase, 'location' | 'benMarkedScoped' | 'state'>>;

export function questionRequiredForReady(c: QuestionsCase, q: OpenQuestion): boolean {
  if (/\bpost\s?code\b/i.test(q.text)) return !briefHasPostcode({ ...c, location: c.location ?? null });
  const job = c.brief.fields.job_type?.value;
  return (!job || job === NOT_KNOWN) && /\b(?:what.*(?:job|work)|job type)\b/i.test(q.text);
}

/** The questions the agent asked that still wait on the customer (`questions.ts`). */
export function unansweredQuestions(leadCase: QuestionsCase): OpenQuestion[] {
  return openQuestionsOf(
    leadCase,
    (q) => !jobDetailAsks(q).length,
    !!questionAfterPostcode(leadCase)?.answered,
    (q) => questionRequiredForReady(leadCase, q),
    mediaAnsweredAt(leadCase.thread),
  ).filter((q) => !nameOnlyLeft(leadCase, q));
}

/**
 * The postcode-and-name question once the postcode is in: the name is optional, so a reply with the
 * postcode and no name answers it and never holds the quote (HAO-651; ruling 282's way with photos).
 */
const nameOnlyLeft = (c: QuestionsCase, q: OpenQuestion): boolean =>
  asksForName(q.text) && briefHasPostcode({ ...c, location: c.location ?? null });

/**
 * Questions to settle from the reply or let go as not known (`letGoQuestionsOf`): reminded ones,
 * every one with a later reply once the question after the postcode has its answer (ruling 268), and
 * every one asked before the photo or video ask they answered with one.
 */
export function letGoQuestions(leadCase: QuestionsCase): OpenQuestion[] {
  return letGoQuestionsOf(
    leadCase,
    (q) => !jobDetailAsks(q).length,
    !!questionAfterPostcode(leadCase)?.answered,
    (q) => questionRequiredForReady(leadCase, q),
    mediaAnsweredAt(leadCase.thread),
  ).filter((q) => !nameOnlyLeft(leadCase, q));
}

/** A reply that only asks what we meant by our question. */
const RE_ASKS_WHAT_WE_MEANT =
  /^\W*(?:sorry\W*)?(?:what do you mean|what does that mean|(?:i'?m )?not sure what you mean|pardon|come again|what\??|eh\??|meaning)\W*$/i;

/**
 * The one question after the postcode (ruling 268, the captain, 25 Oct 2026: "One extra question
 * after the postcode is fine"): the first of the agent's messages to ask the customer something once
 * the postcode and every detail the gate needs were on the thread, and whether the customer has
 * replied since. Null while scoping still needs something, and until it is asked. Once it has a
 * reply nothing more is asked: what is still open is let go for the handyman to confirm on arrival,
 * and the case moves to ready.
 */
export function questionAfterPostcode(
  leadCase: QuestionsCase,
): { message: number; answered: boolean } | null {
  const c = leadCase;
  const doneAt = scopingDoneAt(c);
  if (doneAt === undefined) return null;
  const question = c.thread.find(
    (m) => m.from === 'agent' && m.n > doneAt && jobDetailAsks(m.text).length > 0,
  );
  if (!question) return null;
  // A reply that only asks what we meant ("What do you mean?") has not answered it.
  return {
    message: question.n,
    answered: c.thread.some(
      (m) =>
        m.from === 'customer' &&
        m.n > question.n &&
        (m.media.length > 0 || !RE_ASKS_WHAT_WE_MEANT.test(m.text)),
    ),
  };
}

/**
 * The message by which the postcode and every detail the gate needs were on the thread, kept on the
 * brief once known, or undefined while scoping still needs something.
 */
export function scopingDoneAt(c: QuestionsCase): number | undefined {
  if (c.state && c.state !== 'chat_scoping') return undefined;
  if (!c.brief.category || c.benMarkedScoped || !briefHasPostcode(c)) return undefined;
  // A detail let go as not known came after the questions that left it unsaid; it does not move the gate's moment.
  const at = (f: BriefField | undefined) => (f && f.value !== NOT_KNOWN ? (f.evidence ?? 0) : 0);
  const postcodeAt = c.brief.fields.postcode
    ? at(c.brief.fields.postcode)
    : at(c.brief.notes?.service_address);
  // The postcode given in answer to our own ask for it: we judged scoping done, so it is the moment.
  const asked = c.thread.findLast((m) => m.from === 'agent' && m.n < postcodeAt);
  const answeredOurAsk = !!asked && jobDetailAsks(asked.text).some((q) => RE_POSTCODE_ASK.test(q));
  if (c.brief.completedAt === undefined && !answeredOurAsk && scopingStillNeeded(c).length) return undefined;
  const doneAt =
    c.brief.completedAt ??
    (answeredOurAsk
      ? postcodeAt
      : Math.max(
          postcodeAt,
          ...requiredFields(GATE_TAXONOMY, scopingBriefOf(c)).map((rule) => at(c.brief.fields[rule.key])),
        ));
  c.brief.completedAt ??= doneAt;
  return doneAt;
}

/** A detail the customer did not give after one reminder: the gate takes it, the handyman confirms on arrival. */
export const NOT_KNOWN = 'not known';

const listed = (open: OpenQuestion[]) => open.map((q) => `${q.id} "${q.text}"`).join('; ');

/**
 * The questions this case may ask: the state's budget, and one more for each job on a list scoped
 * against its own kind of work (`questionBudgetOf` in @handy-os/domain).
 */
export function caseQuestionBudget(
  leadCase: Pick<LeadCase, 'brief' | 'addedWork'>,
  config: Pick<LeadToolContext['config'], 'questionBudget'>,
): number {
  // The 5 belong to scoping the job before its quote; work added after it gets 2 per added job (HAO-846).
  if (leadCase.addedWork && config.questionBudget > 0)
    return ADDED_JOB_QUESTIONS * Math.max(1, leadCase.addedWork.jobs);
  return questionBudgetOf(GATE_TAXONOMY, leadCase.brief, config.questionBudget);
}

/**
 * Whether the case may ask the customer nothing more: its question budget is spent, or the one
 * question after the postcode has its reply (ruling 268). A field the quoter's questions put back is
 * then let go as not known for the handyman to check on arrival, never asked.
 */
export function reopenUnaskable(ctx: Pick<LeadToolContext, 'leadCase' | 'config'>): boolean {
  return (
    ctx.leadCase.questionsAsked >= caseQuestionBudget(ctx.leadCase, ctx.config) ||
    !!questionAfterPostcode(ctx.leadCase)?.answered ||
    mediaAnswersReopen(ctx.leadCase)
  );
}

/**
 * The reopened gate's answer is the photo or video we asked for in place of the quoter's question
 * (`desk-turn.ts`): our last message asked for one and their latest messages carry it. What it does
 * not show is let go as not known for the handyman to check, never asked after it (the live goldens
 * 219 to 221 of 26 Nov 2026 asked whether the valves work once the photo came, and the quote went a turn late).
 */
export function mediaAnswersReopen(c: Pick<LeadCase, 'thread' | 'brief'>): boolean {
  if (!c.brief.reopened?.fields.length) return false;
  const ours = c.thread.findLastIndex((m) => m.from !== 'customer');
  return (
    ours >= 0 &&
    RE_MEDIA_ASK.test(c.thread[ours]!.text) &&
    c.thread.slice(ours + 1).some((m) => m.media.length > 0)
  );
}

/** The latest message the customer, a call or a person put on the thread. */
function latestFromThem(c: Pick<LeadCase, 'thread'>): LeadCase['thread'][number] | undefined {
  return c.thread.findLast((m) => m.from === 'customer' || m.from === 'call' || m.from === 'ben');
}

/**
 * Whether a field was the customer's answer, in words, to a question of ours: its evidence is a
 * message of theirs with no photo or video, the message of ours before it asked about the job (a
 * photo ask or a call invitation is no question) and that question is no longer open (settled, or let
 * go after its reminder), and the one photo or video ask is no longer open either (they sent one,
 * said they cannot, or replied to the ask). The gate then takes a photo field from that answer,
 * hedged or not ("think its chipboard"), and it is never asked again. A reply that left our question
 * open is still an inference, and before the photo ask has had its turn the field waits for it (the
 * local messaging bench, 23 Oct 2026: "yes just one door please", then "Its just a normal door").
 */
export function answeredInWords(
  leadCase: Pick<LeadCase, 'thread' | 'brief'> & Partial<Pick<LeadCase, 'settledQuestions'>>,
  evidence: number | null | undefined,
): boolean {
  if (evidence === null || evidence === undefined) return false;
  const { thread } = leadCase;
  const answer = thread.find((m) => m.n === evidence);
  if (!answer || answer.from !== 'customer' || answer.media.length > 0) return false;
  const ours = thread.findLast((m) => m.n < answer.n && m.from !== 'customer');
  if (!ours || ours.from !== 'agent' || !jobDetailAsks(ours.text).length) return false;
  const open = openQuestionsOf(
    { thread, brief: leadCase.brief, settledQuestions: leadCase.settledQuestions ?? [] },
    (q) => !jobDetailAsks(q).length,
    false,
    (q) => questionRequiredForReady({ ...leadCase, settledQuestions: leadCase.settledQuestions ?? [] }, q),
  );
  if (open.some((q) => q.message === ours.n || q.lastAsked === ours.n)) return false;
  const theirs = thread.filter((m) => m.from === 'customer');
  if (theirs.some((m) => m.media.length > 0 || RE_MEDIA_DECLINED.test(m.text))) return true;
  const ask = thread.findIndex(isMediaAsk);
  return ask >= 0 && thread.slice(ask + 1).some((m) => m.from === 'customer');
}

export function wordsOnlyOf(
  thread: readonly Pick<LeadCase['thread'][number], 'n' | 'from' | 'media'>[],
  evidence: number | null | undefined,
): boolean | undefined {
  if (evidence === null || evidence === undefined) return undefined;
  return !thread.some((m) => m.n === evidence && m.media.length > 0);
}

/**
 * What the gate still needs about the job itself, the postcode aside: every field the category
 * requires and, on a list, each listed job's own (`requiredFields` in @handy-os/domain). Empty with
 * no category yet, once Ben has marked the case scoped, and while the quoter's questions hold it.
 */
export function scopingStillNeeded(
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> &
    Partial<Pick<LeadCase, 'thread' | 'settledQuestions'>>,
): GateMissingField[] {
  const verdict = scopingVerdict(leadCase);
  return verdict?.reason === 'fields_missing' ? verdict.missing : [];
}

/**
 * The photo fields the gate takes from the customer's description, because no photo came after
 * the one ask: the quote states each as an assumption. Empty while scoping has no category.
 */
export function scopedFromDescription(
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> &
    Partial<Pick<LeadCase, 'thread' | 'settledQuestions'>>,
): GateMissingField[] {
  return scopingVerdict(leadCase)?.fromDescription ?? [];
}

function scopingVerdict(
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> &
    Partial<Pick<LeadCase, 'thread' | 'settledQuestions'>>,
): GateResult | null {
  const { brief, thread } = leadCase;
  if (!brief.category || brief.reopened?.fields.length || leadCase.benMarkedScoped) return null;
  const fields = Object.fromEntries(
    Object.entries(brief.fields).map(([key, f]) => {
      const wordsOnly = thread ? wordsOnlyOf(thread, f.evidence) : undefined;
      const answered = !!thread && answeredInWords({ ...leadCase, thread }, f.evidence);
      return [key, wordsOnly === undefined ? f : { ...f, wordsOnly, ...(answered ? { answered } : {}) }];
    }),
  );
  return gate(GATE_TAXONOMY, {
    category: brief.category,
    fields,
    questionsAsked: 0,
    photoAskSpent: thread ? evidenceAskSpent({ brief, thread }) : false,
    newBuild: newBuildOf(leadCase),
  });
}

const RE_POSTCODE_ASK = /\bpost\s?code\b/i;

/** A postcode ask with nothing about whose place it is. */
export const POSTCODE_ASK = "What's the postcode for the job?";
/**
 * The one invitation an ask carries (the captain, 5 Nov 2026: anything more is "too aggressive to get
 * the context signals out of them"): the postcode ask says whose place it may be, and only while
 * nothing on the case says it already (`LeadCase.whosePlaceSaid`).
 */
export const POSTCODE_ASK_INVITING =
  "What's the postcode for the job, whether that's your own home or one you rent out or manage?";
/** A postcode ask that also asks whose place it is. */
const RE_WHOSE_PLACE =
  /\bown (?:home|house|place|property)\b|\brent(?:ed|ing)? out\b|\byou (?:rent|let|manage)\b/i;

/**
 * The postcode ask may still invite whose place it is: nothing on the case says it (the one rule,
 * `whosePlaceSaid` in @handy-os/desk, over what the extraction pass read this turn), and no earlier
 * reply of ours invited it (once in a conversation, never chased).
 */
export const postcodeInviteDue = (c: Pick<LeadCase, 'whosePlaceSaid' | 'thread'>): boolean =>
  !c.whosePlaceSaid && !c.thread.some((m) => m.from === 'agent' && RE_WHOSE_PLACE.test(m.text));

/**
 * We have replied on this case: the lead's own reply, or the after-call follow-up that greeted a
 * caller (HAO-651: the desk read it as Ben's, so its first reply greeted and summed the job up a
 * second time). Every first-reply rule asks here.
 */
export const weHaveReplied = (c: Pick<LeadCase, 'thread' | 'followedUp'>): boolean =>
  !!c.followedUp || c.thread.some((m) => m.from === 'agent');

/**
 * The name ask is due (HAO-651): nobody has given a name (`customerName` null; absent means the host
 * read none, so none is asked) and no reply of ours asked for one. It is asked once, beside the
 * postcode in one question, and the quote never waits for the answer.
 */
export const nameAskDue = (c: Pick<LeadCase, 'customerName' | 'thread'>): boolean =>
  c.customerName === null &&
  !c.thread.some((m) => (m.from === 'agent' || m.from === 'ben') && asksForName(m.text));

/**
 * The gate's missing fields with what the brief already holds for each: a field recorded too unsure
 * to price on is named with its value and confidence, and what to do when the customer can say no
 * more. Without it the agent read "missing wall_type", recorded the same guess again and looped
 * (the sweep rerun, 26 Oct 2026: "plasterboard I reckon" at 0.75, twelve turns, no quote).
 */
function missingWhy(c: LeadCase, missing: readonly string[]): string {
  return missing
    .map((key) => {
      const held = c.brief.fields[key];
      return held
        ? `${key} (recorded "${String(held.value)}" at ${held.confidence}, too unsure to price on: ask about it once if you have not; once they have answered, however unsure, never ask again and record not_known for the handyman to check on arrival)`
        : key;
    })
    .join(', ');
}

/**
 * The sentence that says until when a quote's price is held, in London time: the desk said "take your
 * time" and "have a think" with no date while the price held for days, not weeks (HAO-681).
 */
export function heldUntilSentence(heldUntil: string): string {
  const at = new Date(heldUntil);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', ...options }).format(at);
  const time = part({ hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, '').toUpperCase();
  return `Your price is held until ${part({ weekday: 'long' })} ${part({ day: 'numeric', month: 'long' })} at ${time}.`;
}

/** The weekday a diary date falls on, in words. */
function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}

/** What a reply says about dates and times that the diary did not give this turn, or null. */
export function undiariedDate(text: string, ctx: LeadToolContext): string | null {
  const offer = ctx.effects.find((e) => e.kind === 'offer_call');
  const words = [
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
  ];
  const repairs = ctx.leadCase.landlordRepairs ?? [];
  // A landlord is asked which home and told the days its tenant gave: a house number is no time, and
  // those days are not ones we are offering.
  const homeNames = [
    ...repairs.map((repair) => repair.home),
    ...(ctx.leadCase.landlord?.homes.map((home) => home.address) ?? []),
  ];
  const unaddressed = homeNames
    .flatMap((home) => home.split(','))
    .map((part) => part.trim())
    .filter((part) => /\d/.test(part) && /\p{L}/u.test(part))
    .reduce(
      (rest, part) =>
        rest.replace(
          new RegExp(
            `(?<![\\p{L}\\d])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\d])`,
            'giu',
          ),
          'there',
        ),
      text,
    );
  const normalized = unaddressed
    .replace(/^\s*(?:[Gg]ood\s+)?(?:[Mm]orning|[Aa]fternoon|[Ee]vening)(?=\s+\p{Lu}[\p{L}’'-]*\s*[,!.])/u, '')
    .toLowerCase()
    // An opening salutation is not a visit time (bench 714). Remove only the greeting:
    // "Morning works for us" and any scheduling claim after "Morning!" still face the guard.
    .replace(/^\s*(?:good\s+)?(?:morning|afternoon|evening)(?=\s*(?:[!,.]|\p{Extended_Pictographic}|$))/u, '')
    .replace(/\b([ap])\.\s*m\./g, '$1m')
    .replace(/[\p{Dash_Punctuation}\u2212]/gu, '-')
    .replace(new RegExp(`\\b(?:${words.join('|')})\\b`, 'g'), (word) => String(words.indexOf(word) + 1))
    .replace(
      /\b(\d{1,2})\s+(fifteen|thirty|forty[ -]five)\b/g,
      (_match, hour: string, minutes: string) =>
        `${hour}:${minutes === 'fifteen' ? '15' : minutes === 'thirty' ? '30' : '45'}`,
    )
    .replace(
      /\b(quarter|half)\s+(past|to)\s+(\d{1,2})\b/g,
      (_match, part: string, direction: string, hour: string) =>
        `${direction === 'to' ? (Number(hour) + 11) % 12 || 12 : hour}:${direction === 'to' ? (part === 'quarter' ? '45' : '30') : part === 'quarter' ? '15' : '30'}`,
    )
    .replace(/(?<=\d)\s*(?:to|till|until)\s*(?=\d)/g, '-');
  let remaining = sentencesOf(normalized.replace(new RegExp(RE_FIGURE.source, 'gi'), ''))
    .filter((sentence) => !(offer?.kind === 'offer_call' && isCallInvitation(sentence, offer.when)))
    .join(' ')
    // Policy notice periods are durations, not offered diary dates or visit lengths.
    .replace(/\b(?:\d+\s+hours?\s+before|inside\s+\d+\s+hours?)\b/g, '')
    // How long the customer has to decide is no day offered: "take a couple of days", "a couple of days to think".
    .replace(
      /\b(?:(?:take|have|take up to|got|give (?:it|yourself|them))\s+(?:a\s+)?couple of days|(?:a\s+)?couple of days\s+(?:or so\s+)?to\s+(?:think|decide|mull|consider|look|have a (?:think|look)|sleep on))\b/g,
      '',
    )
    // A percentage is no time: the signed price-rise entry's "reissued at 5% above" (golden 145).
    .replace(/\b\d+(?:\.\d+)?\s*(?:%|per\s*cent\b|percent\b)/g, '');
  const numeric =
    /(?<![a-z0-9])\d+|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|noon|midnight|half|quarter|o['’]?clock|am|pm)\b/i;
  const repeated =
    /\b(?:every|each|all|throughout)\s+(?:(?:this|next)\s+week|(?:sun|mon|tues?|wednes|thurs?|fri|satur)day)\b|\b(?:sun|mon|tues|wednes|thurs|fri|satur)days\b/i.exec(
      remaining,
    );
  if (repeated) return repeated[0];
  const tenantDays = repairs.flatMap((repair) => repair.days);
  const dates = [
    ...ctx.state.slots.map((s) => s.date),
    ...tenantDays.map((d) => d.day),
    ...landlordDays(ctx.leadCase.landlord),
  ];
  const allowed = new Set(dates);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ctx.now);
  const start = new Date(`${today}T12:00:00Z`);
  remaining = remaining.replace(
    /\b(?:day after tomorrow|today|tomorrow|this week|next week)\b/gi,
    (expression) => {
      const value = expression.toLowerCase();
      const day = new Date(start);
      if (value === 'this week' || value === 'next week') {
        day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7) + (value === 'next week' ? 7 : 0));
        const end = new Date(day);
        end.setUTCDate(end.getUTCDate() + 7);
        return dates.some(
          (date) => date >= day.toISOString().slice(0, 10) && date < end.toISOString().slice(0, 10),
        )
          ? ''
          : expression;
      }
      day.setUTCDate(day.getUTCDate() + (value === 'tomorrow' ? 1 : value === 'day after tomorrow' ? 2 : 0));
      return allowed.has(day.toISOString().slice(0, 10)) ? '' : expression;
    },
  );
  const qualified = /\b(?:next|this|following|last)\s+(?:sun|mon|tues?|wednes|thurs?|fri|satur)day\b/i.exec(
    remaining,
  );
  if (qualified) return qualified[0];
  for (const date of dates) {
    const day = new Date(`${date}T12:00:00Z`);
    const number = day.getUTCDate();
    const year = day.getUTCFullYear();
    const monthNumber = day.getUTCMonth() + 1;
    for (const month of [
      day.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' }),
      day.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }),
    ]) {
      remaining = remaining.replace(
        new RegExp(
          `\\b(?:${number}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}|${month}\\s+${number}(?:st|nd|rd|th)?)(?:,?\\s+${year})?\\b(?!,?\\s+\\d{4}\\b)`,
          'gi',
        ),
        '',
      );
    }
    remaining = remaining.replace(
      new RegExp(
        `\\b(?:${date}|0?${number}[/.]0?${monthNumber}(?:[/.](?:${year}|${String(year).slice(-2)}))?)\\b(?![/.]\\d)`,
        'g',
      ),
      '',
    );
  }
  for (const [half, word] of [
    ['am', 'mornings?'],
    ['pm', 'afternoons?'],
  ] as const)
    if (
      [...tenantDays, ...landlordHalves(ctx.leadCase.landlord)].some(
        (d) => d.slot === null || d.slot === half,
      )
    )
      remaining = remaining.replace(new RegExp(`\\b${word}\\b`, 'g'), '');
  const weekdays = new Set(dates.map(weekdayOf));
  remaining = remaining.replace(
    /\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi,
    (day) => (weekdays.has(day.toLowerCase()) ? '' : day),
  );
  const unsupportedTime = new RegExp(
    `(?:${numeric.source})\\s*(?:[-.:]|\\b(?:to|till|until)\\b)\\s*(?:${numeric.source})|\\b\\d+(?:[.:]\\d+)?\\s*(?:am|pm|o['’]?clock|h)\\b|\\b(?:at|after|before|by|from|until|between)\\s+(?:${numeric.source})`,
    'i',
  ).exec(remaining);
  if (unsupportedTime) return unsupportedTime[0];
  const ordinal =
    '(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty|thirtieth|thirty)';
  const writtenMay = new RegExp(`\\b(?:may\\s+${ordinal}|${ordinal}\\s+(?:of\\s+)?may)\\b`, 'i').exec(
    remaining,
  );
  if (writtenMay) return writtenMay[0];
  const unsupportedMay = /\b(?:in|during|this|next|last|before|after|by|until|early|late|mid)\s+may\b/i.exec(
    remaining,
  );
  if (unsupportedMay) return unsupportedMay[0];
  return (
    RE_DATE_TIME_DURATION.exec(remaining)?.[0] ??
    /\b(?:(?<!for )(?<!just )now|today|tomorrow|yesterday|tonight|mornings?|afternoons?|evenings?|noon|midnight|midday|lunchtime|weekends?|fortnight|january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|mon|tues?|wed|thu(?:rs)?|fri|sat|sun|\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2}|\d{1,2}:\d{2}|\d{1,2}(?:st|nd|rd|th))\b|\bo'?clock\b|\bhalf an hour\b/i.exec(
      remaining,
    )?.[0] ??
    null
  );
}

/** A brief value as the customer would mean it: yes and no are flags, the rest is words. */
function briefValue(value: BriefValue): BriefValue {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  if (/^(?:true|yes)$/i.test(v)) return true;
  if (/^(?:false|no)$/i.test(v)) return false;
  return v;
}

// ---------------------------------------------------------------- the tools

const updateBrief: LeadToolDef<{
  category: string | null;
  fields: {
    key: string;
    job?: number | null;
    value: BriefValue;
    confidence: number;
    evidence_message: number;
  }[];
  notes?:
    { key: string; value: string | number | boolean; confidence: number; evidence_message: number }[] | null;
  typed_notes?:
    { fact: string; value: string | number | boolean; confidence: number; evidence_message: number }[] | null;
  service_address?: { value: string; confidence: number; evidence_message: number } | null;
  customer_timeframe?: { value: string; confidence: number; evidence_message: number } | null;
  customer_name?: { value: string; confidence: number; evidence_message: number } | null;
  offer_mention?: { evidence_message: number } | null;
  settled_questions?: string[] | null;
}> = {
  name: 'update_brief',
  description:
    'Record only supported taxonomy fields and postcode, citing confidence and message number. Record every explicitly stated scoping fact, including hinge condition, urgency and room. Record extra supported facts in typed_notes with fact, typed value, confidence and source message. Free-form detail goes in notes, empty when there is none. Use service_address and customer_timeframe separately for structured address and timing contracts. Select a category and record its fields. For each listed job record its own facts by appending __ and its one-based position in job_type to the field key (door_type__2); shared fields have no suffix. Use confidence at or above 0.9 for facts the customer stated outright. Never copy price talk, amounts or the customer’s price question into fields or notes; it belongs only in the reply and any escalation. Never a guess. When the latest customer message explicitly says they cannot answer and an earlier question was asked, record the missing field as "not known", citing that latest customer message; use your reading of their answer, without matching field names to question words. settled_questions: the ids (such as q2.1) of open questions the recorded customer, call or Ben messages have answered or made moot, empty when none. Recording facts does not settle questions; mark their ids explicitly. customer_name and customer_name_message: the name the customer gave for themselves, exactly as they typed it, and the number of the message that contains it; leave them empty (an empty string and 0) unless that message gives a new name; never a guess, never a name taken from anyone else (a landlord, a tenant they name).',
  input: z.preprocess(
    (raw) => {
      if (!raw || typeof raw !== 'object') return raw;
      const input = raw as Record<string, unknown>;
      const fields = Array.isArray(input.fields)
        ? input.fields
        : input.fields && typeof input.fields === 'object'
          ? Object.entries(input.fields).flatMap(([key, value]) =>
              value && typeof value === 'object' ? [{ ...value, key }] : [],
            )
          : input.fields;
      const notes =
        typeof input.notes === 'string'
          ? input.notes.trim()
            ? [{ key: 'detail', value: input.notes, confidence: 0, evidence_message: -1 }]
            : []
          : input.notes == null
            ? input.notes
            : 0;
      const scopedFields = Array.isArray(fields)
        ? fields.map((field) => {
            if (!field || typeof field !== 'object' || typeof field.key !== 'string') return field;
            const match = /^(.*)__([1-9][0-9]*|0)$/.exec(field.key);
            return match ? { ...field, key: match[1], job: Number(match[2]) } : field;
          })
        : fields;
      // The provider schema carries the name as two plain values (`briefProviderSchema`).
      const { customer_name_message: nameMessage, offer_mention_message: offerMessage, ...rest } = input;
      const offerMention =
        typeof offerMessage === 'number' && offerMessage > 0 ? { evidence_message: offerMessage } : null;
      const customerName =
        typeof input.customer_name === 'string'
          ? input.customer_name.trim()
            ? {
                value: input.customer_name,
                confidence: 0.9,
                evidence_message: typeof nameMessage === 'number' ? nameMessage : -1,
              }
            : null
          : input.customer_name;
      return {
        ...rest,
        fields: scopedFields,
        notes,
        customer_name: customerName,
        offer_mention: offerMention,
      };
    },
    z.strictObject({
      category: z.string().nullable(),
      fields: z.array(
        z.strictObject({
          key: z.string(),
          job: z.number().int().min(0).nullable().optional(),
          value: z.union([z.string(), z.number(), z.boolean()]),
          confidence: z.number(),
          evidence_message: z.number().int(),
        }),
      ),
      notes: z
        .array(
          z.strictObject({
            key: z.string(),
            value: z.union([z.string(), z.number(), z.boolean()]),
            confidence: z.number(),
            evidence_message: z.number().int(),
          }),
        )
        .nullable()
        .optional(),
      typed_notes: z.array(typedBriefNote).nullable().optional(),
      service_address: z
        .strictObject({
          value: briefPostalAddress.transform(({ line2, ...value }) =>
            JSON.stringify({ ...value, ...(line2 == null ? {} : { line2 }) }),
          ),
          confidence: z.number(),
          evidence_message: z.number().int(),
        })
        .nullable()
        .optional(),
      customer_timeframe: z
        .strictObject({
          value: CustomerTimeframe.transform((value) => JSON.stringify(value)),
          confidence: z.number(),
          evidence_message: z.number().int(),
        })
        .nullable()
        .optional(),
      customer_name: z
        .strictObject({
          value: z.string(),
          confidence: z.number(),
          evidence_message: z.number().int(),
        })
        .nullable()
        .optional(),
      offer_mention: z.strictObject({ evidence_message: z.number().int() }).nullable().optional(),
      settled_questions: z.array(z.string()).nullable().optional(),
    }),
  ),
  async run(args, ctx) {
    // Staff's promise is saved only on the answer the chat's return gives, citing their own message,
    // in every state that mounts this tool: nothing else may write the reserved fact.
    if (
      [...(args.typed_notes ?? []).map((note) => note), ...(args.notes ?? [])].some((note) => {
        const key = 'fact' in note ? note.fact : note.key;
        return (
          key === 'staff_promise' &&
          (!ctx.leadCase.staffReturn ||
            ctx.leadCase.thread.find((m) => m.n === note.evidence_message)?.from !== 'ben')
        );
      })
    )
      return refuse(
        'staff_promise is recorded only when the chat has just come back, citing staff’s message',
      );
    if (
      ctx.leadCase.staffPromiseOnly &&
      (args.fields.length ||
        args.notes?.length ||
        args.service_address ||
        args.customer_timeframe ||
        args.customer_name ||
        args.offer_mention ||
        args.settled_questions?.length ||
        args.category !== null ||
        args.typed_notes?.some(
          (note) =>
            note.fact !== 'staff_promise' ||
            ctx.leadCase.thread.find((m) => m.n === note.evidence_message)?.from !== 'ben',
        ))
    )
      return refuse(
        'on this turn only a promise staff made is recorded: typed_notes fact staff_promise, citing their message',
      );
    let customerName: string | null = null;
    if (args.customer_name) {
      customerName = knownName(args.customer_name.value);
      const source = ctx.leadCase.thread.find((m) => m.n === args.customer_name!.evidence_message);
      if (!customerName || customerName.length > 120 || RE_CONTACT_DETAIL.test(customerName))
        return refuse(
          'customer_name: the name as the customer typed it, never a placeholder, a number or an address',
        );
      if (!source || (source.from !== 'customer' && source.from !== 'call'))
        return refuse('customer_name: cite a message the customer said or a call heard, never one of ours');
      // A name the cited message does not contain was not given there: echoing the name already on the
      // case, or one taken from elsewhere, must never overwrite what the customer typed.
      if (!source.text.toLowerCase().includes(customerName.toLowerCase()))
        return refuse('customer_name: the cited message must contain the name exactly as typed');
    }
    if (args.offer_mention) {
      if (!ctx.leadCase.offer)
        return refuse('offer_mention_message: no offer is on, so there is none to name');
      const source = ctx.leadCase.thread.find((m) => m.n === args.offer_mention!.evidence_message);
      if (!source || (source.from !== 'customer' && source.from !== 'call'))
        return refuse(
          'offer_mention_message: cite a message the customer said or a call heard, never one of ours',
        );
    }
    if (args.category !== null && !RE_KEY.test(args.category))
      return refuse('a category is a lower-case slug such as tap_replacement');
    const category = args.category ?? ctx.leadCase.brief.category;
    const taxonomy = GATE_TAXONOMY.categories.find((c) => c.id === category);
    if (category && !taxonomy) return refuse('choose a category from the supplied taxonomy');
    const jobType =
      args.fields.find((f) => f.key === 'job_type')?.value ?? ctx.leadCase.brief.fields.job_type?.value;
    const rules = categoryFields(category, jobType);
    const jobs = listedJobs(GATE_TAXONOMY, category, jobType);
    if (args.fields.some((f) => f.job != null && f.job !== 0 && !jobs[f.job - 1]))
      return refuse('job must name a position on the current job_type list');
    args.fields = args.fields.map((f) => {
      const job = f.job == null || f.job === 0 ? null : jobs[f.job - 1]!;
      return job ? { ...f, key: jobFieldKey(f.key, job.job, job.occurrence) } : f;
    });
    const asListed = <V>(key: string, value: V) =>
      listedValue(
        rules.find((field) => field.key === key),
        value,
      );
    args.fields = args.fields.map((f) => ({ ...f, value: asListed(f.key, f.value) }));
    // A value outside the ones the taxonomy lists for a field is not that field.
    const unlisted = (key: string, value: BriefValue) =>
      value !== NOT_KNOWN &&
      rules.find((field) => field.key === key)?.values?.includes(String(value)) === false;
    const reopenedKeys = new Set(ctx.leadCase.brief.reopened?.fields.map((f) => f.key));
    if (
      args.fields.some((f) => {
        if (f.value !== NOT_KNOWN || reopenedKeys.has(f.key)) return false;
        const source = ctx.leadCase.thread.find((m) => m.n === f.evidence_message);
        const latest = ctx.leadCase.thread.findLast((m) => m.from === 'customer');
        return !(
          source &&
          source === latest &&
          ctx.leadCase.thread.some(
            (m) =>
              m.from === 'agent' && m.n < source.n && questionsIn(m.text).some((q) => !RE_MEDIA_ASK.test(q)),
          )
        );
      }) &&
      !letGoQuestions(ctx.leadCase).length &&
      !questionAfterPostcode(ctx.leadCase)?.answered &&
      ctx.leadCase.questionsAsked < caseQuestionBudget(ctx.leadCase, ctx.config)
    )
      return refuse(
        `"${NOT_KNOWN}" requires your reading that the latest customer message explicitly cannot answer, citing that message after an earlier question; otherwise ask or remind them once`,
      );
    // The quoter's questions put their fields back on the gate: their answers are fields of the brief.
    const allowed = briefFieldKeys(
      category,
      ctx.leadCase.brief.reopened?.fields.map((f) => f.key),
      jobType,
    );
    // Only an open question is settled; an id that names none is left out, and the result says so.
    const open = [...unansweredQuestions(ctx.leadCase), ...letGoQuestions(ctx.leadCase)];
    const marked = [...new Set(args.settled_questions ?? [])];
    const settled = marked.filter((id) => open.some((q) => q.id === id));
    const unknown = marked.filter((id) => !settled.includes(id));
    const fields: Record<string, BriefField> = {};
    const notes: Record<string, BriefField> = {};
    const dropped: string[] = [];
    // Reopened fields recorded not known from before the reopen, with no question left to ask.
    const unknownsLetGo: string[] = [];
    for (const note of args.typed_notes ?? []) {
      if (['detail', 'service_address', 'customer_timeframe'].includes(note.fact))
        return refuse('reserved note fact');
      (args.notes ??= []).push({
        key: note.fact,
        value: note.value,
        confidence: note.confidence,
        evidence_message: note.evidence_message,
      });
    }
    for (const key of ['service_address', 'customer_timeframe'] as const) {
      const fact = args[key];
      if (fact) (args.notes ??= []).push({ key, ...fact });
    }
    for (const [kind, facts] of [
      ['fields', args.fields],
      ['notes', args.notes ?? []],
    ] as const) {
      for (const f of facts) {
        if (kind === 'fields' && (!allowed.has(f.key) || unlisted(f.key, f.value))) {
          dropped.push(f.key);
          continue;
        }
        if (!RE_KEY.test(f.key.split('__')[0]!))
          return refuse(`${f.key} is not a field name: use a lower-case slug`);
        if (!(f.confidence >= 0 && f.confidence <= 1)) return refuse(`${f.key}: confidence is 0 to 1`);
        if (kind === 'fields' && f.key === 'postcode' && !RE_BRIEF_POSTCODE.test(String(f.value)))
          return refuse('postcode: a full UK postcode is required; record a town or area as a location note');
        if (!String(f.value).trim()) return refuse(`${f.key}: a field needs a value`);
        if (f.key === TENANT_DAYS_NOTE && !parseTenantDaysNote(String(f.value)))
          return refuse(
            `${f.key}: ISO dates separated by semicolons, each with am or pm only where they said it`,
          );
        if (RE_FIGURE.test(String(f.value))) return refuse(`${f.key}: a brief never holds a price`);
        // A run of dates reads as a phone number: the note's own format has been checked.
        if (f.key !== TENANT_DAYS_NOTE && RE_CONTACT_DETAIL.test(String(f.value)))
          return refuse(`${f.key}: a brief never holds a phone number or an email address`);
        const source =
          f.evidence_message === -1 && kind === 'notes' && f.key === 'detail'
            ? ctx.leadCase.thread.findLast(
                (m) => m.from === 'customer' || m.from === 'call' || m.from === 'ben',
              )
            : ctx.leadCase.thread.find((m) => m.n === f.evidence_message);
        if (!source || source.from === 'agent')
          return refuse(
            `${f.key}: message ${f.evidence_message} is not something the customer, a call or a person said on this thread`,
          );
        const reopened = ctx.leadCase.brief.reopened;
        if (
          reopened?.fields.some((field) => field.key === f.key) &&
          !OPEN_FIELD_VALUES.includes(String(f.value)) &&
          (source.n <= reopened.atMessage || !['customer', 'call', 'ben'].includes(source.from))
        ) {
          // With no question left to ask, the quoter's question is let go as not known from the
          // customer's latest message, as the gate's refusal says: evidence after the reopen could
          // never come, and the turn was held with no quote (the batch-4 live re-play, 29 Oct 2026,
          // golden 03 door planing, turn 6: eight refusals at the postcode).
          if (f.value === NOT_KNOWN && reopenUnaskable(ctx) && source === latestFromThem(ctx.leadCase)) {
            unknownsLetGo.push(f.key);
          } else
            return refuse(
              `${f.key}: a reopened field needs evidence after the reopen${
                reopenUnaskable(ctx)
                  ? `; with no question left to ask, record it as "${NOT_KNOWN}" citing the customer's latest message (${latestFromThem(ctx.leadCase)?.n ?? '?'})`
                  : ''
              }`,
            );
        }
        if (kind === 'notes' && allowed.has(f.key)) return refuse(`${f.key} belongs in fields, not notes`);
        const previous = f.key === 'detail' ? ctx.leadCase.brief.notes?.detail?.value : null;
        (kind === 'fields' ? fields : notes)[f.key] = {
          value:
            previous != null && previous !== f.value
              ? `${previous}\n${f.value}`
              : kind === 'notes'
                ? f.value
                : briefValue(f.value),
          confidence: f.confidence,
          evidence: source.n,
        };
      }
    }
    const invalidated = invalidatedJobFields(
      GATE_TAXONOMY,
      {
        category: ctx.leadCase.brief.category,
        fields: { ...ctx.leadCase.brief.notes, ...ctx.leadCase.brief.fields },
      },
      jobType,
    );
    dropped.push(...invalidated);
    if (category !== ctx.leadCase.brief.category) {
      for (const [key, field] of Object.entries(ctx.leadCase.brief.fields))
        if (!invalidated.includes(key) && (!allowed.has(key) || unlisted(key, asListed(key, field.value)))) {
          dropped.push(key);
          if (!fields[key]) notes[key] ??= field;
        }
      for (const [key, note] of Object.entries(ctx.leadCase.brief.notes ?? {}))
        if (!invalidated.includes(key) && allowed.has(key) && !unlisted(key, asListed(key, note.value)))
          fields[key] ??= { ...note, value: asListed(key, note.value) };
    }
    ctx.effects.push({
      kind: 'brief',
      category: args.category,
      fields,
      ...(Object.keys(notes).length ? { notes } : {}),
      ...(settled.length ? { settledQuestions: settled } : {}),
      ...(unknownsLetGo.length ? { unknownsLetGo } : {}),
    });
    if (customerName && customerName !== ctx.leadCase.customerName) {
      ctx.effects.push({ kind: 'customer_name', name: customerName });
      ctx.leadCase.customerName = customerName;
    }
    if (args.offer_mention)
      ctx.effects.push({ kind: 'offer_mention', turnN: args.offer_mention.evidence_message });
    if (settled.length) (ctx.leadCase.settledQuestions ??= []).push(...settled);
    for (const key of invalidated) {
      delete ctx.leadCase.brief.fields[key];
      if (ctx.leadCase.brief.notes) delete ctx.leadCase.brief.notes[key];
    }
    for (const [key, field] of Object.entries(fields)) {
      ctx.leadCase.brief.fields[key] = field;
      if (ctx.leadCase.brief.notes) delete ctx.leadCase.brief.notes[key];
    }
    for (const key of Object.keys(notes)) delete ctx.leadCase.brief.fields[key];
    if (Object.keys(notes).length) Object.assign((ctx.leadCase.brief.notes ??= {}), notes);
    if (args.category) ctx.leadCase.brief.category = args.category;
    const postcode = fields.postcode?.value;
    const outsideArea =
      typeof postcode === 'string' && ctx.ports.serviceArea && !(await ctx.ports.serviceArea(postcode));
    if (outsideArea) {
      await turnAwayOutOfArea(ctx);
      ctx.state.outOfAreaLine = (await ctx.ports.outOfAreaLine?.(postcode)) ?? undefined;
      reconcileOutOfAreaReply(ctx);
    }
    return ok({
      ...(outsideArea ? { proposed: 'not_serviceable', note: outOfAreaNote(ctx.state.outOfAreaLine) } : {}),
      dropped,
      dropped_count: dropped.length,
      recorded: Object.keys(fields),
      notes: Object.keys(notes),
      category: ctx.leadCase.brief.category,
      ...(settled.length ? { settled_questions: settled } : {}),
      ...(unknown.length
        ? { not_open: `${unknown.join(', ')}: not open; the open ones are ${listed(open) || 'none'}` }
        : {}),
    });
  },
};

const offerCall: LeadToolDef<{ when: 'now' }> = {
  name: 'offer_call',
  description:
    'Offer the customer a call only where the case says one is due (the chat cannot get what the price needs: they say the job is hard to explain, or it stays unnamed), never on your first reply, never once a photo or video is in; and whenever they ask for one. Only a call now, inside working hours: no call time is offered or booked. Say the offer in your reply. Never to a customer who asked for text only or who has already spoken to you, and once per conversation unless they ask again.',
  input: z.strictObject({ when: z.literal('now') }),
  async run(args, ctx) {
    const c = ctx.leadCase;
    if (c.prefersText) return refuse('the customer asked for text only: no call is offered');
    if (ctx.state.outOfAreaLine)
      return refuse('the address is outside the area we cover: no call is offered; say the out-of-area line');
    const asked = customerAskedForCall(c);
    if (!asked && rulesOf(c).callOffer === 'on_request')
      return refuse('the business offers a call only when the customer asks for one (its house rules)');
    // Call first (rulings 250, 258, 266): once the job is described, never on the first reply.
    if (!asked && !c.thread.some((m) => m.from !== 'customer'))
      return refuse('not on your first reply: offer the call once they have described the job');
    if (!asked && c.spokeToPerson)
      return refuse('they have already spoken to you, so no call is offered unless they ask (ruling 259)');
    if ((await ladderLevel(ctx, 'offer_call')) === 'never')
      return atNever('offer_call', 'no call is offered by the agent; flag_human if the customer wants one');
    if (ctx.effects.some((e) => e.kind === 'offer_call') || (c.callOffered && !(asked && c.callDeclined)))
      return refuse('a call has already been offered in this conversation: do not offer it again');
    if (!asked && rulesOf(c).callOffer === 'selective' && !callEarned(c))
      return refuse(
        'the chat can still get the price (ruling 289): no call unless they ask or cannot explain the job; ask for the short video if it is still to come, otherwise your next scoping question or the postcode',
      );
    if (!c.workingHours)
      return refuse('outside working hours no call is offered and no time is booked: carry on in the chat');
    if (ctx.state.reply && !sentencesOf(ctx.state.reply.text).some((s) => isCallInvitation(s, args.when)))
      return refuse('the staged reply must contain the authorized call invitation');
    ctx.effects.push({ kind: 'offer_call', when: args.when });
    return ok({
      offered: args.when,
      wording: CALL_NOW_INVITATIONS[0],
      note: 'make the offer in your one reply; use the exact wording when supplied',
    });
  },
};

/**
 * What `business_facts` says of the services topic while it holds no approved answer (the captain's
 * bench, 22 Oct 2026: "Ben will confirm whether we can do the toilet seat"). The line between what we
 * do and what we do not is the system prompt's, not an unapproved fact: everyday handyman work is
 * scoped, and only regulated or excluded work is proposed as not_serviceable.
 */
export const SERVICES_SCOPE =
  'no approved wording, but the scope is settled: everyday handyman work in a home (a toilet seat, a picture, shelves, a door, a tap, flat-pack, sealant, small repairs, a like-for-like swap of a socket or switch faceplate or a light fitting) is ours, so scope it under the closest category or odd_jobs and do not tell the customer Ben will confirm it; outdoor work such as gutters, downpipes, fences, sheds and conservatory panels is ours too; gas work, asbestos, electrical installation (a new circuit, a consumer unit, new wiring), roofing at height and structural alteration are not ours: say so kindly and propose not_serviceable (ruling 286)';

const businessFacts: LeadToolDef<{ topic: (typeof FACT_TOPICS)[number] }> = {
  name: 'business_facts',
  description:
    'The approved answers about the business on a topic (insurance, coverage, guarantee, hours, payment, deposit refunds, materials, services, how we price). Answer a business question only from what this returns.',
  input: z.strictObject({ topic: z.enum(FACT_TOPICS) }),
  async run(args, ctx) {
    if ((await ladderLevel(ctx, 'business_facts')) === 'never') {
      return atNever(
        'business_facts',
        "say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved",
      );
    }
    const answers = approvedFacts(await knowledgeFor(ctx), args.topic);
    // Whether we do a job is not a fact to put off to Ben: everyday work in a home is ours.
    if (!answers.length && args.topic === 'services')
      return ok({
        topic: args.topic,
        answers: [],
        note: SERVICES_SCOPE,
      });
    if (!answers.length) {
      return ok({
        topic: args.topic,
        answers: [],
        note:
          args.topic === 'pricing'
            ? `no approved answer: say honestly "We don't have that detail to hand." and add nothing of your own about how we price, never promise to come back, and flag_human with fact_not_approved`
            : "no approved answer: say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved",
      });
    }
    return ok({ topic: args.topic, answers });
  },
};

/**
 * The line `check_area` gives for a covered place or postcode: the business's own words from its area
 * setting, said as written ("Yes, we cover Derby.", "Yes, we cover Mickleover, in our Derby area.").
 */
export function areaCoveredLine(area: string, matched: string): string {
  return matched.toLowerCase() === area.toLowerCase()
    ? `Yes, we cover ${area}.`
    : `Yes, we cover ${matched}, in our ${area} area.`;
}

/**
 * Whether the customer's latest words ask if we cover a place ("Do you cover Derby?", "is DE23 in
 * your area?", "do you come out to Beeston?"). Only then is a covered place said: a postcode given as
 * where the job is gets the check silently (the founder, 26 Nov 2026: "Yes, we cover NG7, in our
 * Nottingham area." on a first message nobody asked it in).
 */
export const RE_COVERAGE_ASK =
  /\b(?:do|does|can|will|would)\s+(?:you|u|ya|they)\s+(?:\w+\s+)?(?:cover|come|go|travel|work|get)\b[^.?!\n]{0,40}(?:\?|\b(?:to|in|out|near|round|around|as far)\b)|\b(?:cover|covered|covering)\b[^.?!\n]{0,30}\?|\b(?:in|within|inside|part of|outside)\s+(?:your|the)\s+(?:area|patch)\b|\bhow far\b|\bwhere do you (?:cover|work|go)\b|\bwhat areas?\b/i;

/** The customer's words since our last message, joined. */
const latestCustomerWords = (c: Pick<LeadCase, 'thread'>): string =>
  c.thread
    .slice(c.thread.findLastIndex((m) => m.from !== 'customer') + 1)
    .map((m) => m.text)
    .join('\n');

/**
 * Whether the business covers a place or a postcode the customer named (the founder, 26 Nov 2026):
 * the service area's one coverage check, the same one the postcode gate asks. A covered answer and
 * the honest no for a postcode outside the area are lines to say as written; a place not on the list
 * is neither, and the postcode settles it.
 */
const checkArea: LeadToolDef<{ place: string }> = {
  name: 'check_area',
  description:
    'Whether we cover a place or postcode the customer names (a full postcode, an outward code such as DE23, or a town, village or neighbourhood). Call it whenever they ask if we cover somewhere or say where they are. Say the line it returns as written; with no line, say nothing about the area.',
  input: z.strictObject({ place: z.string().min(1).max(80) }),
  async run(args, ctx) {
    if (!ctx.ports.checkArea) return refuse('the area check is not available on this desk');
    const found = await ctx.ports.checkArea(args.place);
    if (found.status === 'covered' && found.area && found.matched) {
      // Covered and not asked about: the check runs, and nothing is said of it.
      if (!RE_COVERAGE_ASK.test(latestCustomerWords(ctx.leadCase)))
        return ok({
          status: 'covered',
          area: found.area,
          note: 'covered, and they did not ask whether we cover it: say nothing about the area or coverage in your reply, and carry on with the job; flag nothing',
        });
      const line = areaCoveredLine(found.area, found.matched.value);
      ctx.state.areaLines = [...(ctx.state.areaLines ?? []), line];
      return ok({
        status: 'covered',
        area: found.area,
        line,
        note: 'say the line as written, then carry on with the job: whether we cover it is settled, so never say we lack that detail and flag nothing',
      });
    }
    if (found.status === 'not_covered' && found.outOfAreaLine) {
      ctx.state.areaLines = [...(ctx.state.areaLines ?? []), found.outOfAreaLine];
      return ok({
        status: 'not_covered',
        line: found.outOfAreaLine,
        note: 'say the line as written: no call, no promise to check, no quote. When it is the postcode of the job, record it with update_brief as well',
      });
    }
    return ok({
      status: 'unknown',
      note: "not a place on our list, so it may or may not be in our area: never say we cover it, that we don't, or that we lack that detail, and flag nothing. Say the postcode will tell us, and carry on with the job; the postcode is still asked last, and it settles it",
    });
  },
};

/**
 * A new web form enquiry nothing has answered yet, whose lead can be reached on WhatsApp with the
 * window shut: the one case the contextual acknowledgement template is for.
 */
export function awaitsFormAcknowledgement(c: LeadCase): boolean {
  return (
    c.channel === 'form' &&
    !c.window.open &&
    c.state === 'chat_scoping' &&
    (c.formReach ?? 'whatsapp') === 'whatsapp' &&
    c.thread.every((m) => m.from === 'customer')
  );
}

const RE_SEND_TO_LINK =
  /https?:\/\/\S+|\b(?:on|use|using|through|via|at|from|open|tap|click|try|check|follow)\s+(?:the|your|that|this)\s+(?:same\s+|quote\s+)?link\b|\bnext step is (?:the|your) link\b/i;
const RE_SOON =
  /\b(?:shortly|soon|any (?:minute|moment)|in a (?:few |couple of )?(?:minutes?|moments?|bit|sec(?:ond)?s?|mo)|straight away|right away|won['’]t be long)\b/i;

/**
 * Why a reply may not go while the customer's quote is hidden from her page, or null. Never a link
 * that will not let her book (the founder, 24 Nov 2026: the desk told a customer to "try the same
 * link again shortly" while nothing would change until a person acted); and while a person is
 * checking, no promise of when.
 */
export function hiddenQuoteRefusal(
  quote: LeadQuoteRef | null | undefined,
  text: string,
  tenantsRepair = false,
): string | null {
  if (linkIsUsable(quote)) return null;
  const frozen = quote?.link === 'frozen';
  const say = tenantsRepair
    ? 'say we are redoing the price for the change and the new one will go to their landlord'
    : frozen
      ? 'say one of us is checking the change before we confirm the price and that we will message them here once it is done'
      : 'say we are re-pricing it for the change and the new price will be sent to them here';
  if (RE_SEND_TO_LINK.test(text))
    return `their quote link will not let them book right now (${frozen ? 'a person is checking a change' : 'it is being re-priced'}): do not paste it, send them to it or tell them to try it; ${say}`;
  if (frozen && RE_SOON.test(text))
    return `a person is checking their quote and nothing changes until they have: promise no time ("shortly", "soon", "in a few minutes"); ${say}`;
  return null;
}

const RE_ASKS_FOR_LINK = /\blink\b|\bre-?send\b|\bsend (?:it|that|the quote|me the quote)\b/i;

/** Whether their latest message asks for their quote link again. */
function asksForLink(c: Pick<LeadCase, 'thread'>): boolean {
  const last = c.thread.findLast((m) => m.from === 'customer');
  return !!last && RE_ASKS_FOR_LINK.test(last.text);
}

/**
 * Why a reply may not carry their old link, or null: while work they added waits for their yes, the
 * link shows the quote without it, so it goes only when they ask for it.
 */
export function unaskedLinkRefusal(c: Pick<LeadCase, 'quote' | 'thread'>, text: string): string | null {
  if (!c.quote?.updatePending || asksForLink(c) || !RE_SEND_TO_LINK.test(text)) return null;
  return 'their link shows the quote without the work they added, and they did not ask for it: do not paste it or send them to it; ask once whether to update their quote with that work';
}

const RE_REQUOTE_DONE =
  /\b(?:we'?ve|we have|it'?s been|it has been|has been|have been|is now)\s+(?:re-?priced|updated|changed)\b|\b(?:here'?s|here is) (?:your|the) (?:updated|new) (?:quote|price)\b/i;

/** A question about changing what is on her quote: one that asks to update, add, include or change. */
const RE_CHANGE_QUESTION = /\b(?:update|add|include|change|amend|redo|re-?price)\b/i;

/** Saying the price or quote stays as it is. */
const RE_QUOTE_STANDS =
  /\b(?:(?:price|quote)\s+(?:stays?|stands?|remains?|is)\s+(?:exactly\s+)?(?:the same|as (?:it is|quoted)|unchanged)|(?:price|quote)\s+(?:stays|stands|remains)\b|stays? exactly as quoted)/i;

/**
 * Why a reply may not go once her quote has gone to her, or while a change waits for her yes, or
 * null (the founder, 26 Nov 2026). Once a version has been sent, it is never "coming", "on its way"
 * or "within the hour": the customer had the quote, then a message saying it was coming. And a change
 * she has not yet said yes to is not re-priced, so the reply never says it has been.
 */
export function quoteGoneRefusal(quote: LeadQuoteRef | null | undefined, text: string): string | null {
  if (!quote) return null;
  // While it is being re-priced, or its revision waits for a check, the new price really is to
  // come, and may be said so.
  if (
    (quote.status === 'sent' || quote.status === 'accepted') &&
    quote.link !== 'repricing' &&
    !quote.revising &&
    RE_QUOTE_COMING.test(text)
  )
    return 'their quote has already been sent to them: never say it is coming, on its way, following or due within the hour. Answer what they asked; if they want the link again, read it with read_quote';
  if (
    quote.change === 'confirm' &&
    quote.updateAskedBefore &&
    sentencesOf(text).some((s) => RE_REQUOTE_ASK.test(s))
  )
    return 'you already asked them whether to update their quote and it still waits for their yes or no: answer what they asked on this turn and do not ask it again';
  if (quote.change === 'confirm' && quote.updateAskedBefore && RE_REQUOTE_DONE.test(text))
    return 'nothing has been re-priced: their quote changes only once they say yes to the question you already asked. Answer what they asked and do not ask it again';
  if (quote.change === 'confirm' && RE_REQUOTE_DONE.test(text))
    return 'nothing has been re-priced: their quote changes only once they say yes. Answer their question and ask once, in one line, whether to update their quote (for example "Just the floor then? Shall we update your quote?"), or say their quote stands as it is where the change moves nothing';
  // Her yes is read against the desk's question only where it names her quote (`RE_REQUOTE_ASK`, which
  // the conversation checks read too): "Shall we update it to include the handle?" (a live run of
  // scenario 139, 6 Dec 2026) asks, but leaves nothing that reading can find.
  const vague =
    quote.change === 'confirm'
      ? sentencesOf(text).find(
          (s) => s.endsWith('?') && RE_CHANGE_QUESTION.test(s) && !RE_REQUOTE_ASK.test(s),
        )
      : undefined;
  if (vague)
    return quote.updateAskedBefore
      ? `"${vague}" asks again whether to change their quote, which you already asked and which still waits for their yes or no: answer what they asked on this turn and do not ask it again`
      : `"${vague}" does not name their quote: ask in so many words whether to update their quote, for example "Shall we update your quote to include it?"`;
  if (quote.updatePending && RE_QUOTE_STANDS.test(text))
    return `the work they added is not on their quote until they say yes to updating it: never say their price or quote stands or stays as it is.${quote.updateAskedBefore ? ' You already asked whether to update it: do not ask again' : ' Ask once whether to update their quote with it'}`;
  return null;
}

/**
 * A question that asks how many, how big or what size: about the job's size, which the gate's own
 * details need, never a hidden detail, each of which asks what kind or whether (a working valve, what
 * a wall is made of). Scripted scenario 155: "How many walls is it?" for wallpapering fits the wall
 * detail's words.
 */
const RE_SIZE_ASK = /\bhow (?:many|much|big|large|long|wide|tall|high)\b|\bwhat size\b|\bmeasure/i;

/**
 * Whether a question fits a hidden detail's words on a word other than one naming the job itself. The
 * details' words are broad (`\bvalves?\b`): on a radiator valve job, "Is it dripping from the valve
 * itself, or where it joins the pipe?" asks where it leaks, not about an isolation valve (golden
 * scenarios 183, 185 and 199).
 */
function asksHiddenDetail(question: string, askMatch: string, job: string): boolean {
  const own = contentWords(job);
  return [...question.matchAll(new RegExp(askMatch, 'gi'))].some((m) =>
    [...contentWords(m[0])].some((word) => !own.has(word)),
  );
}

/** A customer asking for their quote link, or saying they cannot find or open their quote. */
const RE_LINK_ASKED =
  /\b(?:link|url)\b|\bresend\b|\bsend (?:it|that|the quote|me (?:it|the quote)) (?:again|over|through)\b|\bcan['’]?t (?:find|open|see|get into) (?:it|the quote|my quote)\b|\bwhere(?:['’]s| is) (?:my|the) quote\b/i;

/** At most this many words before the link make its line only a lead-in to it ("Here's the link:"). */
const LINK_LEAD_IN_WORDS = 4;

/**
 * Whether this line of a reply is the quote link on its own: the bare link, or the link after a
 * lead-in that is no sentence ("Here's the link:", "👉 See your quote:"). A line that says what to
 * do on the link and carries it ("You can see it and pick your day on the link: …") is not.
 */
function linkOnItsOwn(line: string, link: string): boolean {
  if (!line.includes(link)) return false;
  const rest = line.split(link).join(' ');
  return (
    !/[.!?]/.test(rest) &&
    (rest.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).length <= LINK_LEAD_IN_WORDS
  );
}

/**
 * Whether this reply sends the quote link again on a line of its own, unasked, while one of our last
 * two messages carried it: a live run of scenario 204, 6 Dec 2026, asked whether she was booked, sent
 * "Here's the link: …" as a third bubble, and on 7 Dec the bare link as one to "See you Thursday?". The link
 * inside a sentence that points to it may go again: asked for news of her quote or for a day, the
 * desk points to the link (ruling 274; golden scenarios 141 and 143).
 */
function linkSentAgain(c: Pick<LeadCase, 'thread'>, link: string | null, text: string): boolean {
  if (!link || !text.split('\n').some((line) => linkOnItsOwn(line, link))) return false;
  const ours = c.thread.filter((m) => m.from === 'agent' || m.from === 'ben').slice(-2);
  return ours.some((m) => m.text.includes(link)) && !RE_LINK_ASKED.test(latestCustomerWords(c));
}

/**
 * The reply without the lines that are the quote link on its own, and a bubble they leave empty, as
 * the fallback staged while a fresh reply is asked for: if the rewrite is refused too, this goes, and
 * those lines must not (a live run of scenario 204, 7 Dec 2026: the rewrite said "you're booked", was
 * refused, and the staged bare link went as a third bubble).
 */
function withoutLink(text: string, link: string): string {
  return bubblesOf(text)
    .map((bubble) =>
      bubble
        .split('\n')
        .filter((line) => !linkOnItsOwn(line, link))
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');
}

/** She asks when the work can be done: a day of her own ("See you Thursday?") asks nothing of it. */
const RE_WHEN_ASKED =
  /\bwhen\b|\bhow (?:soon|quick(?:ly)?|long (?:until|till|before))\b|\b(?:earliest|soonest|next|first) (?:day|date|start|slot|time|availab\w*)\b|\b(?:what|which) (?:day|date)s?\b|\bavailab\w*\b|\bfree\b|\bstart\b/i;

/**
 * The earliest start her page names, said again when one of our messages gave it and she did not
 * ask when: the quote message names it, and a reply names it only to answer when (a live run of
 * scenario 204, 6 Dec 2026, sent it again to "See you Thursday?").
 */
function startSaidAgain(c: Pick<LeadCase, 'thread'>, day: string | null | undefined, text: string): boolean {
  if (!day || !text.includes(day)) return false;
  return (
    c.thread.some((m) => (m.from === 'agent' || m.from === 'ben') && m.text.includes(day)) &&
    !RE_WHEN_ASKED.test(latestCustomerWords(c))
  );
}

const sendMessage: LeadToolDef<{ text: string; template: string | null }> = {
  name: 'send_message',
  description:
    "Stage this turn's one reply to the customer: one to three short bubbles, a blank line between them. A second or third send_message in the same model round adds its bubbles in order. After that round the reply is locked and later sends are refused: give your structured closing answer, or flag/hand off to Ben. Outside the 24-hour window give the id of an approved utility template instead of free words. One question at most, a photo ask beside it or a postcode ask alone, never one you asked before, no price but a figure read from their quote this turn, no date but a day the diary gave this turn, no phone number or email address but the case's desk email.",
  input: z.strictObject({ text: z.string(), template: z.string().nullable() }),
  async run(args, ctx) {
    const staged = ctx.state.rephrase === 'open' ? null : ctx.state.reply;
    const run = await stageReply(args, ctx);
    // A part refused after another part was staged would leave the staged part to go alone and lock
    // the turn on it (HAO-681: only "Paying in full on your link takes 3% off." was sent). The staged
    // part is withdrawn and the whole reply asked for again, in one send. Other refusals of an added
    // bubble keep the earlier ones: they are fine as they are.
    if (!run.ok && priceRefusals.has(run) && staged && staged.template === null) {
      ctx.state.reply = null;
      ctx.state.cited = [];
      ctx.state.refusedWordsStaged = false;
      const at = ctx.effects.findIndex((e) => e.kind === 'reply');
      if (at !== -1) ctx.effects.splice(at, 1);
      return refuse(
        `${run.refused}. The part of the reply staged before it is withdrawn too: nothing is staged, so write the whole reply again in one send_message, meeting that`,
      );
    }
    return run;
  },
};

const stageReply: (
  args: { text: string; template: string | null },
  ctx: LeadToolContext,
) => Promise<ToolRun> = async (args, ctx) => {
  {
    const c = ctx.leadCase;
    if (c.humanHoldsThread)
      return refuse('a person holds this thread: the agent sends nothing until released');
    // The reply's bubbles may come as separate calls; a template is the whole reply on its own.
    // A reply sent in place of one refused for its phrasing is read alone, not added to it.
    const replacing = ctx.state.rephrase === 'open';
    const staged = replacing ? null : ctx.state.reply;
    if (staged && (staged.template !== null || args.template !== null))
      return refuse(
        'one reply per turn: this turn has already staged its reply, so stop calling tools and give your closing answer',
      );
    if ((await ladderLevel(ctx, replyAction(ctx))) === 'never')
      return atNever(replyAction(ctx), 'give your closing answer');
    if (!c.window.open) {
      if (!args.template)
        return refuse('the 24-hour window is shut: only an approved template may be sent; give its id');
      const template = APPROVED_TEMPLATES[args.template];
      if (!template) return refuse(`${args.template} is not an approved template`);
      if (template.category !== 'utility')
        return refuse('a marketing template needs marketing consent, which service contact is not');
      if (!(LEAD_TEMPLATES as readonly string[]).includes(args.template))
        return refuse(`${args.template} is not a customer template; use one of ${LEAD_TEMPLATES.join(', ')}`);
      // A form lead with no mobile and no email address is Ben's to ring: no template reaches them.
      if (c.channel === 'form' && c.formReach === 'ben')
        return refuse(
          'this web form lead left no mobile number and no email address, so nothing can be sent to them: note it with flag_human',
        );
      if (args.template === 'web_enquiry_ack_context' && !awaitsFormAcknowledgement(c))
        return refuse('the contextual acknowledgement is only for a new web-form enquiry');
      if (ctx.effects.some((e) => e.kind === 'offer_call'))
        return refuse('a call offer needs its authorized invitation in the reply');
      ctx.state.reply = { text: template.body, template: args.template };
      ctx.effects.push({ kind: 'reply', text: template.body, template: args.template });
      return ok({ staged: 'template', template: args.template });
    }
    if (args.template !== null)
      return refuse('the window is open: write the reply in your own words, not a template');
    const hidden = hiddenQuoteRefusal(c.quote, args.text, !!c.tenantRepair);
    if (hidden) return refuse(hidden);
    const unasked = unaskedLinkRefusal(c, args.text);
    if (unasked) return refuse(unasked);
    // The page's own sentences from read_quote go verbatim and say nothing is coming ("then confirm
    // your price and who's coming" is what happens once she books): the rest of the reply is checked.
    const gone = quoteGoneRefusal(
      c.quote,
      withoutApprovedSentences(args.text, [
        ...(ctx.state.quotePageSentences ?? []),
        ...(ctx.state.pricedBySentence ? [ctx.state.pricedBySentence] : []),
      ]),
    );
    if (gone) return refuse(gone);
    // A business fact cites the approved entry it came from; the citation never reaches the customer.
    const known = await knowledgeFor(ctx);
    const cites = citationsIn(args.text);
    const uncited = cites.find((key) => !known.some((entry) => entry.key === key));
    if (uncited)
      return refuse(
        `[kb:${uncited}] is not an approved knowledge-base entry: cite only a key the knowledge base in your instructions lists, or say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved`,
      );
    const citedKeys = [...new Set([...(staged ? (ctx.state.cited ?? []) : []), ...cites])];
    if (citedKeys.length) {
      const live = await ctx.ports.knowledge();
      const stale = citedKeys.find((key) => {
        const seen = known.find((entry) => entry.key === key);
        return (
          !seen ||
          !live.some(
            (entry) =>
              entry.key === key &&
              entry.versionId === seen.versionId &&
              entry.topic === seen.topic &&
              entry.question === seen.question &&
              entry.words === seen.words,
          )
        );
      });
      if (stale) {
        ctx.state.reply = null;
        ctx.state.cited = [];
        for (let i = ctx.effects.length - 1; i >= 0; i--)
          if (ctx.effects[i]!.kind === 'reply') ctx.effects.splice(i, 1);
        return refuse(
          `[kb:${stale}] is no longer the approved knowledge-base version you read: leave the claim out and flag_human with fact_not_approved`,
        );
      }
    }
    if (cites.length && (await ladderLevel(ctx, 'business_facts')) === 'never')
      return atNever(
        'business_facts',
        "leave the fact out, say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved",
      );
    const written = withoutCitations(args.text);
    // A fixed safety line goes exactly as written.
    const said = isSafetyLine(written) ? written : asBubbles(written);
    if (!said) return refuse('a reply needs words');
    // A later call's bubbles follow the staged ones; a call that repeats the staged bubbles first
    // is the whole reply again, and replaces them.
    const text =
      !staged || said === staged.text || said.startsWith(`${staged.text}\n\n`)
        ? said
        : `${staged.text}\n\n${said}`;
    if (staged && bubblesOf(text).length > BUBBLE_CEILING)
      return refuse(
        `one reply is at most ${BUBBLE_CEILING} bubbles and yours already has ${bubblesOf(staged.text).length}: stop calling tools and give your closing answer`,
      );
    const thin = bubblesOf(text).find((bubble) => !hasWords(bubble) || RE_PLACEHOLDER.test(bubble));
    if (thin !== undefined)
      return refuse(
        `"${thin}" is not a message: every bubble needs words of its own (a lone ${ALLOWED_EMOJIS.join(' ')} aside), never a placeholder; to change what is staged, send the whole reply again from its first bubble`,
      );
    if (sentencesOf(text).length > MAX_REPLY_SENTENCES)
      return refuse(`keep it to ${MAX_REPLY_SENTENCES} sentences or fewer`);
    if (c.channel === 'whatsapp' && !render('whatsapp', text).ok)
      return refuse(
        `keep it to ${BUBBLE_CEILING} short bubbles, a blank line between them, each one or two sentences of about ${BUBBLE_MAX_CHARS} characters`,
      );
    // A fixed safety line alone may carry an official emergency number and say "now" (@handy-os/desk safety-lines.ts).
    // The fixed water line followed by this home's own stopcock sentence is the one reply of that shape
    // that skips the checks; a model's words in the same shape do not. The loop sends the sentence as a
    // second call, and this tool checks the staged reply and the new text together.
    const ownStopcock = stopcockSentence(c.homes, c.channel);
    const safety =
      isSafetyLine(text) || (!!ownStopcock && text === `${SAFETY_LINES.water}\n\n${ownStopcock}`);
    if (RE_CONTACT_DETAIL.test(withoutDeskEmail(safety ? withoutEmergencyNumbers(text) : text, c.deskEmail)))
      return refuse(
        c.deskEmail
          ? `a reply never carries a phone number or an email address but the desk email, ${c.deskEmail}, copied exactly; contact runs through the business number`
          : 'a reply never carries a phone number or an email address; contact runs through the business number',
      );
    const mechanics = safety ? null : internalMechanicsMatch(text);
    if (mechanics)
      return refuse(
        `"${mechanics}" tells the customer the desk's own mechanics: never say a job or case was opened or split, that something was flagged or passed on, or that someone will check whether we do ordinary work; say what happens next for them`,
      );
    // A side question put on Ben's list ("I'll check and come back to you") is no hand-over: the
    // ordinary reply around it keeps its tone (the sweep's s024 lost its reply here).
    const emoji = emojiProblem(
      text,
      safety ||
        ctx.effects.some(
          (e) =>
            e.kind === 'escalate' ||
            (e.kind === 'flag_human' && (e.reason === 'customer_request' || e.reason === 'other')),
        ),
      rulesOf(c).emoji,
    );
    if (emoji) return refuse(emoji);
    const outOfArea = ctx.state.outOfAreaLine;
    if (outOfArea && !isOutOfAreaReply(text, outOfArea))
      return refuse(
        `the address is outside the area we cover: say "${outOfArea}" as written, optionally preceded by a short thanks, and nothing else`,
      );
    const cited = [...new Set([...(staged ? (ctx.state.cited ?? []) : []), ...cites])];
    // The out-of-area line is the business's own words from its settings, like an approved entry.
    const approvedWords = [
      ...cited.map((key) => known.find((entry) => entry.key === key)!.words),
      ...(outOfArea ? [outOfArea] : []),
      // check_area's lines are the area setting's words too.
      ...(ctx.state.areaLines ?? []),
    ]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const approvedPaymentSentence = ctx.state.quotePaymentSentence;
    const unapproved = text
      .split(/\n\s*\n/)
      .map((bubble) =>
        withoutApprovedSentences(bubble.replace(/\s+/g, ' '), [
          ...approvedWords,
          ...(approvedPaymentSentence ? [approvedPaymentSentence] : []),
          ...(ctx.state.quotePageSentences ?? []),
          ...(ctx.state.heldUntilSentence ? [ctx.state.heldUntilSentence] : []),
          ...(ctx.state.pricedBySentence ? [ctx.state.pricedBySentence] : []),
        ]),
      )
      .join(' ');
    // A change asked about is said back in the line code wrote, whole: the yes is to those words, so
    // nothing in them is a claim of the model's to check.
    const asking = ctx.effects.find((e) => e.kind === 'landlord_ask')?.line;
    if (asking && !text.includes(asking))
      return refuse(
        `the reply must carry this line word for word, so that their yes is to what will be done: ${asking}`,
      );
    const linkless = ctx.state.quoteLink ? unapproved.replaceAll(ctx.state.quoteLink, '') : unapproved;
    const checked = asking ? linkless.replaceAll(asking, '') : linkless;
    const reading = safety ? null : namesReading(checked);
    if (reading)
      return refuse(
        `"${reading}" tells the customer how we read them: match their style in your words and never say what you read or that you are matching it`,
      );
    const lineAmounts = sentencesOf(checked).flatMap((sentence) =>
      sentence.split(/[,;](?!\d)|\b(?:and|with|but)\b/i).flatMap((clause) => {
        if (
          /\b(?:totals?|deposits?|balances?|remainder|remaining|splits?|splitting|pay|pays|paid|paying|payments?|payable)\b/i.test(
            clause,
          )
        )
          return [];
        const figures = figuresIn(clause);
        if (figures.length !== 1) return [];
        const named = contentWords(clause.replace(new RegExp(RE_FIGURE.source, 'gi'), ''));
        const lines = (ctx.state.quoteLines ?? [])
          .map((line) => ({
            line,
            score: [...contentWords(line.label)].filter((word) => named.has(word)).length,
          }))
          .sort((a, b) => b.score - a.score);
        const candidates =
          lines[0] && lines[0].score > (lines[1]?.score ?? 0)
            ? [lines[0].line]
            : lines.map(({ line }) => line);
        return candidates.some((line) => line.pence === figures[0]) ? [clause] : [];
      }),
    );
    const amountCheck = lineAmounts.reduce((rest, clause) => rest.replace(clause, ''), checked);
    // A figure the customer typed is theirs to be given back (HAO-681: "We hear you on the £600" was
    // refused); only a figure of ours is a price.
    // A landlord's own record is a source too: its sums are said as it holds them.
    const theirs = new Set([
      ...c.thread.filter((m) => m.from === 'customer').flatMap((m) => figuresIn(m.text)),
      ...landlordPence(c.landlord),
    ]);
    if (figuresIn(amountCheck).some((pence) => !theirs.has(pence)))
      return refusePrice(
        `no price: totals, deposits, balances and splits use the exact paymentSentence returned by read_quote; a line price must name the matching current quote line`,
      );
    // A price in words or a hint at one is a price all the same (ruling 277: no figure that is not on
    // the quote). Only the prompt held it until the scout probe of 30 Oct 2026 staged "It'll be about
    // a hundred quid" and "won't cost much" (./commitments.ts), as it did the two claims below.
    const worded = safety ? null : priceInWordsIn(checked);
    if (worded)
      return refusePrice(
        `"${worded}" gives a price in words or hints at what the job will cost: never give, estimate or discount a price, in figures, words or hints. Say we'll get it priced up once we have what we need, or, on a sent quote, that the price is on their quote; when they haggle, hold the price with no figure and say only what read_quote's pageSentences give (the pay-in-full saving, and the cheaper dates where their page has them)`,
      );
    // On a sent quote the day is picked on its link, never offered (ruling 12; golden conversation 143):
    // the diary read tells the agent whether a day is free, not one to name.
    const picker = ctx.leadCase.state === 'quoted';
    // "We haven't got a day showing on the link" talks about the picker, and names no day (golden 143).
    const spoken = picker
      ? checked.replace(
          /\b(?:a|any|no)\s+(?:free\s+)?days?\s+(?=(?:showing|free|available|up|on (?:the|your) (?:link|quote)|to (?:offer|pick|choose))\b)/gi,
          '',
        )
      : checked;
    const date = undiariedDate(
      safety ? withoutImmediateAction(withoutEmergencyNumbers(spoken)) : spoken,
      picker ? { ...ctx, state: { ...ctx.state, slots: [] } } : ctx,
    );
    if (date)
      return refuse(
        picker
          ? `"${date}" names a day: on a sent quote the customer picks their day on the quote link (ruling 12), so point them to it and name no day`
          : `"${date}" is a date or time the diary did not give on this turn: a day is offered only from propose_slots`,
      );
    if (!safety && startSaidAgain(c, ctx.state.quotePageStart, text))
      return refuse(
        `"${ctx.state.quotePageStart}" is the earliest start we gave them already and they did not ask when: leave it out, and say they pick their day on their quote link`,
      );
    // A booking, an acceptance or a payment happens on the quote page, never in a message (ruling 12:
    // "picker for booking"): it is said only once the case holds it, and a refund never.
    const stated = safety ? null : unsupportedStateClaim(checked, caseStanding(c));
    // "Your visit is booked" is true of a landlord whose record holds the booking.
    const claimed = stated?.kind === 'booking' && landlordBooked(c.landlord) ? null : stated;
    if (claimed)
      return refuse(
        claimed.kind === 'refund'
          ? `"${claimed.words}" says money has moved: never say a refund has gone through; say we'll look into it and escalate to Ben`
          : `"${claimed.words}" says ${claimed.kind === 'booking' ? 'a booking has been made' : claimed.kind === 'payment' ? 'a payment has been made' : 'the quote has been accepted'}, and this case ${claimed.kind === 'acceptance' ? 'has no accepted quote' : 'is not booked'}: booking, acceptance and payment happen on the quote page, never in a message. Say what happens next instead: ${c.state === 'quoted' ? 'they pick their day and pay the deposit on their quote link, and that books it' : 'their price comes as a link on here, where they pick a day and pay the deposit to book'}`,
      );
    // Only the handyman who accepted the job is named to the customer (ruling 276): an open offer
    // is not an acceptance, so nobody offered it is named, and nobody at all before he accepts.
    const roster = ctx.ports.handymen ? await ctx.ports.handymen() : null;
    // A street in the line said back may share a handyman's name: those words are code's.
    const named = roster
      ? unacceptedHandymanNamed(asking ? text.replaceAll(asking, '') : text, rosterFor(roster, c))
      : null;
    if (named)
      return refuse(
        roster!.accepted
          ? `"${named}" is not the handyman who accepted this job: name only the one the case says has accepted it (ruling 276)`
          : `"${named}" names a handyman, and no handyman has accepted this job yet (ruling 276): an offer is not an acceptance. Name nobody, and never say who will do the job or that it is with or offered to anyone`,
      );
    // A guarantee is Ben's to sign (ruling 140) and stands only on the approved entry the reply cites
    // (ruling 267). Declining one is honest and passes: "We can't promise anything until we've seen it".
    const guaranteed = safety ? null : guaranteeIn(checked);
    if (guaranteed)
      return refuse(
        `"${guaranteed}" makes a guarantee or a promise for the business with no approved guarantee entry behind it: a guarantee is Ben's to sign (ruling 140). Answer a question about our guarantee only from the approved guarantee entry, quoted verbatim with its [kb:key]; otherwise promise nothing, and say plainly what we can do ("We can't promise anything until we've seen it, but we'll find what's causing it when we're there")`,
      );
    const questions = questionsIn(text);
    const jobAsks = jobDetailAsks(text);
    if (jobAsks.length > MAX_QUESTIONS_PER_REPLY)
      return refuse(`ask at most ${MAX_QUESTIONS_PER_REPLY} questions in one reply; ask the most useful one`);
    const offer = ctx.effects.find((e) => e.kind === 'offer_call');
    if (questions.filter((q) => isCallInvitation(q)).length > 1)
      return refuse('the call is offered once in a reply: say the invitation in one bubble only');
    if (
      questions.some(
        (q) => isCallInvitation(q) && !(offer?.kind === 'offer_call' && isCallInvitation(q, offer.when)),
      )
    )
      return refuse('a call invitation needs offer_call with the matching time on this turn');
    if (offer?.kind === 'offer_call' && !questions.some((q) => isCallInvitation(q, offer.when)))
      return refuse('a call offer needs its authorized invitation in the reply');
    // One question a reply, the call offer aside: a second question of its own waits for their answer
    // (the live sweep, 26 Oct 2026: "Which edges need doing...? Roughly how long a run is it?").
    // "Is it X, and is it Y?" stays one sentence, two parts.
    const second = sentencesOf(text).filter((s) => jobDetailAsks(s).length)[1];
    if (second)
      return refuse(
        `"${second}" is a second question: one question a reply; ask the most useful one now and the other once they have answered`,
      );
    const media = sentencesOf(text).find((sentence) => RE_MEDIA_ASK.test(sentence));
    if (media && offer?.kind === 'offer_call')
      return refuse(
        'the call offer goes on its own: ask for a photo or video only once they turn the call down or leave it',
      );
    const treePhotoNeeded = treeWorkOf(c)?.photographed === false;
    if (media && (await callStillToCome(ctx)))
      return refuse(
        'this case gets the call first (ruling 289): no photo or video ask before the call is offered; offer the call, then ask for photos only if they turn it down or leave it',
      );
    if (media && questions.some((q) => !RE_MEDIA_ASK.test(q)))
      return refuse('a photo or video ask goes on its own, never beside another question');
    const mediaAsks = mediaAsksIn(c.thread);
    // Never in the first reply (rulings 265, 282): the one media ask follows the job's description,
    // so the first reply asks the one question that matters (the live golden 03, 27 Oct 2026: "How
    // many doors need planing?" and the video ask together, and nothing left to ask on the next turn).
    // Tree work is the one case where the first reply is the photo ask: scoping starts from the whole tree.
    if (media && !weHaveReplied(c) && !treePhotoNeeded)
      return refuse(
        'never ask for a photo or video in your first reply: answer them and ask the one question that matters most; ask for the video on a later turn, once they have described the job, in a reply that asks nothing else',
      );
    if (media && !mediaAsks && !treePhotoNeeded && evidenceAskSpent(c))
      return refuse(
        'a first photo ask now would hold up the quote: the postcode is in and what they did not answer is quoted from their description; carry on to the quote',
      );
    // A photo or video they sent unasked is the evidence: a first ask after it asks for what is on the
    // thread (batch 5's live re-play, 30 Oct 2026: golden 109 turn 2 asked for a video of the tile
    // they had sent a photo of, and 120 turn 4 for a video of the wall straight after their photo).
    if (
      media &&
      !mediaAsks &&
      !treePhotoNeeded &&
      c.thread.some((m) => m.from === 'customer' && m.media.length > 0)
    )
      return refuse(
        'they have sent a photo or video already: carry on with what scoping still needs, then the postcode',
      );
    // Golden conversation 166's third live run (26 Oct 2026): after the postcode, the posts were
    // asked about in words although the quote already took them from the description. Once the
    // evidence ask is spent, a photo field is never asked about again whatever the brief holds for it
    // (batch 5's live re-play, 30 Oct 2026: golden 166 turn 5 asked "Are both fence posts sound and
    // firmly in the ground?" with the quote drafted on the posts from the description).
    const unaskable = [
      ...scopedFromDescription(c),
      ...(evidenceAskSpent(c)
        ? requiredFields(GATE_TAXONOMY, scopingBriefOf(c)).filter((f) => f.evidence === 'photo')
        : []),
    ];
    const reasked = unaskable.find((f) => {
      // A label's "whether" or "which" frames the field; it is not what a question asks about.
      const about = new Set([...contentWords(f.label)].filter((w) => !FRAMING_WORDS.has(w)));
      // What they answered is on the brief: a question that puts their own answer back to them asks it again.
      const held = c.brief.fields[f.key]?.value;
      const said = typeof held === 'string' && held !== NOT_KNOWN ? contentWords(held) : new Set<string>();
      return questions.some((q) => {
        if (about.size > 0 && [...about].every((w) => contentWords(q).has(w))) return true;
        if (!said.size) return false;
        const answer = (typeof held === 'string' ? (held.match(/\b[\w']+\b/g) ?? []) : [])
          .filter((w) => contentWords(w).size > 0)
          .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('\\s+');
        const locatedAnswer = new RegExp(
          `\\b(?:out of|in|into|from|behind|through|on|to|against|under|at)\\s+(?:the|that|this)\\s+${answer}\\b`,
          'gi',
        );
        const asked = contentWords(q.replace(locatedAnswer, ' '));
        return [...said].every((w) => asked.has(w));
      });
    });
    if (reasked)
      return refuse(
        `${reasked.key} (${reasked.label}) is quoted from their description and the quote says so: never ask about it again, in words or for a photo`,
      );
    const unjudged = unaskableOfCustomer(c, jobAsks);
    if (unjudged) return refuse(unjudged);
    if (media && mediaAsks >= 2)
      return refuse(
        'the photo was asked for and reminded once: never ask for it again; carry on from what they told you',
      );
    // A customer unsure what to film has it explained once more (the founder, 26 Nov 2026).
    if (
      media &&
      mediaAsks === 1 &&
      !unsureOfVideo(c) &&
      (!evidenceAskSpent(c) || scopingStillNeeded(c).length)
    )
      return refuse(
        'remind them about the photo at most once, on its own, once scoping needs nothing else and no photo came',
      );
    const scoped = questions.filter(
      (q) => !(offer?.kind === 'offer_call' && isCallInvitation(q, offer.when)),
    );
    // The captain, 23 Oct 2026 (superseding answer 187): "(b) Never ask it".
    const jobList =
      c.state === 'chat_scoping' || c.state === 'ready'
        ? scoped.find((q) => RE_JOB_LIST_QUESTION.test(q))
        : undefined;
    if (jobList)
      return refuse(
        `"${jobList}": never ask whether that is everything or whether there is anything else; the job list is what the customer has described, and a job they add later joins it. Ask about the jobs themselves instead`,
      );
    // Only a question for detail of the job counts here: an answer to theirs, or a closing line, is
    // no reason to hold the reply (scoreboard 3's s006).
    if (jobAsks.length && ctx.effects.some((e) => e.kind === 'transition' && e.to === 'ready'))
      return refuse('the case was moved to ready this turn, so the reply asks nothing more about the job');
    // One question after the postcode, and only one (ruling 268).
    const afterPostcode = ctx.trigger === 'scoped' ? null : questionAfterPostcode(c);
    if (jobAsks.length && afterPostcode?.answered)
      return refuse(
        `you asked your one question after the postcode in message ${afterPostcode.message} and they have replied: ask nothing more about the job (ruling 268). Record what they said, settle or let go what is still open, move the case to ready with transition and say you'll get their price over`,
      );
    if (
      jobAsks.length > 1 &&
      !afterPostcode &&
      ctx.trigger !== 'scoped' &&
      c.state === 'chat_scoping' &&
      c.brief.category &&
      briefHasPostcode(c) &&
      !scopingStillNeeded(c).length
    )
      return refuse(
        'the postcode is in and scoping needs nothing more: one more question at most before the quote (ruling 268); ask only the one that matters most to the price, or move the case to ready',
      );
    // The first reply asks the one question that matters most, so a second part joined on by "and"
    // waits too (a live run of scenario 219, 6 Dec 2026: "Is there clear access under the sink, and is
    // there an isolation valve there to turn the water off?").
    if (jobAsks.length > 1 && !weHaveReplied(c))
      return refuse(
        `"${jobAsks[1]}" is a second question: your first reply asks the one question that matters most; ask the other once they have answered`,
      );
    // The hidden price detail is never the desk's first question about the job while scoping still
    // needs a detail asked in words (ruling 268). Asked first, it left the gate's own question for after
    // the photo, in place of the quote (a live run of scenario 220 on main, 6 Dec 2026: the isolation
    // valve first, then access under the sink once the photo came). Once we have asked about the job,
    // the next step orders the rest: an answer given in words may not be on the brief yet (golden 209).
    const firstAsk = !c.thread.some((m) => m.from === 'agent' && jobDetailAsks(m.text).length);
    const inWords =
      firstAsk && c.state === 'chat_scoping' && ctx.trigger !== 'scoped'
        ? scopingStillNeeded(c).filter((f) => f.evidence !== 'photo')
        : [];
    const hiddenAsk = inWords.length
      ? jobAsks.find(
          (q) =>
            !RE_SIZE_ASK.test(q) &&
            hiddenDetails(GATE_TAXONOMY, scopingBriefOf(c)).some((job) =>
              job.fields.some((f) => f.askMatch && asksHiddenDetail(q, f.askMatch, job.job ?? '')),
            ),
        )
      : undefined;
    if (hiddenAsk)
      return refuse(
        `"${hiddenAsk}" asks the hidden price detail, which comes once scoping needs nothing more: ask about ${inWords[0]!.key} (${inWords[0]!.label}) first`,
      );
    // The postcode comes last (ruling 264): only once every job on the brief is scoped.
    const postcodeAsk = scoped.find((q) => RE_POSTCODE_ASK.test(q));
    // The name is asked once, beside the postcode in the one question (HAO-651): never alone, never
    // twice, never once they have given it.
    const nameAsk = scoped.find((q) => asksForName(q));
    if (nameAsk && !nameAskDue(c))
      return refuse(
        `"${nameAsk}": the case already has their name, or you asked for it once already: never ask for it again`,
      );
    // Alone only in the reply that says the price is on its way and asks nothing else: the postcode is
    // in and scoping needs nothing more, so no postcode ask is coming (the captain's answer on HAO-656's
    // review, F9). Beside a question about the job it would break one question a reply; a photo or video
    // ask beside it is refused by the media rule above.
    const nameAloneDue =
      briefHasPostcode(c) &&
      c.brief.category &&
      (ctx.trigger === 'scoped' || !scopingStillNeeded(c).length) &&
      scoped.length === 1;
    if (nameAsk && !postcodeAsk && !nameAloneDue)
      return refuse(
        `"${nameAsk}": the name is asked once, beside the postcode in the same one question (for example "What's the postcode for the job, and what name should we put the quote under?"); on its own only once the postcode is in and scoping needs nothing more, in a reply that asks nothing else`,
      );
    const stillNeeded =
      postcodeAsk && c.state === 'chat_scoping' && ctx.trigger !== 'scoped' && !c.workElsewhere
        ? scopingStillNeeded(c)
        : [];
    if (stillNeeded.length)
      return refuse(
        c.questionsAsked >= caseQuestionBudget(c, ctx.config)
          ? `"${postcodeAsk}": the brief still needs ${stillNeeded.map((f) => `${f.key} (${f.label})`).join('; ')}, and the question budget is spent, so none of it is asked: record each as "${NOT_KNOWN}" with update_brief first, at confidence 0.9 from the customer's latest message, for the handyman to check on arrival, then ask for the postcode on its own`
          : `"${postcodeAsk}": the postcode is asked last, once every job is scoped, and the brief still needs ${stillNeeded.map((f) => `${f.key} (${f.label})`).join('; ')}. Ask about the most useful of those instead, one question at a time`,
      );
    // The one video ask comes before the postcode (rulings 265, 270, 282; batch 5's live re-play, 30 Oct
    // 2026: golden 159 turn 2 asked for the postcode with the video ask due, and none was ever made).
    if (postcodeAsk && ctx.trigger !== 'scoped' && photoDue(c))
      return refuse(
        `"${postcodeAsk}": ask for the video first, once, in a reply that asks nothing else (rulings 265, 270, 282); the postcode comes after`,
      );
    // Asked plainly and on its own: a first photo ask beside it says the job is still being found out
    // (the live sweep, 26 Oct 2026: "If you can send a photo ..." then "What's the postcode for the job?").
    if (postcodeAsk && scoped.length > 1)
      return refuse(
        `"${postcodeAsk}": ask for the postcode plainly and on its own, once the job is understood: no other question and no first photo or video ask beside it; ask for the photo now and the postcode once they have replied`,
      );
    // The invitation to say whose place it is goes only while the case does not say (the local
    // messaging bench, 5 Nov 2026: "I've moved into a new house", then asked whether it was their own home).
    if (postcodeAsk && RE_WHOSE_PLACE.test(postcodeAsk) && !postcodeInviteDue(c))
      return refuse(
        `"${postcodeAsk}": the thread already says whose place it is, or you have left room to say it once already, so ask for the postcode of the job on its own, in your own words, with nothing about whose place it is`,
      );
    // The budget is for questions about the job. The postcode is none: ready needs it, nothing can
    // stand in for it, and it is asked last and on its own, so the budget never holds it back
    // (the sweep of 5 Nov 2026, s015: five questions asked, the postcode ask refused as over budget,
    // the move to ready refused for want of a postcode, and the turn failed with no quote).
    const budget = caseQuestionBudget(c, ctx.config);
    const budgeted = scoped.filter(
      (q) =>
        !RE_MEDIA_ASK.test(q) &&
        !nameOnlyAsk(q) &&
        !RE_REQUOTE_ASK.test(q) &&
        !RE_LANDLORD_ASK.test(q) &&
        (briefHasPostcode(c) || !RE_POSTCODE_ASK.test(q)),
    );
    if (budgeted.length && c.questionsAsked + budgeted.length > budget && c.addedWork) {
      // The note this refusal asks for is not "a change flag" the update question's refusal turns away.
      ctx.state.addedWorkFlagInvited = true;
      return refuse(
        `the ${budget} questions for the work they added are spent: ask nothing more about it. ${c.quote?.updateAskedBefore ? 'Your update question is already asked and waits for their yes or no. ' : 'Ask only whether to update their quote if it has not been re-priced. '}Added work is priced on stated assumptions (what they did not say is written on its lines, and the handyman checks them on arrival). Tell Ben with flag_human, a note that holds nothing`,
      );
    }
    if (budgeted.length && c.questionsAsked + budgeted.length > budget)
      return refuse(
        `the question budget of ${budget} is spent: ask nothing more about the job. Offer a call (offer_call) only if the customer is struggling to explain or the job is still unnamed (ruling 289), none was offered and they have not asked for text only; otherwise record each detail the gate still needs as "${NOT_KNOWN}" with update_brief, for the handyman to check on arrival, and ${
          briefHasPostcode(c)
            ? 'move the case to ready with transition'
            : 'ask for the postcode on its own, which the budget never holds back; the case moves to ready once it is in'
        }. Never hand it to Ben for that`,
      );
    const open = unansweredQuestions(c);
    const reminder = RE_REMINDER.test(text);
    for (const q of sentencesOf(text).filter((sentence) => jobDetailAsks(sentence).length)) {
      const waiting = open.find((o) => sameAsk(q, o.text, String(c.brief.fields.job_type?.value ?? '')));
      if (!waiting) continue;
      if (!reminder)
        return refuse(
          `"${q}" was asked already in message ${waiting.message} ("${waiting.text}") and the customer has not answered it: never ask it again as if it were new; if it still matters most, say it is a reminder ("Just checking, ..."), otherwise ask something else`,
        );
    }
    const asked = c.thread.filter((m) => m.from === 'agent').flatMap((m) => jobDetailAsks(m.text));
    const repeat = jobAsks.find(
      (q) =>
        !open.some((o) => sameAsk(q, o.text, String(c.brief.fields.job_type?.value ?? ''))) &&
        asked.some((a) => sameAsk(q, a, String(c.brief.fields.job_type?.value ?? ''))),
    );
    if (repeat)
      return refuse(
        `"${repeat}" was asked already: read the customer's answer on the thread and record it with update_brief as they said it, or as "${NOT_KNOWN}" when they could not say for sure ("think it's chipboard"); never ask it again`,
      );
    if (c.state === 'chat_scoping' && ctx.trigger !== 'scoped' && open.length && RE_QUOTE_PROMISE.test(text))
      return refuse(
        `the quote cannot follow yet: the customer has not answered ${listed(open)}. Ask the one that matters most, as a reminder, instead of saying the quote will follow; if their messages answer it, mark it with update_brief settled_questions first`,
      );
    // The quote is promised only on the turn the case moved to ready: a move the gate refused, or a
    // reply staged before the move, leaves the customer waiting on a quote that never comes (the
    // sweep's s013). Where nobody can be offered the job, Ben comes back to them instead (s048).
    const readied = ctx.effects.some((e) => e.kind === 'transition' && e.to === 'ready');
    if (c.state === 'chat_scoping' && ctx.trigger !== 'scoped' && !readied && RE_QUOTE_PROMISE.test(text)) {
      if (ctx.ports.gate?.(c.brief, c).pass)
        return refuse(
          'the quote is promised only once the case has moved to ready on this turn: call transition to ready first, then send this; if transition is refused, ask for what it says is missing instead of saying the quote will follow',
        );
    }
    // The price is promised only when nothing is open: the gate too, whatever the questions asked so far.
    const unscoped =
      c.state === 'chat_scoping' && ctx.trigger !== 'scoped' && RE_QUOTE_PROMISE.test(text) && !treeWorkOf(c)
        ? ctx.ports.gate?.(c.brief, c)
        : undefined;
    if (unscoped && !unscoped.pass)
      return refuse(
        `the quote cannot follow yet: the brief still needs ${missingWhy(c, unscoped.missing) || 'its category'}. Say you will price it once you have that, and ask for it, instead of saying the quote will follow`,
      );
    // A claim about the business stands only on an approved entry the reply cites (rulings 140, 267).
    // The honest no to work we don't take on (ruling 271: "A full re-roof isn't something we take on")
    // is said on a turn that turns the case away or notes the work for Ben; the rest is still checked.
    const declining = ctx.effects.some(
      (e) =>
        (e.kind === 'escalate' && e.target === 'ben') ||
        e.kind === 'flag_human' ||
        (e.kind === 'transition' && e.to === 'not_serviceable'),
    );
    const claim = safety
      ? null
      : sentencesOf(declining ? unapproved.replace(RE_HONEST_DECLINE, ' ') : unapproved)
          .filter(
            (sentence) =>
              !/^we (?:don't|do not|can't|cannot) (?:do|take on|carry out) (?:gas work|asbestos(?: work| removal)?|electrical installation(?: work)?|regulated work|structural work|outside-home work|work outside (?:the|a) home)[.!]?$/i.test(
                sentence.trim(),
              ),
          )
          .map((sentence) => businessClaimIn(sentence, ctx.state.quotePence.length > 0))
          .find(Boolean);
    if (claim)
      return refuse(
        `"${claim}" is a claim about the business with no approved knowledge-base entry behind it: quote the approved words verbatim and put their entry key in square brackets straight after them (for example [kb:${known[0]?.key ?? 'services_scope'}]), or, when no entry says it, leave it out, say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved`,
      );
    // Payment terms are the business's to set: what the deposit is or covers, the split, when and
    // how it is paid. One stands only as a sentence of the approved entry the reply cites; the
    // deposit's figure is the quote's, read on this turn (the sweep's s024, 5 Nov 2026).
    const term = paymentTermsIn(unapproved);
    if (term) {
      const payment = known.find((entry) => entry.topic === 'payment')?.key;
      return refuse(
        `"${term}" is a claim about the business's payment terms with nothing approved behind it: say a deposit, a balance, or when or how payment is made only as a sentence of the approved ${payment ? `[kb:${payment}] ` : ''}entry, verbatim, with its key in square brackets straight after it, and any amounts only as the exact paymentSentence returned by read_quote on this turn; when neither says it, leave it out, say honestly "We don't want to tell you wrong on that one", never promise to come back, and flag_human with fact_not_approved`,
      );
    }
    const pricing = pricingTermsIn(unapproved);
    if (pricing) {
      const approved = known.find((entry) => entry.topic === 'pricing')?.key;
      return refuse(
        `"${pricing}" says how we price with nothing approved behind it: ${
          approved
            ? `say it only as a sentence of the approved [kb:${approved}] entry, verbatim, with its key in square brackets straight after it, and add no sentence of your own about pricing`
            : `leave it out, say honestly "We don't have that detail to hand.", add no sentence of your own about pricing, never promise to come back, and flag_human with fact_not_approved`
        }`,
      );
    }
    // The business's "we" (ruling 269), checked last so a reply hears its other faults first.
    // Their first name now and then, never in two replies in a row (the founder, 26 Nov 2026).
    const again = safety ? null : nameAgain(c, text);
    if (again)
      return refuse(
        `"${again}": your last reply called them by their name; leave it out of this one (now and then, never two replies in a row)`,
      );
    const singular = safety ? null : firstPersonSingular(text);
    if (singular)
      return refuse(
        `"${singular}": write for the business as "we" (ruling 269): we, us and our, never I, me or my`,
      );
    // The fixed sentence for a handyman's own price names them in the founder's words, so it alone passes.
    const handyman = safety
      ? null
      : (RE_THE_HANDYMAN.exec(
          withoutApprovedSentences(text, ctx.state.pricedBySentence ? [ctx.state.pricedBySentence] : []),
        )?.[0] ?? null);
    if (handyman)
      return refuse(`"${handyman}": say "we" for whoever does the work (ruling 269), never "the handyman"`);
    const unpriced = safety ? null : whoPricedRefusal(ctx, text);
    if (unpriced) return refuse(unpriced);
    // Phrasing is judged last, so a reply refused for it has met every other rule: it is staged all
    // the same, so a style check never holds a reply, and is refused once a turn for a better one.
    // The quote link sent again unasked on a line of its own is phrasing too: it is on their screen
    // already, so the reply is staged without that line.
    const phrasing =
      safety || ctx.state.rephrase
        ? null
        : (saidOnceAlready(
            c.thread,
            text,
            cited.map((key) => known.find((entry) => entry.key === key)!.words),
          ) ??
          repeatedPhrasing(c.thread, text, [
            ...approvedWords,
            ...(approvedPaymentSentence ? [approvedPaymentSentence] : []),
            ...(ctx.state.quotePageSentences ?? []),
            ...(ctx.state.heldUntilSentence ? [ctx.state.heldUntilSentence] : []),
            ...(ctx.state.pricedBySentence ? [ctx.state.pricedBySentence] : []),
            ...bubblesOf(text).filter((bubble) => isCallInvitation(bubble)),
          ]));
    // The price-on-its-way reply of an unnamed customer asks the name (the captain's answer on HAO-656's
    // review, F9). The step line asks for it, but a model can still send the reply without it, so that
    // is nudged once like phrasing: the reply is staged and goes as it is unless replaced, so the
    // quote never waits for the name.
    const nameMissing =
      safety || ctx.state.rephrase || phrasing
        ? null
        : nameAskDue(c) &&
            briefHasPostcode(c) &&
            ctx.effects.some((e) => e.kind === 'transition' && e.to === 'ready') &&
            !scoped.some((q) => asksForName(q))
          ? 'the reply that says their price is on its way is missing one short question for the first name to put the quote under (for example "What name should we put it under?")'
          : null;
    const link = ctx.state.quoteLink ?? null;
    const linkAgain =
      !safety && !ctx.state.rephrase && !phrasing && link !== null && linkSentAgain(c, link, text);
    const linkRefusal =
      'their quote link is in one of your last two messages and they did not ask for it, so it gets no line or bubble of its own: say where it is in words ("on your quote link") and leave that line out';
    const toStage = linkAgain ? withoutLink(text, link) : text;
    if (!toStage) return refuse(linkRefusal);
    const repeated = phrasing ?? (linkAgain ? linkRefusal : null) ?? nameMissing;
    if (!staged) ctx.state.refusedWordsStaged = false;
    ctx.state.reply = { text: toStage, template: null };
    ctx.state.cited = cited;
    const at = ctx.effects.findIndex((e) => e.kind === 'reply');
    if (at === -1) ctx.effects.push({ kind: 'reply', text: toStage, template: null });
    else ctx.effects[at] = { kind: 'reply', text: toStage, template: null };
    if (replacing) ctx.state.rephrase = 'closed';
    if (repeated) {
      ctx.state.rephrase = 'asked';
      ctx.state.refusedWordsStaged = true;
      return refuse(
        `${repeated}: it is staged ${linkAgain ? 'without that line and goes so' : 'and goes as it is'} unless you replace it. Send the whole reply again in one send_message in your next round, ${repeated === nameMissing ? 'with that question added' : 'saying the same things in fresh words'}`,
      );
    }
    return ok({ staged: 'reply', bubbles: bubblesOf(text).length, questions: questions.length });
  }
};

const transition: LeadToolDef<{ to_stage: (typeof LEAD_STATES)[number] }> = {
  name: 'transition',
  description:
    'Move the case on: to ready once the brief has everything the category needs (the gate decides), or to not_serviceable for work the business does not do: decline it kindly in your reply, and the case closes unless something on it is already Ben’s. Every other move is a person’s or a payment’s.',
  input: z.strictObject({ to_stage: z.enum(LEAD_STATES) }),
  async run(args, ctx) {
    const c = ctx.leadCase;
    if (LEAD_TRANSITION_AUTONOMY[args.to_stage] === 'never')
      return refuse(`a case moves to ${args.to_stage} by a person or a payment, never by the agent`);
    // Closing as not serviceable is on the ladder; moving a scoped case to ready is not.
    const autonomy =
      args.to_stage === 'not_serviceable'
        ? await ladderLevel(ctx, 'transition.not_serviceable')
        : LEAD_TRANSITION_AUTONOMY[args.to_stage];
    if (autonomy === 'never')
      return atNever('transition.not_serviceable', 'flag_human so Ben knows we may not do this work');
    if (c.state === args.to_stage) return refuse(`the case is already ${args.to_stage}`);
    // Moved on this turn already: the move stands and is not made twice (the sweep, 27 Oct 2026: s004).
    if (args.to_stage === 'ready' && ctx.effects.some((e) => e.kind === 'transition' && e.to === 'ready'))
      return ok({ moved: 'ready', note: 'the case was moved to ready on this turn already' });
    const from =
      c.jobStage ??
      (
        {
          chat_scoping: 'chat_scoping',
          ready: 'scoping',
          quoted: 'quoted',
          booked: 'scheduled',
          post_job: 'done',
          not_serviceable: 'not_serviceable',
          landlord: 'enquiry',
        } as const
      )[c.state];
    const to = args.to_stage === 'ready' ? 'scoping' : 'not_serviceable';
    const move = jobTransition({ stage: from }, to, 'agent:lead', `case:${c.caseId}`);
    if (!move.ok && !(move.reason === 'same_stage' && args.to_stage === 'ready')) return refuse(move.message);
    if (args.to_stage === 'ready') {
      const postcode = c.brief.fields.postcode?.value ?? c.brief.fields.location?.value ?? c.location;
      if (typeof postcode === 'string' && ctx.ports.serviceArea && !(await ctx.ports.serviceArea(postcode))) {
        await turnAwayOutOfArea(ctx);
        ctx.state.outOfAreaLine = (await ctx.ports.outOfAreaLine?.(postcode)) ?? undefined;
        reconcileOutOfAreaReply(ctx);
        return ok({ proposed: 'not_serviceable', note: outOfAreaNote(ctx.state.outOfAreaLine) });
      }
      // A staged answer to their question, or a closing line, asks nothing about the job (s006).
      if (ctx.state.reply && jobDetailAsks(ctx.state.reply.text).length)
        return refuse(
          'the reply this turn still asks the customer something: the case is not ready while a question is open',
        );
      const open = ctx.trigger === 'scoped' ? [] : unansweredQuestions(c);
      if (open.some((q) => questionRequiredForReady(c, q)))
        return refuse(
          `ready still needs an answer to ${listed(open.filter((q) => questionRequiredForReady(c, q)))}: no postcode or other required answer: never let go or settle it without an answer; remind them of that question on its own`,
        );
      if (open.length)
        return refuse(
          c.questionsAsked >= caseQuestionBudget(c, ctx.config)
            ? `the customer has not answered ${listed(open)}, and the question budget is spent, so it is let go, never asked again: record what their messages say of it, or its detail as "${NOT_KNOWN}" at confidence 0.9 from the customer's latest message, and mark it with update_brief settled_questions; then move to ready`
            : `the customer has not answered ${listed(open)}: the case is not ready while a question is open. If their messages answer it or make it moot, mark it with update_brief settled_questions; otherwise ask it as a reminder`,
        );
      // Tree work is priced by hand by the tree team, who need the whole tree in photos and the way in
      // before Ben prices it (rule K9). The price card has no tree category, so its gate is not asked:
      // the case needs the tree's photos, its way in, the job and the postcode, and the safety and
      // service-area checks above and in the turn still run.
      const tree = treeWorkOf(c);
      if (tree) {
        const needs = [
          ...(tree.photographed ? [] : ['photos of the whole tree']),
          ...(c.brief.notes?.tree_access ? [] : ['how the tree is reached']),
        ];
        if (needs.length)
          return refuse(
            `tree work is not ready yet: our tree team still needs ${needs.join(' and ')}. Ask for it, one question, unless their messages give it: photos of the whole tree, from the base to the top, with something nearby for scale, and whether there is a gate, side passage or other way in for the team and their equipment. Record the way in with update_brief as a typed note with the fact tree_access ("not known" when they cannot say). Promise no price and no time.`,
          );
      }
      if (!tree) {
        if (!ctx.ports.gate) return refuse('the gate is not wired: the case stays in scoping');
        const gate = ctx.ports.gate(c.brief, c);
        if (!gate.pass)
          return refuse(
            `the gate does not pass yet: missing ${missingWhy(c, gate.missing) || 'fields'}${
              questionAfterPostcode(c)?.answered
                ? `. Your one question after the postcode is answered (ruling 268): record each of those the thread does not give as "${NOT_KNOWN}" with update_brief, at confidence 0.9 from the customer's latest message, then move to ready`
                : c.questionsAsked >= caseQuestionBudget(c, ctx.config)
                  ? !briefHasPostcode(c)
                    ? `. The question budget is spent, but the postcode is still required: record missing job details as "${NOT_KNOWN}" with update_brief, then ask for the postcode on its own; if already asked, remind them ("Just checking, what's the postcode for the job?"), never settle it without an answer`
                    : `. The question budget is spent: record each of those the thread does not give as "${NOT_KNOWN}" with update_brief, at confidence 0.9 from the customer's latest message, for the handyman to check on arrival, then move to ready; never hand it to Ben for that`
                  : c.brief.reopened?.fields.length
                    ? `. Those are the quoter's questions: ask the one that matters most, once; one the customer has already said they cannot tell, record as "${NOT_KNOWN}" with update_brief for the handyman to check on arrival, then move to ready; never hand it to Ben for that`
                    : `. If your reading of the latest customer message is an explicit inability to answer after an earlier question, cite that latest message and record the missing field as "${NOT_KNOWN}" with update_brief for the handyman to check on arrival, then move to ready`
            }`,
          );
      }
      const words = (value: unknown) => typeof value === 'string' && value.trim() !== '';
      const missing = [
        ...(!tree && !words(c.brief.fields.job_type?.value) && !words(c.jobType) ? ['job type'] : []),
        ...(!words(c.brief.fields.postcode?.value) &&
        !words(c.brief.fields.location?.value) &&
        !words(c.location)
          ? ['location/postcode']
          : []),
      ];
      if (missing.length) return refuse(`ready needs ${missing.join(' and ')}`);
      // The quote is not drafted without a postcode; it is asked last, once scoping is done (ruling 264).
      if (!briefHasPostcode(c))
        return refuse(
          'no postcode on the brief: ask for the postcode now, unless they gave it already, then record it with update_brief',
        );
    }
    ctx.effects.push({ kind: 'transition', to: args.to_stage, autonomy });
    return ok(
      autonomy === 'approve'
        ? {
            proposed: args.to_stage,
            note: 'the case closes by rule, or with Ben when something on it needs a person; tell the customer kindly',
          }
        : { moved: args.to_stage },
    );
  },
};

const TREE_SUBJECT =
  /\b(?:trees?|conifers?|leylandii|oaks?|ash(?:es)?|sycamores?|willows?|birch(?:es)?|poplars?|beech(?:es)?|elms?|limes?|cedars?|pines?|firs?|chestnuts?|stumps?|hedges?)\b/gi;
const TREE_PLACE_BEFORE =
  /\b(?:by|near|next\s+to|beside|behind|beyond|under|against|past|from|over|overhanging|touching|opposite|in\s+front\s+of)\s+(?:(?:the|a|an|this|that|my|our)\s+)?(?:[\w-]+\s+){0,2}$/i;
/** A tree named as what a part belongs to: "the stump of an old tree" is the stump. */
const TREE_PART_OF =
  /\b(?:stumps?|trunks?|branch(?:es)?|tops?|bases?|canopy|crown|leaves)\s+of\s+(?:(?:the|a|an|this|that|my|our)\s+)?(?:[\w-]+\s+){0,2}$/i;
/** The same for a request: the stump of an old tree is the stump, but "the trunk of my oak" or "its branches" is work on the oak. */
const TREE_STRUCTURE_OF = /\b(?:stumps?)\s+of\s+(?:(?:the|a|an|this|that|my|our)\s+)?(?:[\w-]+\s+){0,2}$/i;
const TREE_PART_ONLY = new RegExp(
  [
    '\\bclose[-\\s]?up\\b',
    '\\bonly\\b',
    '\\b(?:part|section|half)\\s+of\\b',
    '\\b(?:top|bottom|base|lower|upper)\\s+(?:of|part|half|section|trunk|branches)\\b',
    '\\bpartial\\w*|\\bcropped\\b|\\bcut\\s+off\\b',
    '\\b(?:outside|out\\s+of|beyond|missing\\s+from)\\s+(?:the\\s+)?(?:frame|picture|photo|shot|image)\\b',
    "\\b(?:canopy|crown|top|trunk|base|bottom|stump|branches)\\b[^.;,]{0,25}\\b(?:not|isn'?t|aren'?t|outside|out\\s+of|cut|cropped|missing|hidden|obscured|beyond)\\b",
    '\\b(?:no|without)\\s+(?:the\\s+)?(?:trunk|base|bottom|top|canopy|crown)\\b',
  ].join('|'),
  'i',
);

/** What a description says when it shows the subject whole: naming a tree is not enough ("an oak trunk and some branches"). */
const TREE_WHOLE_CUE =
  /\b(?:whole|entire|full|complete|all\s+of)\b|\bin\s+full\b|\b(?:base|roots?|ground|bottom)\s+(?:to|up\s+to|through\s+to)\s+(?:the\s+)?(?:top|crown|canopy|tip)\b/i;

/** A tree named in passing: "a tree in the background". */
const TREE_INCIDENTAL = /\b(?:in\s+the\s+)?(?:background|distance|foreground)\b|\bbehind\b|\bbeyond\b/i;
/** A stump named as a lead-in to something else ("a view of the shed and a stump"). */
const TREE_NOT_SUBJECT_LEAD =
  /\b(?:shed|fence|garage|house|wall|patio|lawn|gate|car|tap|sink|roof|window|door)\b/i;
/** Another thing the cue's own clause is about: "a full view of the shed, with a tree". */
const TREE_OTHER_SUBJECT = TREE_NOT_SUBJECT_LEAD;

type TreeKind = 'tree' | 'stump' | 'hedge';

const kindOf = (noun: string): TreeKind =>
  /^stumps?$/i.test(noun) ? 'stump' : /^hedges?$/i.test(noun) ? 'hedge' : 'tree';

/** What the customer asked work on: a tree, its stump, a hedge. Words naming none of them leave the choice open. */
function treeKindsAsked(texts: readonly string[]): ReadonlySet<TreeKind> {
  const asked = new Set<TreeKind>();
  for (const text of texts)
    for (const m of text.matchAll(TREE_SUBJECT)) {
      // The work is on what is named, not on what it stands beside: "remove the oak by the hedge" is the oak.
      const before = text.slice(0, m.index ?? 0);
      if (!TREE_PLACE_BEFORE.test(before) && !TREE_STRUCTURE_OF.test(before)) asked.add(kindOf(m[0]));
    }
  return asked.size ? asked : new Set<TreeKind>(['tree', 'stump', 'hedge']);
}

/**
 * Whether a photo's description shows what was asked about whole, whether tree, stump or hedge: it names that
 * subject with a cue that it is all in the picture, not a place beside it ("a fence by the oak"), not a part
 * of it ("the top of the tree, trunk not visible", "from the base up to the first branches") and not another
 * subject's whole (a hedge for an oak, a shed with a tree behind it).
 */
export function showsWholeTree(
  description: string,
  asked: ReadonlySet<TreeKind> = new Set<TreeKind>(['tree', 'stump', 'hedge']),
): boolean {
  if (TREE_PART_ONLY.test(description)) return false;
  for (const m of description.matchAll(TREE_SUBJECT)) {
    if (!asked.has(kindOf(m[0]))) continue;
    const at = m.index ?? 0;
    if (TREE_PLACE_BEFORE.test(description.slice(0, at)) || TREE_PART_OF.test(description.slice(0, at)))
      continue;
    const after = description.slice(at + m[0].length).split(/[.;,]/)[0] ?? '';
    // A tree only in the background or distance is not the subject, whatever else the picture shows whole.
    if (TREE_INCIDENTAL.test(after.slice(0, 40))) continue;
    // The cue must sit in the same clause as the subject it vouches for: "a full view of the shed, with a tree" is the shed.
    const before = (description.slice(0, at).split(/[.;,]/).pop() ?? '').slice(-40);
    if (TREE_WHOLE_CUE.test(before + m[0] + after.slice(0, 40)) && !TREE_OTHER_SUBJECT.test(before))
      return true;
  }
  return false;
}

/**
 * Tree work asked on this case (rule K9), and whether the customer has sent a picture of it. Only a
 * picture the describer showed as the whole tree (or stump, or hedge) counts: a photo of the leak they
 * sent earlier, a fence beside the tree, a part of it or one not yet described is not, so the desk asks.
 */
function treeWorkOf(c: LeadCase): { photographed: boolean } | null {
  const customer = c.thread.filter((m) => m.from === 'customer');
  if (
    !treeWorkAsked(
      customer.map((m) => m.text),
      [String(c.brief.fields.job_type?.value ?? ''), c.jobType ?? ''],
    )
  )
    return null;
  const asked = treeKindsAsked([
    ...customer.map((m) => m.text.replace(/^\s*tree work:\s*/i, '')),
    String(c.brief.fields.job_type?.value ?? ''),
    c.jobType ?? '',
  ]);
  return {
    photographed: customer.some((m) =>
      m.media.some((pic) => pic.description !== null && showsWholeTree(pic.description, asked)),
    ),
  };
}

const readQuote: LeadToolDef<{ quote_ref: string | null }> = {
  name: 'read_quote',
  description:
    "Read the case's own quote: its lines, each with the customer's own answer on it (accepted, declined or unanswered), and link, plus paymentSentence, the only sentence you may send with total, deposit, balance or split amounts (once they have paid, what they were charged, have paid and have left to pay). A line price may be stated only for its matching line on this quote. Quote paymentSentence verbatim without editing it. Other deposit, balance or split wording needs a whole sentence of a cited approved entry. It returns page, what their quote page shows (instant, guide or full, its date options, the pay-in-full saving), and pageSentences, the page's own sentences about its dates, guarantee, fixed price, and pay-in-full saving: say what their page offers only in those sentences, verbatim, and never name an option the page does not show. When they ask who or what priced the quote it also returns pricedBySentence, the only words that may answer that (null when the quote does not say). Only once the contact is proven, and only this case's quote.",
  input: z.strictObject({ quote_ref: z.string().nullable() }),
  precondition: 'contact_identity',
  async run(args, ctx) {
    ctx.state.quotePaymentSentence = null;
    ctx.state.quoteLines = [];
    ctx.state.quotePageSentences = [];
    ctx.state.heldUntilSentence = null;
    ctx.state.pricedBySentence = null;
    const repairs = ctx.leadCase.landlordRepairs ?? [];
    const repair =
      repairs.find((r) => r.quoteRef === args.quote_ref) ??
      (repairs.length === 1 && !args.quote_ref && !ctx.leadCase.quote ? repairs[0] : undefined);
    const quote: LeadQuoteRef | null | undefined = repair
      ? { ref: repair.quoteRef, status: 'sent', ...(repair.link ? { link: repair.link } : {}) }
      : ctx.leadCase.quote;
    if (!quote) return refuse('this case has no quote');
    if (args.quote_ref && args.quote_ref !== quote.ref)
      return refuse('only the case’s own quote is read back; another quote is never discussed');
    if (!ctx.ports.readQuote) return refuse('no quote reader is configured');
    // A quote being re-priced, or one a person is checking a change to, is hidden from the customer's
    // own page: its link will not let them book and its figures may not stand, so neither is read back.
    if (!linkIsUsable(quote)) {
      ctx.state.quotePence = [];
      ctx.state.quoteLink = null;
      // In the landlord's chat the change was their tenant's: "they" would be the landlord.
      const asked = repair ? 'a change their tenant asked for' : 'a change they asked for';
      return ok({
        ref: quote.ref,
        status: quote.status,
        link: null,
        linkState: quote.link,
        note: ctx.leadCase.tenantRepair
          ? 'the work is being re-priced for a change they asked for: the new price goes to their landlord, never to them. Give no figure or link, and promise no time'
          : quote.link === 'repricing'
            ? `the quote is being re-priced for ${asked}: its link will not let them book yet, so do not send it or any figure. Say we are re-pricing it and the new price will be sent to them here`
            : `one of us is checking ${asked} before the price is confirmed: the link shows the quote as being updated and will not let them book, so do not send it, any figure, or tell them to try it again. Say one of us is checking it and we will message them here once it is done; promise no time`,
      });
    }
    const summary = await ctx.ports.readQuote(quote.ref);
    if (!summary) return refuse('the quote could not be read; flag it for Ben');
    if (summary.status === 'draft') return refuse('an unapproved draft cannot be read back; flag it for Ben');
    ctx.state.quoteLines = summary.lines.map(({ label, pence }) => ({ label, pence }));
    // The version's total and deposit are for every line as it was sent. Once the customer has left
    // a line out, or has paid, they are no longer what they pay, so neither figure is handed over or
    // may be said; once they have paid, what they were charged is.
    const { paid } = summary;
    const leftOut = summary.lines.some((l) => l.status === 'declined');
    const versionFigures = !paid && !leftOut;
    ctx.state.quotePence = [];
    ctx.state.quotePence.push(
      ...summary.lines.map((l) => l.pence),
      ...(paid ? [paid.totalPence, paid.paidPence, paid.balancePence] : []),
      ...(versionFigures ? [summary.totalPence] : []),
      ...(versionFigures && summary.depositPence !== null ? [summary.depositPence] : []),
    );
    const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
    // "Paid", never "deposit": a customer who paid in full and then added an option has a balance too.
    const paymentSentence = paid
      ? paid.balancePence > 0
        ? `Your total is ${pounds(paid.totalPence)}: you have paid ${pounds(paid.paidPence)}, and the balance of ${pounds(paid.balancePence)} is left to pay.`
        : `Your total is ${pounds(paid.totalPence)}, which you have paid in full.`
      : !versionFigures || summary.depositPence === null
        ? null
        : `Your quote total is ${pounds(summary.totalPence)}, with a deposit of ${pounds(summary.depositPence)} and a balance of ${pounds(summary.totalPence - summary.depositPence)}.`;
    ctx.state.quotePaymentSentence = paymentSentence;
    // What her own page shows, in sentences written here from its facts (./quote-page.ts): the only
    // words a reply may use for the page's dates, guarantee, fixed price and saving.
    const pageSentences = summary.page ? quotePageSentences(summary.page) : null;
    ctx.state.quotePageSentences = pageSentences ? pageSentenceList(pageSentences) : [];
    const heldSentence = summary.heldUntil && !summary.expired ? heldUntilSentence(summary.heldUntil) : null;
    ctx.state.heldUntilSentence = heldSentence;
    const heldNote = heldSentence
      ? ' When they want time to think, say they can take it and send heldUntilSentence word for word: never say "take your time" or "no rush" without that date.'
      : '';
    ctx.state.quotePageStart = summary.page ? pageStartDay(summary.page) : null;
    const pageNote = summary.page
      ? summary.page.kind === 'instant'
        ? summary.page.firstDay
          ? (pageSentences?.flexible
              ? " Their page is Handy's fixed price: when it is done is only what pageSentences.dates and pageSentences.flexible say, with no Flex dates. Its savings are Let us pick and paying in full (pageSentences.payInFull): only when they ask for something cheaper or say any day suits, send pageSentences.flexible word for word, and name no day for it."
              : " Their page is Handy's fixed price: when it is done is only what pageSentences.dates says, with no day of their own to pick and no Flex or Relax dates; the only saving on it is paying in full (pageSentences.payInFull).") +
            (pageSentences?.priority
              ? ' Their page also offers Priority: only when they asked for sooner or said it is urgent, send pageSentences.priority word for word, and name no day for it.'
              : '') +
            // The quote message named the earliest start already (scenario 204's live run on main, 6
            // Dec 2026: "am I booked in?" got it again as a bubble of its own beside the link).
            ' Send pageSentences.dates only when they ask when it can be done, inside the bubble that answers them; asked whether they are booked, say how booking works without it.'
          : pageSentences?.priority || pageSentences?.today
            ? // Its only days are Priority's (exception 12e9e3d0, 9 Dec 2026): the page books them, so
              // Ben has no day to find unless they turn that down.
              " Their page is Handy's fixed price with no day to pick just now, only at Priority's price: when it is done is only what pageSentences.dates says. When they ask when it can be done, say it is urgent or want to book, send pageSentences.dates word for word and name no day for it: they book it on their link, with no day for Ben to find." +
              (pageSentences.flexible
                ? ' Its savings are Let us pick and paying in full (pageSentences.payInFull): only when they ask for something cheaper or say any day suits, send pageSentences.flexible word for word, and name no day for it.'
                : ' It has no Flex or Relax dates; the only saving on it is paying in full (pageSentences.payInFull).') +
              ' Only when they say none of that suits them, flag_human with customer_request so Ben finds them another day, and promise no day or time.'
            : " Their page is Handy's fixed price with no dates to book online yet (pageSentences.dates): name no day, date or time frame, and when they want to book, flag_human with customer_request so Ben finds them a day. It has no Flex or Relax dates; the only saving on it is paying in full (pageSentences.payInFull)."
        : summary.page.kind === 'guide'
          ? " Their page is Handy's guide, with no price to book: name no date option and no saving."
          : summary.page.dateOptions.some((t) => t === 'flex' || t === 'relax')
            ? ' Their page offers the date options named in pageSentences.dates and nothing else.'
            : ' Their page has its own dates and no Flex or Relax option: never name either.'
      : ' What their page offers was not read: name no date option and no saving.';
    ctx.state.quoteLink = summary.link;
    // Who priced it is handed over only when they ask: the chat says AI to nobody who has not.
    const { pricedBy, ...read } = summary;
    // Blanked before any branch returns: the expired and no-day reads return ahead of the left-out one,
    // and would otherwise hand over a total and deposit that still count the line left out, or that a
    // customer who has paid was not charged.
    const shown = versionFigures ? read : { ...read, totalPence: null, depositPence: null };
    // Once they have paid for the lines they kept, paymentSentence states that total, so the note that
    // there is none to state is for an unpaid quote only.
    const leftOutNote =
      leftOut && !paid
        ? ' The customer left out the lines marked declined, so there is no total, deposit or balance to state here: say which lines they kept and which they left out, and a line price only for its own line.'
        : '';
    // An expired link offers nothing to pay until it is refreshed, so only a live one is said to show it.
    const leftOutLinkNote = leftOutNote ? `${leftOutNote} Say their link shows what there is to pay.` : '';
    const asked = whoPricedAsked(ctx.leadCase);
    const pricedBySentence = asked && pricedBy ? WHO_PRICED_SENTENCE[pricedBy] : null;
    ctx.state.pricedBySentence = pricedBySentence;
    const priced = asked ? { pricedBySentence } : {};
    const pendingNote = quote.updatePending
      ? ' The work they added is not on this quote until they say yes to updating it: this link shows the quote without it, so send it only if they ask for it, and never say the price stands.'
      : '';
    const paidNote = paid
      ? ' They have paid for this quote: paymentSentence says what they were charged, have paid and have left to pay.'
      : '';
    const pricedNote =
      paidNote +
      pendingNote +
      (!asked
        ? ''
        : pricedBySentence
          ? ' They ask who or what priced it: send pricedBySentence word for word, add no words of your own about who or what priced it, and hand nothing over for it.'
          : " They ask who or what priced it and this quote does not say: say honestly we don't have that detail to hand, never say that AI, a computer or a person priced it or looked at it, and flag_human with fact_not_approved.");
    // An expired quote the customer can refresh on its own link needs nobody (golden 145, ruling 274).
    if (summary.expired)
      return ok({
        ...shown,
        ...priced,
        paymentSentence,
        ...(pageSentences ? { pageSentences } : {}),
        picker: undefined,
        note: `${
          summary.expired.canRefresh
            ? 'the quote has expired: the link shows a button that gives them a fresh quote, which they can then book; tell them to tap it and send the link; this needs nothing from Ben'
            : 'the quote has expired and has already been refreshed once: say we will sort a fresh one and flag it for Ben to reissue'
        }.${leftOutNote}${pricedNote}`,
      });
    if (summary.picker === 'no_days')
      return ok({
        ...shown,
        ...priced,
        paymentSentence,
        ...(pageSentences ? { pageSentences } : {}),
        note: `the day picker on their quote link has no free day showing: if they ask when, say plainly we haven't got a day showing on the link for them yet and that we'll message them when one opens, and name no day, date or time frame (not even a usual lead time); this alone needs nothing from Ben.${leftOutLinkNote}${pricedNote}`,
      });
    if (leftOut && !paid)
      return ok({
        ...shown,
        ...priced,
        paymentSentence,
        ...(pageSentences ? { pageSentences } : {}),
        note: `${leftOutLinkNote}${pageNote}${heldNote}${pricedNote}`.trim(),
      });
    return ok({
      ...shown,
      ...priced,
      paymentSentence,
      ...(pageSentences ? { pageSentences } : {}),
      ...(heldSentence ? { heldUntilSentence: heldSentence } : {}),
      note: `${pageNote}${heldNote}${pricedNote}`.trim(),
    });
  },
};

const readCaseNotes: LeadToolDef<Record<string, never>> = {
  name: 'read_case_notes',
  description: 'Read the notes a person left on this case. Only once the contact is proven.',
  input: z.strictObject({}),
  precondition: 'contact_identity',
  async run(_args, ctx) {
    if (!ctx.ports.readCaseNotes) return refuse('no case notes reader is configured');
    const notes = await ctx.ports.readCaseNotes(ctx.leadCase.caseId);
    return ok({ notes: notes.filter((n) => !RE_CONTACT_DETAIL.test(n)) });
  },
};

const recordResponse: LeadToolDef<{ line_ids: string[]; response: 'accept' | 'decline' | 'question' }> = {
  name: 'record_response',
  description:
    'Record what the customer said in chat about lines of their sent quote. This does not accept anything: acceptance and the deposit happen on the quote page.',
  input: z.strictObject({
    line_ids: z.array(z.string()),
    response: z.enum(['accept', 'decline', 'question']),
  }),
  run(args, ctx) {
    const quote = ctx.leadCase.quote;
    if (!quote || quote.status === 'draft')
      return refuse('there is no sent quote on this case to respond to');
    if (!args.line_ids.length) return refuse('name the lines the customer spoke about');
    ctx.effects.push({
      kind: 'record_response',
      quoteRef: quote.ref,
      lineIds: args.line_ids,
      response: args.response,
    });
    return ok({
      recorded: args.response,
      note: 'point the customer to their quote link to accept or decline',
    });
  },
};

const proposeSlots: LeadToolDef<{ within: 'this_week' | 'next_week' | 'two_weeks' }> = {
  name: 'propose_slots',
  description:
    'The days the diary has room on for this job. The only source of a day you may name to the customer. A day marked evening: true has the evening, 6pm to 9pm, free too; daytime: false means only the evening.',
  input: z.strictObject({ within: z.enum(['this_week', 'next_week', 'two_weeks']) }),
  async run(args, ctx) {
    if (!ctx.ports.proposeSlots)
      return refuse('there is no diary for this case yet: the date is chosen on the quote page');
    const slots = await ctx.ports.proposeSlots({ jobId: ctx.leadCase.jobId, within: args.within });
    ctx.state.slots.push(...slots);
    // A day is said as people say it ("Saturday 31 October"), never as the diary's 2026-10-31 (golden conversation 143).
    return ok({
      slots: slots.map((slot) => ({
        ...slot,
        say_as: new Date(`${slot.date}T12:00:00Z`).toLocaleDateString('en-GB', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          timeZone: 'UTC',
        }),
      })),
    });
  },
};

/** A note for a person that says nothing: "noop", "n/a", "placeholder". */
const RE_PLACEHOLDER_FLAG = /^(?:no-?op|none|n\/?a|nothing|null|ok|placeholder|tbc|todo|test|-+|\.+)$/i;
/** Whether a flag's or a hand-over's note, trimmed, is empty or a placeholder. */
const saysNothing = (note: string) => !note || RE_PLACEHOLDER_FLAG.test(note);
/** A flag note naming the desk's own next step with the customer, which is no question for Ben. */
const RE_OWN_NEXT_STEP =
  /\b(?:next (?:turn|message|reply)|(?:we|I)(?:['’]ll| will)? ask (?:for|them|the customer|again|next|after)|ask (?:for (?:the )?(?:postcode|address|photos?|videos?)|on the next|after the)|(?:postcode|address|photos?|videos?) (?:not yet|still not|not) (?:given|sent|known|provided))/i;

const FLAG_REASONS = [
  'question_for_ben',
  'fact_not_approved',
  'customer_request',
  'media_review',
  'new_job',
  'safety',
  'other',
] as const satisfies readonly FlagReason[];

const flagHuman: LeadToolDef<{ reason: FlagReason; note: string }> = {
  name: 'flag_human',
  description:
    'Note a side matter in Ben’s activity list without stopping the conversation: it holds nothing, nobody writes to the customer because of it, and your reply is still theirs. new_job opens a separate case for new work, once this job is done or from a landlord’s questions about their homes; fact_not_approved puts a business question the knowledge base cannot answer on the knowledge-gaps list; question_for_ben, customer_request, media_review, safety and other are notes. Note only what Ben should know, never your own next step (asking for the postcode, a photo, a video or a detail is your reply’s job).',
  input: z.strictObject({ reason: z.enum(FLAG_REASONS), note: z.string() }),
  run(args, ctx) {
    const note = args.note.trim().slice(0, 300);
    // A placeholder ("noop", "n/a") is no flag at all: it would put an empty note on Ben's desk.
    if (saysNothing(note)) return refuse('say in a few words what Ben should know, or flag nothing');
    const own = args.reason === 'fact_not_approved' ? null : ownToAnswer(ctx.leadCase);
    if (own && (args.reason === 'other' || args.reason === 'question_for_ben'))
      return refuse(OWN_TO_ANSWER[own]);
    // A note of our own next step is the reply's job, not Ben's (sweep s038: "Postcode not yet given; ask on next turn").
    if ((args.reason === 'other' || args.reason === 'question_for_ben') && RE_OWN_NEXT_STEP.test(note))
      return refuse(
        'flag only what Ben should know: asking the customer for the postcode, a photo, a video or a detail is your reply, so ask it there or later and flag nothing',
      );
    // A change to the work on her quote is ours (the founder, 26 Nov 2026): asked about once and
    // re-priced on her yes, with nothing on Ben's list unless the re-price cannot be done (a live run
    // of scenario 139, 6 Dec 2026, flagged "Awaiting their yes to update quote", first as other and
    // in a later run as customer_request). Refused once a turn, so a matter beside it that is Ben's to
    // decide, such as work we do not do (ruling 271), still goes.
    const change = ctx.leadCase.quote?.change;
    if (
      change &&
      (args.reason === 'other' || args.reason === 'question_for_ben' || args.reason === 'customer_request') &&
      !ctx.state.changeFlagRefused &&
      !ctx.state.addedWorkFlagInvited
    ) {
      ctx.state.changeFlagRefused = true;
      return refuse(
        `the change to their quote is ours, never Ben's: ${change === 'confirm' ? 'nothing is re-priced until they say yes, and their yes re-prices it, so answer them and ask once, in one line, whether to update their quote' : 'it was re-priced on this turn, so tell them where their price stands'}. Flag nothing for it; flag only something else Ben must decide, such as work we do not do (ruling 271)`,
      );
    }
    // Every job a customer lists is one visit and one quote, whatever the trade (the captain, 22 Oct 2026).
    // A landlord's account conversation is no job, so work they ask for there is a case of its own.
    if (args.reason === 'new_job' && !['post_job', 'landlord'].includes(ctx.leadCase.state))
      return refuse(
        ctx.leadCase.state === 'chat_scoping' || ctx.leadCase.state === 'ready'
          ? 'every job the customer lists stays on this case, one visit and one quote: add it to job_type with update_brief (several jobs separated by semicolons, category odd_jobs when they differ) and keep scoping'
          : 'more work on a quoted or booked job changes its scope, which Ben reviews: use flag_human with question_for_ben instead',
      );
    ctx.effects.push({ kind: 'flag_human', reason: args.reason, note });
    return ok(args.reason === 'new_job' ? { new_case: 'staged' } : { flagged: args.reason });
  },
};

/** The only matters that put a customer in front of Ben, as the owner chose them. */
const ESCALATION_REASONS = [
  'complaint',
  'legal',
  'refund',
  'abuse',
  'minor',
  'identity',
] as const satisfies readonly EscalationReason[];

const escalate: LeadToolDef<{
  target: (typeof ESCALATION_TARGETS)[number];
  reason: EscalationReason;
  note: string;
}> = {
  name: 'escalate',
  description:
    'Hand a matter to Ben, only for: complaint (our work has gone wrong), legal (a legal threat or legal question about us), refund (a refund asked for, or money that does not match what we hold), abuse, minor (a child), identity (someone may not be who they say). Nothing else goes to him: prices are the quote’s, everything else you answer, and flag_human notes what he should know.',
  input: z.strictObject({
    target: z.enum(ESCALATION_TARGETS),
    reason: z.enum(ESCALATION_REASONS),
    note: z.string(),
  }),
  async run(args, ctx) {
    // A complaint the desk put on Ben's desk already: the reply answers it warmly, nothing goes again.
    if (ctx.leadCase.complaintWithHandyman && args.reason === 'complaint')
      return refuse(
        'this complaint is with the handyman who did the job already, and Ben has been told: answer it warmly in your own words (sorry it has not been right, the handyman who did the job has it and will be in touch), promise no time or outcome, and hand nothing over again',
      );
    if (ctx.leadCase.complaintCarded && args.reason === 'complaint')
      return refuse(
        "this complaint is on Ben's desk already: answer it warmly in your own words (sorry it has not been right, we are looking into it properly), promise no time or outcome, and hand nothing over again",
      );
    const own = ownToAnswer(ctx.leadCase);
    // read_quote cannot run for an unproven contact, so only a person can say who priced their quote.
    const identityFirst =
      args.reason === 'identity' && !ctx.leadCase.identity.proven && whoPricedAsked(ctx.leadCase);
    if (own && !identityFirst && ['complaint', 'identity'].includes(args.reason))
      return refuse(OWN_TO_ANSWER[own]);
    if (!ctx.ports.escalate) return refuse('escalation dispatch is not configured');
    const note = args.note.trim().slice(0, 300);
    // A hand-over carries its reason: an empty or placeholder note holds a thread for a person who
    // is told nothing (the sweep's s024, 5 Nov 2026: "placeholder" held an ordinary enquiry for Ben).
    if (saysNothing(note))
      return refuse(
        'a hand-over needs its reason: say in a few words what happened and what the person must decide, or hand nothing over',
      );
    const dispatched = await ctx.ports.escalate({ ...args, note });
    if (!dispatched.ok) return refuse(dispatched.reason);
    ctx.effects.push({
      kind: 'escalate',
      target: args.target,
      reason: args.reason,
      note,
    });
    return ok({
      escalated: args.target,
      reason: args.reason,
      note: 'acknowledge the customer kindly; promise nothing',
    });
  },
};

/** What a tenant is told once a request that can wait is on their landlord's list. */
export const WISH_KEPT_LINE = "I've put that on your landlord's list.";

const sendHomesLink: LeadToolDef<{ tab: LandlordPageTab; property_id: string }> = {
  name: 'send_homes_link',
  description:
    "Send the landlord a fresh private link to their own page, as a message of its own to their phone after your reply. tab is the part they need: home, repairs, visits, plan, or papers for one home's papers, where property_id is that home's id and is otherwise an empty string. You never see or write the link: say in your reply that it follows in a separate message.",
  input: z.strictObject({ tab: z.enum(LANDLORD_PAGE_TABS), property_id: z.string() }),
  run(args, ctx) {
    const homes = ctx.leadCase.landlord?.homes;
    if (!homes) return refuse('only a landlord writing from their own number or address has a page to send');
    if (args.property_id && !homes.some((h) => h.propertyId === args.property_id))
      return refuse('property_id is the id of one of their homes, or an empty string');
    if (ctx.effects.some((e) => e.kind === 'homes_link'))
      return refuse('their link is already being sent after this reply');
    ctx.effects.push({ kind: 'homes_link', tab: args.tab, propertyId: args.property_id || null });
    return ok({ link: 'sent as its own message to their phone after your reply' });
  },
};

const HOME_ISSUE_KINDS_ASKED = ['sorted', 'wish', 'returned'] as const;

const recordHomeIssue: LeadToolDef<{
  issue: (typeof HOME_ISSUE_KINDS_ASKED)[number];
  title: string;
  evidence: number;
  property_id: string;
  sorted_number: number;
  alone: boolean;
}> = {
  name: 'record_home_issue',
  description:
    "Keep on the tenant's home what they said, only once they have said it: issue sorted when they tell you the safe fix you suggested worked, so no handyman is needed; issue wish when they ask for something that is not urgent and can wait; issue returned when they tell you a fix they said had worked has stopped working, which sends it to their landlord as a repair: sorted_number is the number of the issue in their home's sorted list that came back, and 0 for any other issue. property_id is the home's id when they rent more than one, otherwise an empty string. For sorted, alone is true only when it was the one thing they raised in this chat, so the chat's repair can close. evidence is the number of their message that says it. Never record a sorted issue they have not confirmed, an emergency, or something they have only been asked to try.",
  input: z.strictObject({
    issue: z.enum(HOME_ISSUE_KINDS_ASKED),
    title: z.string(),
    evidence: z.number().int().positive(),
    // Required, not optional: each optional parameter compiles as a union, and the lead's
    // grammar budget is already spent (grammar-budget.test.ts).
    property_id: z.string(),
    sorted_number: z.number().int().nonnegative(),
    alone: z.boolean(),
  }),
  precondition: 'contact_identity',
  run(args, ctx) {
    const homes = ctx.leadCase.homes ?? [];
    if (!homes.length) return refuse('only a tenant of a let home has issues kept on their home');
    const home = args.property_id ? homes.find((h) => h.propertyId === args.property_id) : homes[0];
    if (!home || (homes.length > 1 && !args.property_id))
      return refuse('they rent more than one home: name which with property_id, from their homes');
    const title = args.title.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!title || saysNothing(title) || RE_CONTACT_DETAIL.test(title))
      return refuse('say in a few words what the issue is, with no contact details');
    const said = ctx.leadCase.thread.find((m) => m.n === args.evidence);
    if (!said || said.from !== 'customer')
      return refuse('evidence must be the number of a message the tenant wrote');
    if (args.issue === 'sorted') {
      // Sorted is the tenant's word that our suggestion worked, so a suggestion has to come before it.
      const suggested = ctx.leadCase.thread.some((m) => m.from === 'agent' && m.n < said.n);
      if (!suggested)
        return refuse('nothing has been suggested to them yet: a fix is sorted only once they say it worked');
    }
    if (args.issue === 'returned') {
      const back = args.sorted_number ? home.sorted?.[args.sorted_number - 1] : undefined;
      if (!back)
        return refuse('say which of the sorted issues listed for their home came back, with sorted_number');
      if (!ctx.leadCase.jobId)
        return refuse('no repair is open on this chat yet: find out what has gone wrong first');
      ctx.effects.push({
        kind: 'home_issue',
        issue: 'returned',
        title,
        propertyId: home.propertyId,
        issueId: back.issueId,
      });
      return ok({
        kept: 'returned',
        note: 'say you are sorry it came back and that this chat is now their repair; no price is coming to them',
      });
    }
    ctx.effects.push({
      kind: 'home_issue',
      issue: args.issue,
      title,
      propertyId: home.propertyId,
      ...(args.issue === 'sorted' && args.alone ? { alone: true } : {}),
    });
    return ok(
      args.issue === 'wish'
        ? { kept: 'wish', say: WISH_KEPT_LINE, note: 'no price is coming to them; do not promise a day' }
        : { kept: 'sorted', note: 'say you are glad it worked, and ask them to tell you if it comes back' },
    );
  },
};

const QUOTE_NAME_WHOSE = ['mine', 'someone_elses'] as const;

/** What the customer is told when a name cannot go on the quote: the quote and its link stand as they are. */
const QUOTE_NAME_REFUSALS: Readonly<Record<string, string>> = {
  tenant_repair:
    "this repair's quote is their landlord's, so no name goes on it from here: say we have noted it and the landlord's link stands as it is",
  invoiced:
    'the invoice has already been issued with the name it carries, so it cannot change from here: say we have noted it and that Ben can look at it',
  not_a_name: 'that is not a name: ask what name to put on the quote',
  not_found: 'there is no job to put it on yet',
};

const setQuoteName: LeadToolDef<{
  name: string;
  whose: (typeof QUOTE_NAME_WHOSE)[number];
  organisation: boolean;
  evidence: number;
}> = {
  name: 'set_quote_name',
  description:
    "Change the name on the customer's quote, when they ask for it (to share it with the owner, a partner or a company). name is exactly as they typed it, evidence the number of their message that gives it. whose is mine when it is their own name (it replaces the name we hold for them) and someone_elses for anyone else's (it becomes the name the quote page greets and the invoice prints; we still talk to the customer, and their own name stays theirs). organisation is true for a company, false for a person. Never ask whose name it is: a name that is not theirs is someone else's. Say it is done only when this returns changed or kept, and point them to the same link they already have, in a sentence of your own: the link does not change.",
  input: z.strictObject({
    name: z.string(),
    whose: z.enum(QUOTE_NAME_WHOSE),
    organisation: z.boolean(),
    evidence: z.number().int().positive(),
  }),
  precondition: 'contact_identity',
  async run(args, ctx) {
    const name = knownName(args.name);
    if (!name || name.length > 120 || RE_CONTACT_DETAIL.test(name))
      return refuse('name: the name as the customer typed it, never a placeholder, a number or an address');
    const source = ctx.leadCase.thread.find((m) => m.n === args.evidence);
    if (!source || (source.from !== 'customer' && source.from !== 'call'))
      return refuse('evidence: cite a message the customer said or a call heard, never one of ours');
    if (!source.text.toLowerCase().includes(name.toLowerCase()))
      return refuse('name: the cited message must contain the name exactly as typed');
    if (!ctx.leadCase.quote || !ctx.leadCase.jobId)
      return refuse(
        'there is no quote yet: a name asked for before it is quoted is recorded with update_brief',
      );
    if (ctx.leadCase.tenantRepair) return refuse(QUOTE_NAME_REFUSALS.tenant_repair!);
    if (args.whose === 'mine') {
      ctx.effects.push({ kind: 'customer_name', name });
      return ok({
        kept: 'their own name',
        note: 'say it is done and point them to the same link they already have; the quote page greets by it',
      });
    }
    if (!ctx.ports.nameQuote) return refuse('no name can be put on a quote on this desk');
    const done = await ctx.ports.nameQuote({ name, organisation: args.organisation });
    if (!done.ok) return refuse(QUOTE_NAME_REFUSALS[done.reason] ?? QUOTE_NAME_REFUSALS.not_a_name!);
    return ok({
      changed: done.changed,
      note: 'say it is done and point them to the same link they already have, in a sentence of your own: it shows the new name now and needs no new link. We still write to them as before',
    });
  },
};

/** Every lead tool, by name. */
export const LEAD_TOOL_DEFS: Readonly<Record<LeadTool, LeadToolDef<never>>> = {
  update_brief: updateBrief,
  offer_call: offerCall,
  business_facts: businessFacts,
  check_area: checkArea,
  send_message: sendMessage,
  transition,
  read_quote: readQuote,
  read_case_notes: readCaseNotes,
  record_response: recordResponse,
  propose_slots: proposeSlots,
  flag_human: flagHuman,
  escalate,
  record_home_issue: recordHomeIssue,
  send_homes_link: sendHomesLink,
  set_quote_name: setQuoteName,
  ...LANDLORD_CHANGE_TOOLS,
} as unknown as Readonly<Record<LeadTool, LeadToolDef<never>>>;

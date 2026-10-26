import { invalidatedJobFields, jobFieldKey, listedJobs, OPEN_FIELD_VALUES } from '@handy-os/domain';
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
  GATE_TAXONOMY,
  ESCALATION_TARGETS,
  LEAD_STATES,
  LEAD_TRANSITION_AUTONOMY,
  launchAutonomy,
  type AutonomyLevel,
  type HouseRules,
  type LadderAction,
  type LeadTool,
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
  isQuestion,
  isSafetyLine,
  nextCallMorning,
  render,
  sentencesOf,
  withoutEmergencyNumbers,
  withoutImmediateAction,
} from '@handy-os/desk';
import {
  gate,
  questionBudgetOf,
  requiredFields,
  transition as jobTransition,
  type GateMissingField,
  type GateResult,
} from '@handy-os/domain';
import { z } from 'zod';
import { RE_JOB_LIST_QUESTION } from '../../quoting/job-list';
import { approvedFacts, citationsIn, FACT_TOPICS, withoutCitations } from './business-facts';
import {
  RE_QUOTE_PROMISE,
  RE_REMINDER,
  letGoQuestionsOf,
  openQuestionsOf,
  sameAsk,
  askParts,
  type OpenQuestion,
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
  LeadToolContext,
  LeadToolDef,
  ToolRun,
} from './types';

/**
 * What the case's own quote includes or covers: "the quote covers both jobs", "the tap is included".
 * Once read_quote has read that quote on the turn it is a fact of the quote, not of the business.
 */
const RE_QUOTE_CONTENT =
  /\b(?:is|isn'?t|is not|are|aren'?t|are not|be|was|were|comes?|come)\s+(?:all |already |not |also |usually |normally |typically |generally )?(?:included|covered|extra|additional|part of the (?:quote|price|job|cost)|in the (?:quote|price)|on top)\b|\b(?:price|quote|cost|figure|total|that|this|it|which)\s+(?:only |also |just )?(?:covers|includes|excludes|doesn'?t (?:cover|include)|does not (?:cover|include)|won'?t (?:cover|include)|will not (?:cover|include))\b/i;

const claimWords = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ');

/**
 * The first claim about the business a sentence makes, or null; with the quote read, what it covers
 * is the quote's. A claim an approved entry already makes in the same words stands, cited or not:
 * "we can supply" on the materials entry's "We can supply the materials" (the sweep, 26 Oct 2026).
 */
function businessClaimIn(
  sentence: string,
  quoteRead: boolean,
  approved: readonly string[] = [],
): string | null {
  for (const match of sentence.matchAll(new RegExp(RE_BUSINESS_CLAIM.source, 'gi'))) {
    if (approved.some((words) => claimWords(words).includes(claimWords(match[0])))) continue;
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

const ok = (result: unknown): ToolRun => ({ ok: true, result });
const refuse = (refused: string): ToolRun => ({ ok: false, refused });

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
/** Replies a day to one customer, nudges included, before a person is asked to look: 30, well past a scoping conversation (the captain, 26 Oct 2026). */
export const DAILY_REPLY_CAP = 30;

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

const RE_MAGNITUDE = /^\s*(?:million|billion|thousand|bn|m|k)(?![a-z])/i;

/** Every figure of money in a text as written, with its magnitude ("£2 million"), normalised. */
function figureExpressionsIn(text: string): string[] {
  return Array.from(text.matchAll(new RegExp(RE_FIGURE.source, 'gi'))).map((m) =>
    `${m[0]}${RE_MAGNITUDE.exec(text.slice(m.index + m[0].length))?.[0] ?? ''}`
      .toLowerCase()
      .replace(/\s+/g, ' '),
  );
}

/** A normalised figure expression as a pattern for it alone: "£2" never matches inside "£2 million". */
function figurePattern(figure: string): RegExp {
  return new RegExp(
    figure.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') +
      `(?![a-z0-9]|[.,]\\d)(?!${RE_MAGNITUDE.source.slice(1)})`,
    'i',
  );
}

/** The questions a reply asks, one per sentence that asks. */
export function questionsIn(text: string): string[] {
  return sentencesOf(text).filter(isQuestion).flatMap(askParts);
}

/** The call offers, in the business's "we" (ruling 269): never "Ben will call". */
const CALL_NOW_INVITATIONS = ['Fancy a quick call?', 'Shall we give you a ring now?'] as const;
const RE_MORNING_INVITATION =
  /^shall (?:we|i) give you a ring (?:this morning|tomorrow morning|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) morning)\?$/;
/** The offers the desk sent before (third person, then Ben's "I"), still read as offers on a thread that carries one. */
const EARLIER_INVITATIONS = [
  'shall i give you a ring now?',
  'would you like ben to call now?',
  'would you like ben to call next working morning?',
];

/**
 * The next working morning's call offer, naming the day truly from the UK office clock: this
 * morning before opening on a working day, tomorrow, or the weekday after a weekend.
 */
export function morningCallInvitation(now: Date): string {
  const { ahead, weekday } = nextCallMorning(now);
  if (ahead === 0) return 'Shall we give you a ring this morning?';
  const day = WEEKDAYS[weekday]!;
  return ahead === 1
    ? 'Shall we give you a ring tomorrow morning?'
    : `Shall we give you a ring on ${day[0]!.toUpperCase()}${day.slice(1)} morning?`;
}

export function isCallInvitation(text: string, when?: 'now' | 'next_working_morning'): boolean {
  const said = text.trim().toLowerCase();
  const now = CALL_NOW_INVITATIONS.some((phrase) => phrase.toLowerCase() === said);
  const morning = RE_MORNING_INVITATION.test(said);
  if (when === 'now') return now;
  if (when === 'next_working_morning') return morning;
  return now || morning || EARLIER_INVITATIONS.includes(said);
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
  /\b(?:send|share|snap|take|grab|pop|attach|upload)\b[^.?!\n]*\b(?:photos?|pictures?|pics?|images?|videos?)\b|\b(?:photos?|pictures?|pics?|videos?)\b[^.?!\n]*\b(?:would help|will help|that'?d help)\b/i;

/** Words a field's label uses to frame the question, not to name what it is about. */
const FRAMING_WORDS: ReadonlySet<string> = new Set(['whether', 'which', 'what']);

/** A customer saying photos or a video are on their way ("I'll send one tonight", "will do later"). */
const RE_MEDIA_PROMISE =
  /\b(?:i['’]?ll|i will|gonna|going to)\s+(?:send|share|attach|upload|get|grab|take|snap)\s+(?:(?:you|a|an|the|some|quick)\s+)*(?:photos?|pictures?|pics?|images?|videos?|snaps?)\b/i;
const RE_MEDIA_ACCEPTANCE =
  /^(?:will do|(?:i['’]?ll|i will) send (?:one|it|them))(?:\s+(?:later|tonight|tomorrow|in a bit))?[.!]*$/i;

const RE_MEDIA_NEGATION = /\b(?:not|no|never|cannot|unable)\b|n['’]t\b/i;

const isMediaAsk = (m: Pick<LeadMessage, 'from' | 'text'>) => m.from === 'agent' && RE_MEDIA_ASK.test(m.text);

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
  return letGoQuestionsOf({ ...leadCase, settledQuestions: [] }, (q) => isCallInvitation(q)).length > 0;
}

/**
 * Whether the call is still to be offered on this case (rulings 250, 266): call-first is on, the case
 * is being scoped, and nothing bars the offer. A photo or video ask waits until the offer is turned
 * down or left unanswered, so evidence intake never goes ahead of the call.
 */
/**
 * Several jobs on the brief: a call is always worth offering (ruling 270). For one job it is the
 * agent's judgement, offered only when the job is hard to judge, large, or hard to explain.
 */
export function severalJobs(c: Pick<LeadCase, 'brief'>): boolean {
  return listedJobs(GATE_TAXONOMY, c.brief.category, c.brief.fields.job_type?.value).length > 1;
}

/** The business's house rules for this case: its settings, or the defaults where none reached the case. */
export const rulesOf = (c: Pick<LeadCase, 'houseRules'>): HouseRules => c.houseRules ?? DEFAULT_HOUSE_RULES;

/**
 * Whether the house rules want the call before photos on this case: several jobs under the selective
 * rule (ruling 270), any described job when every new job is offered one, never when it is offered
 * only on request.
 */
export function callWantedFirst(c: Pick<LeadCase, 'brief' | 'houseRules'>): boolean {
  const policy = rulesOf(c).callOffer;
  return policy === 'every_new_job' ? !!c.brief.fields.job_type : policy === 'selective' && severalJobs(c);
}

async function callStillToCome(ctx: LeadToolContext): Promise<boolean> {
  const c = ctx.leadCase;
  if (!c.callFirst || c.state !== 'chat_scoping' || !callWantedFirst(c)) return false;
  if (c.callOffered || c.prefersText || c.spokeToPerson) return false;
  return (await ladderLevel(ctx, 'offer_call')) !== 'never';
}

/** What a tool tells the agent when the address is outside the service area (Q6a). */
const outOfAreaNote = (line: string | undefined) =>
  line
    ? `This address is outside the area we cover. Reply with this line as written: "${line}" No call offer, no promise to check or come back, no quote, no question about the job; Ben approves the close.`
    : 'This address is outside our service area. Tell the customer honestly that we cannot take the job; no quote will be issued, and Ben approves the close.';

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
  return questionsIn(text).filter((q) => !isCallInvitation(q));
}

type QuestionsCase = Pick<LeadCase, 'thread' | 'brief' | 'settledQuestions'> &
  Partial<Pick<LeadCase, 'location' | 'benMarkedScoped' | 'state'>>;

/** The questions the agent asked that still wait on the customer (`questions.ts`). */
export function unansweredQuestions(leadCase: QuestionsCase): OpenQuestion[] {
  return openQuestionsOf(leadCase, (q) => isCallInvitation(q), !!questionAfterPostcode(leadCase)?.answered);
}

/**
 * Questions to settle from the reply or let go as not known (`letGoQuestionsOf`): reminded ones, and
 * every one with a later reply once the question after the postcode has its answer (ruling 268).
 */
export function letGoQuestions(leadCase: QuestionsCase): OpenQuestion[] {
  return letGoQuestionsOf(leadCase, (q) => isCallInvitation(q), !!questionAfterPostcode(leadCase)?.answered);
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
  if (c.state && c.state !== 'chat_scoping') return null;
  if (!c.brief.category || c.benMarkedScoped || !briefHasPostcode(c)) return null;
  // A detail let go as not known came after the questions that left it unsaid; it does not move the gate's moment.
  const at = (f: BriefField | undefined) => (f && f.value !== NOT_KNOWN ? (f.evidence ?? 0) : 0);
  const postcodeAt = c.brief.fields.postcode
    ? at(c.brief.fields.postcode)
    : at(c.brief.notes?.service_address);
  // The postcode given in answer to our own ask for it: we judged scoping done, so it is the moment.
  const asked = c.thread.findLast((m) => m.from === 'agent' && m.n < postcodeAt);
  const answeredOurAsk = !!asked && scopingQuestionsIn(asked.text).some((q) => RE_POSTCODE_ASK.test(q));
  if (c.brief.completedAt === undefined && !answeredOurAsk && scopingStillNeeded(c).length) return null;
  const doneAt =
    c.brief.completedAt ??
    (answeredOurAsk
      ? postcodeAt
      : Math.max(
          postcodeAt,
          ...requiredFields(GATE_TAXONOMY, c.brief).map((rule) => at(c.brief.fields[rule.key])),
        ));
  c.brief.completedAt ??= doneAt;
  const question = c.thread.find(
    (m) => m.from === 'agent' && m.n > doneAt && scopingQuestionsIn(m.text).length > 0,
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

/** A detail the customer did not give after one reminder: the gate takes it, the handyman confirms on arrival. */
export const NOT_KNOWN = 'not known';

const listed = (open: OpenQuestion[]) => open.map((q) => `${q.id} "${q.text}"`).join('; ');

/**
 * The questions this case may ask: the state's budget, and one more for each job on a list scoped
 * against its own kind of work (`questionBudgetOf` in @handy-os/domain).
 */
export function caseQuestionBudget(
  leadCase: Pick<LeadCase, 'brief'>,
  config: Pick<LeadToolContext['config'], 'questionBudget'>,
): number {
  return questionBudgetOf(GATE_TAXONOMY, leadCase.brief, config.questionBudget);
}

/**
 * Whether a field's evidence is words alone: its message carries no photo or video. Undefined when
 * no evidence message number is supplied, which the gate reads as it always has (`wordsOnly` in
 * @handy-os/domain's gate: a photo field from words needs an explicit answer).
 */
export function wordsOnlyOf(
  thread: readonly Pick<LeadCase['thread'][number], 'n' | 'media'>[],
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
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> & Partial<Pick<LeadCase, 'thread'>>,
): GateMissingField[] {
  const verdict = scopingVerdict(leadCase);
  return verdict?.reason === 'fields_missing' ? verdict.missing : [];
}

/**
 * The photo fields the gate takes from the customer's description, because no photo came after
 * the one ask: the quote states each as an assumption. Empty while scoping has no category.
 */
export function scopedFromDescription(
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> & Partial<Pick<LeadCase, 'thread'>>,
): GateMissingField[] {
  return scopingVerdict(leadCase)?.fromDescription ?? [];
}

function scopingVerdict(
  leadCase: Pick<LeadCase, 'brief' | 'benMarkedScoped'> & Partial<Pick<LeadCase, 'thread'>>,
): GateResult | null {
  const { brief, thread } = leadCase;
  if (!brief.category || brief.reopened?.fields.length || leadCase.benMarkedScoped) return null;
  const fields = Object.fromEntries(
    Object.entries(brief.fields).map(([key, f]) => {
      const wordsOnly = thread ? wordsOnlyOf(thread, f.evidence) : undefined;
      return [key, wordsOnly === undefined ? f : { ...f, wordsOnly }];
    }),
  );
  return gate(GATE_TAXONOMY, {
    category: brief.category,
    fields,
    questionsAsked: 0,
    photoAskSpent: thread ? evidenceAskSpent({ brief, thread }) : false,
  });
}

const RE_POSTCODE_ASK = /\bpost\s?code\b/i;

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
        ? `${key} (recorded "${String(held.value)}" at ${held.confidence}, too unsure to price on: confirm it, or if the customer cannot say for sure, record not_known for the handyman to check on arrival)`
        : key;
    })
    .join(', ');
}

/** The weekday a diary date falls on, in words. */
function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}

/** Days, dates and day words: a reply never names one the diary did not give, even in the customer's words. */
const RE_DAY_WORDS =
  /\b(?:(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?|today|tomorrow|tonight|next|this|\d{1,2}(?:st|nd|rd|th)|january|february|march|april|may|june|july|august|september|october|november|december|\d{4}-\d{2}-\d{2})\b/i;

/**
 * What a reply says about dates and times that the diary did not give this turn, or null. A time,
 * period or figure the customer said first ("after 6", "weekends", "35/45") may be said back to them;
 * a day or date never is (the sweep, 26 Oct 2026).
 */
export function undiariedDate(text: string, ctx: LeadToolContext): string | null {
  const theirs = ctx.leadCase.thread
    .filter((m) => m.from === 'customer')
    .map((m) => m.text.toLowerCase().replace(/\s+/g, ' '))
    .join('\n');
  let rest = text;
  for (let tries = 0; tries < 8; tries++) {
    const found = diaryWordIn(rest, ctx);
    const said = found?.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!found || !said || RE_DAY_WORDS.test(said) || !theirs.includes(said)) return found;
    const escaped = found.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const acknowledgement = new RegExp(
      `^(?:(?:noted|thanks|got it)[, :]+)?(?:${escaped} suits you(?: best)?|(?:noted[, :]+)?you(?:'|’)re (?:free|available) ${escaped})[.!?]?$`,
      'i',
    );
    const sentence = sentencesOf(rest).find((part) => part.toLowerCase().includes(found.toLowerCase()));
    if (!sentence || !acknowledgement.test(sentence.trim())) return found;
    const at = rest.toLowerCase().indexOf(found.toLowerCase());
    if (at === -1) return found;
    rest = `${rest.slice(0, at)} ${rest.slice(at + found.length)}`;
  }
  return diaryWordIn(rest, ctx);
}

function diaryWordIn(text: string, ctx: LeadToolContext): string | null {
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
  const normalized = text
    .toLowerCase()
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
    .replace(/(?<=\d)\s*(?:to|till|until)\s*(?=\d)/g, '-')
    // A greeting is not a time: "Morning, yes that's something we do".
    .replace(/(^|[.!?\n]\s*)(?:good\s+)?(?:morning|afternoon|evening)\b(?=\s*[,!.\n-]|\s*$)/g, '$1');
  let remaining = sentencesOf(normalized.replace(new RegExp(RE_FIGURE.source, 'gi'), ''))
    .filter((sentence) => !(offer?.kind === 'offer_call' && isCallInvitation(sentence, offer.when)))
    .join(' ')
    // Policy notice periods are durations, not offered diary dates or visit lengths.
    .replace(/\b(?:\d+\s+hours?\s+before|inside\s+\d+\s+hours?)\b/g, '');
  const numeric =
    /(?<![a-z0-9])\d+|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|noon|midnight|half|quarter|o['’]?clock|am|pm)\b/i;
  const repeated =
    /\b(?:every|each|all|throughout)\s+(?:(?:this|next)\s+week|(?:sun|mon|tues?|wednes|thurs?|fri|satur)day)\b|\b(?:sun|mon|tues|wednes|thurs|fri|satur)days\b/i.exec(
      remaining,
    );
  if (repeated) return repeated[0];
  const allowed = new Set(ctx.state.slots.map((s) => s.date));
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
        return ctx.state.slots.some(
          (s) => s.date >= day.toISOString().slice(0, 10) && s.date < end.toISOString().slice(0, 10),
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
  for (const { date } of ctx.state.slots) {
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
  const weekdays = new Set(ctx.state.slots.map((s) => weekdayOf(s.date)));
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
    // "Now" is a time only for something done at once ("we could come round now", "leave the house
    // now"), never in "I've got everything I need now".
    /(?<=\b(?:can|could|will|available|free|able|do (?:it|that|the job)|come|coming|be (?:there|with you|round)|pop (?:round|over|by)|visit|start|arrive|leave|get out|evacuate|turn|switch|shut|open|call|ring|phone)\b[^.?!]{0,20})\bnow\b|\b(?:today|tomorrow|yesterday|tonight|mornings?|afternoons?|evenings?|noon|midnight|midday|lunchtime|weekends?|fortnight|january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|mon|tues?|wed|thu(?:rs)?|fri|sat|sun|\d{4}-\d{2}-\d{2}|(?:0?[1-9]|[12]\d|3[01])[/.](?:0?[1-9]|1[0-2])(?![\d/.])|\d{1,2}:\d{2}|\d{1,2}(?:st|nd|rd|th))\b|\bo'?clock\b|\bhalf an hour\b/i.exec(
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
  settled_questions?: string[] | null;
}> = {
  name: 'update_brief',
  description:
    'Record only supported taxonomy fields and postcode, citing confidence and message number. Record every explicitly stated scoping fact, including hinge condition, urgency and room. Record extra supported facts in typed_notes with fact, typed value, confidence and source message. Free-form detail goes in notes, empty when there is none. Use service_address and customer_timeframe separately for structured address and timing contracts. Select a category and record its fields. For each listed job record its own facts by appending __ and its one-based position in job_type to the field key (door_type__2); shared fields have no suffix. Use confidence at or above 0.9 for facts the customer stated outright. Never copy price talk, amounts or the customer’s price question into fields or notes; it belongs only in the reply and any escalation. Never a guess. settled_questions: the ids (such as q2.1) of open questions the recorded customer, call or Ben messages have answered or made moot, empty when none. Recording facts does not settle questions; mark their ids explicitly.',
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
      return { ...input, fields: scopedFields, notes };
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
      settled_questions: z.array(z.string()).nullable().optional(),
    }),
  ),
  async run(args, ctx) {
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
    // A value outside the ones the taxonomy lists for a field is not that field.
    const unlisted = (key: string, value: BriefValue) =>
      value !== NOT_KNOWN &&
      rules.find((field) => field.key === key)?.values?.includes(String(value)) === false;
    // Not known is only for a detail asked and reminded without an answer (ruling 3: never insist).
    if (
      args.fields.some((f) => f.value === NOT_KNOWN) &&
      !letGoQuestions(ctx.leadCase).length &&
      !questionAfterPostcode(ctx.leadCase)?.answered
    )
      return refuse(
        `"${NOT_KNOWN}" is recorded only for a detail you asked and reminded them of, which they still did not give; ask it, or remind them once`,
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
        if (RE_FIGURE.test(String(f.value))) return refuse(`${f.key}: a brief never holds a price`);
        if (RE_CONTACT_DETAIL.test(String(f.value)))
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
        )
          return refuse(`${f.key}: a reopened field needs evidence after the reopen`);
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
        if (!invalidated.includes(key) && (!allowed.has(key) || unlisted(key, field.value))) {
          dropped.push(key);
          if (!fields[key]) notes[key] ??= field;
        }
      for (const [key, note] of Object.entries(ctx.leadCase.brief.notes ?? {}))
        if (!invalidated.includes(key) && allowed.has(key) && !unlisted(key, note.value))
          fields[key] ??= note;
    }
    ctx.effects.push({
      kind: 'brief',
      category: args.category,
      fields,
      ...(Object.keys(notes).length ? { notes } : {}),
      ...(settled.length ? { settledQuestions: settled } : {}),
    });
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
      ctx.effects.push({ kind: 'transition', to: 'not_serviceable', autonomy: 'approve' });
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

const analyseMedia: LeadToolDef<{ media: string }> = {
  name: 'analyse_media',
  description:
    'Describe a photo or video the customer sent on this thread, by its media id. Use it before asking about what a photo already shows.',
  input: z.strictObject({ media: z.string() }),
  async run(args, ctx) {
    const media = ctx.leadCase.thread.flatMap((m) => m.media).find((m) => m.id === args.media);
    if (!media) return refuse(`${args.media} is not a photo or video on this thread`);
    if (media.description) return ok({ media_id: media.id, description: media.description });
    if (!ctx.ports.analyseMedia) return refuse('no media description route is configured; flag it for Ben');
    const described = await ctx.ports.analyseMedia(media.id);
    if (!described) return refuse('the media could not be described; flag it for Ben');
    return ok({ media_id: media.id, ...described });
  },
};

const offerCall: LeadToolDef<{ when: 'now' | 'next_working_morning' }> = {
  name: 'offer_call',
  description:
    'Offer the customer a call where the house rules in your instructions say a call helps, once they have described every job they want done and are not still listing more, never on your first reply; and whenever they ask for one. Now inside working hours, the next working morning outside them. Say the offer in your reply. Never to a customer who asked for text only or who has already spoken to you, and once per conversation unless they ask again.',
  input: z.strictObject({ when: z.enum(['now', 'next_working_morning']) }),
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
    if (args.when === 'now' && !c.workingHours)
      return refuse('outside working hours the call is offered for the next working morning');
    if (ctx.state.reply && !sentencesOf(ctx.state.reply.text).some((s) => isCallInvitation(s, args.when)))
      return refuse('the staged reply must contain the authorized call invitation');
    ctx.effects.push({ kind: 'offer_call', when: args.when });
    return ok({
      offered: args.when,
      wording: args.when === 'now' ? CALL_NOW_INVITATIONS[0] : morningCallInvitation(ctx.now),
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
  'no approved wording, but the scope is settled: everyday handyman work in a home (a toilet seat, a picture, shelves, a door, a tap, flat-pack, sealant, small repairs) is ours, so scope it under the closest category or odd_jobs and do not tell the customer Ben will confirm it; gas work, electrical installation and other regulated or structural work is not ours: say so kindly and propose not_serviceable';

const businessFacts: LeadToolDef<{ topic: (typeof FACT_TOPICS)[number] }> = {
  name: 'business_facts',
  description:
    'The approved answers about the business on a topic (insurance, coverage, guarantee, hours, payment, deposit refunds, materials, services). Answer a business question only from what this returns.',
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
        note: "no approved answer: say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved",
      });
    }
    return ok({ topic: args.topic, answers });
  },
};

const sendMessage: LeadToolDef<{ text: string; template: string | null }> = {
  name: 'send_message',
  description:
    "Stage this turn's one reply to the customer: one to three short bubbles, a blank line between them. A second or third send_message on the turn adds its bubbles to the staged reply, in order. Outside the 24-hour window give the id of an approved utility template instead of free words. At most two questions, never one you asked before, no price but a figure read from their quote this turn, no date but a day the diary gave this turn, no phone number or email address.",
  input: z.strictObject({ text: z.string(), template: z.string().nullable() }),
  async run(args, ctx) {
    const c = ctx.leadCase;
    if (c.humanHoldsThread)
      return refuse('a person holds this thread: the agent sends nothing until released');
    // The reply's bubbles may come as separate calls; a template is the whole reply on its own.
    const staged = ctx.state.reply;
    if (staged && (staged.template !== null || args.template !== null))
      return refuse(
        'one reply per turn: this turn has already staged its reply, so stop calling tools and give your closing answer',
      );
    if ((await ladderLevel(ctx, replyAction(ctx))) === 'never')
      return atNever(replyAction(ctx), 'flag_human so a person writes this reply');
    if (c.repliesToday >= ctx.dailyReplyCap)
      return refuse(
        `the daily cap of ${ctx.dailyReplyCap} replies to this customer is reached: flag_human instead`,
      );
    if (!c.window.open) {
      if (!args.template)
        return refuse('the 24-hour window is shut: only an approved template may be sent; give its id');
      const template = APPROVED_TEMPLATES[args.template];
      if (!template) return refuse(`${args.template} is not an approved template`);
      if (template.category !== 'utility')
        return refuse('a marketing template needs marketing consent, which service contact is not');
      if (!(LEAD_TEMPLATES as readonly string[]).includes(args.template))
        return refuse(`${args.template} is not a customer template; use one of ${LEAD_TEMPLATES.join(', ')}`);
      if (args.template === 'web_enquiry_ack_context') {
        if (c.channel !== 'form' || c.state !== 'chat_scoping' || c.thread.some((m) => m.from !== 'customer'))
          return refuse('the contextual acknowledgement is only for a new web-form enquiry');
      }
      if (ctx.effects.some((e) => e.kind === 'offer_call'))
        return refuse('a call offer needs its authorized invitation in the reply');
      ctx.state.reply = { text: template.body, template: args.template };
      ctx.effects.push({ kind: 'reply', text: template.body, template: args.template });
      return ok({ staged: 'template', template: args.template });
    }
    if (args.template !== null)
      return refuse('the window is open: write the reply in your own words, not a template');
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
    const safety = isSafetyLine(text);
    if (RE_CONTACT_DETAIL.test(safety ? withoutEmergencyNumbers(text) : text))
      return refuse(
        'a reply never carries a phone number or an email address; contact runs through the business number',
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
    ]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const unapproved = approvedWords.reduce(
      (rest, words) =>
        rest.replace(
          new RegExp(
            '(?<![a-zA-Z0-9_.,])' +
              words.replace(/\s+/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
              '(?![a-zA-Z0-9_]|[.,]\\d)' +
              (/\d$/.test(words) ? '(?!\\s+(?:million|billion|thousand)\\b)' : ''),
            'g',
          ),
          ' ',
        ),
      text.replace(/\s+/g, ' '),
    );
    const checked = ctx.state.quoteLink ? unapproved.replaceAll(ctx.state.quoteLink, '') : unapproved;
    // A figure an approved entry states, exactly as it states it ("£2 million"), is the business's
    // own, cited or not: only a price the quote did not give is refused (the sweep's s024). "£2" or
    // "£2M" for an approved "£2 million" is still a figure of the model's own.
    const approvedFigures = new Set(known.flatMap((entry) => figureExpressionsIn(entry.words)));
    const figures = figuresIn(
      figureExpressionsIn(checked).reduce(
        (rest, figure) => (approvedFigures.has(figure) ? rest.replace(figurePattern(figure), ' ') : rest),
        checked,
      ),
    ).filter((p) => !ctx.state.quotePence.includes(p));
    if (figures.length)
      return refuse(
        'no price: a figure is said only as read from the case’s own quote with read_quote on this turn; the price comes from the quote, never from you',
      );
    const date = undiariedDate(
      safety ? withoutImmediateAction(withoutEmergencyNumbers(checked)) : checked,
      ctx,
    );
    if (date)
      return refuse(
        `"${date}" is a date or time the diary did not give on this turn: a day is offered only from propose_slots`,
      );
    const questions = questionsIn(text);
    if (questions.length > MAX_QUESTIONS_PER_REPLY)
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
    const morning = morningCallInvitation(ctx.now);
    const wrongDay = questions.find(
      (q) => isCallInvitation(q, 'next_working_morning') && q.trim().toLowerCase() !== morning.toLowerCase(),
    );
    if (wrongDay) return refuse(`"${wrongDay}" names the wrong day: say "${morning}" exactly`);
    const media = sentencesOf(text).find((sentence) => RE_MEDIA_ASK.test(sentence));
    if (media && offer?.kind === 'offer_call')
      return refuse(
        'the call offer goes on its own: ask for a photo or video only once they turn the call down or leave it',
      );
    if (media && (await callStillToCome(ctx)))
      return refuse(
        'several jobs get the call first (ruling 270): no photo or video ask before the call is offered; offer the call once they have described every job, then ask for photos only if they turn it down or leave it',
      );
    const mediaAsks = mediaAsksIn(c.thread);
    if (media && !mediaAsks && evidenceAskSpent(c))
      return refuse(
        'a first photo ask now would hold up the quote: the postcode is in and what they did not answer is quoted from their description; carry on to the quote',
      );
    // Golden conversation 166's third live run (26 Oct 2026): after the postcode, the posts were
    // asked about in words although the quote already took them from the description.
    const reasked = scopedFromDescription(c).find((f) => {
      // A label's "whether" or "which" frames the field; it is not what a question asks about.
      const about = new Set([...contentWords(f.label)].filter((w) => !FRAMING_WORDS.has(w)));
      return about.size > 0 && questions.some((q) => [...about].every((w) => contentWords(q).has(w)));
    });
    if (reasked)
      return refuse(
        `${reasked.key} (${reasked.label}) is quoted from their description and the quote says so: never ask about it again, in words or for a photo`,
      );
    if (media && mediaAsks >= 2)
      return refuse(
        'the photo was asked for and reminded once: never ask for it again; carry on from what they told you',
      );
    if (media && mediaAsks === 1 && (!evidenceAskSpent(c) || scopingStillNeeded(c).length))
      return refuse(
        'remind them about the photo at most once, in the reply that asks for the postcode once scoping needs nothing else and no photo came',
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
    if (scoped.length && ctx.effects.some((e) => e.kind === 'transition' && e.to === 'ready'))
      return refuse('the case was moved to ready this turn, so the reply asks nothing more about the job');
    // One question after the postcode, and only one (ruling 268).
    const afterPostcode = ctx.trigger === 'scoped' ? null : questionAfterPostcode(c);
    if (scoped.length && afterPostcode?.answered)
      return refuse(
        `you asked your one question after the postcode in message ${afterPostcode.message} and they have replied: ask nothing more about the job (ruling 268). Record what they said, settle or let go what is still open, move the case to ready with transition and say you'll get their price over`,
      );
    if (
      scoped.length > 1 &&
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
    // The postcode comes last (ruling 264): only once every job on the brief is scoped.
    const postcodeAsk = scoped.find((q) => RE_POSTCODE_ASK.test(q));
    const stillNeeded =
      postcodeAsk && c.state === 'chat_scoping' && ctx.trigger !== 'scoped' ? scopingStillNeeded(c) : [];
    if (stillNeeded.length)
      return refuse(
        `"${postcodeAsk}": the postcode is asked last, once every job is scoped, and the brief still needs ${stillNeeded.map((f) => `${f.key} (${f.label})`).join('; ')}. Ask about the most useful of those instead, one question at a time`,
      );
    const budget = caseQuestionBudget(c, ctx.config);
    if (scoped.length && c.questionsAsked + scoped.length > budget)
      return refuse(
        `the question budget of ${budget} is spent: offer a call (offer_call) or ask Ben (flag_human) instead of asking again`,
      );
    const open = unansweredQuestions(c);
    const reminder = RE_REMINDER.test(text);
    for (const q of scoped) {
      const waiting = open.find((o) => sameAsk(q, o.text, String(c.brief.fields.job_type?.value ?? '')));
      if (!waiting) continue;
      if (!reminder)
        return refuse(
          `"${q}" was asked already in message ${waiting.message} ("${waiting.text}") and the customer has not answered it: never ask it again as if it were new; if it still matters most, say it is a reminder ("Just checking, ..."), otherwise ask something else`,
        );
    }
    const asked = c.thread.filter((m) => m.from === 'agent').flatMap((m) => questionsIn(m.text));
    const repeat = questions.find(
      (q) =>
        !open.some((o) => sameAsk(q, o.text, String(c.brief.fields.job_type?.value ?? ''))) &&
        asked.some((a) => sameAsk(q, a, String(c.brief.fields.job_type?.value ?? ''))),
    );
    if (repeat) return refuse(`"${repeat}" was asked already: read the customer's answer on the thread`);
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
    if (readied && ctx.state.uncovered && RE_QUOTE_PROMISE.test(text))
      return refuse(
        'nobody can be offered work at this postcode yet, so the quote cannot follow on its own: say you have what you need and will come back to them, not that the quote will follow',
      );
    // The price is promised only when nothing is open: the gate too, whatever the questions asked so far.
    const unscoped =
      c.state === 'chat_scoping' && ctx.trigger !== 'scoped' && RE_QUOTE_PROMISE.test(text)
        ? ctx.ports.gate?.(c.brief, c)
        : undefined;
    if (unscoped && !unscoped.pass)
      return refuse(
        `the quote cannot follow yet: the brief still needs ${missingWhy(c, unscoped.missing) || 'its category'}. Say you will price it once you have that, and ask for it, instead of saying the quote will follow`,
      );
    // A claim about the business stands only on an approved entry the reply cites (rulings 140, 267).
    const claim = safety
      ? null
      : sentencesOf(unapproved)
          .filter(
            (sentence) =>
              !/^we (?:don't|do not|can't|cannot) (?:do|take on|carry out) (?:gas work|asbestos(?: work| removal)?|electrical installation(?: work)?|regulated work|structural work|outside-home work|work outside (?:the|a) home)[.!]?$/i.test(
                sentence.trim(),
              ),
          )
          .map((sentence) =>
            businessClaimIn(
              sentence,
              ctx.state.quotePence.length > 0,
              known.map((entry) => entry.words),
            ),
          )
          .find(Boolean);
    if (claim)
      return refuse(
        `"${claim}" is a claim about the business with no approved knowledge-base entry behind it: quote the approved words verbatim and put their entry key in square brackets straight after them (for example [kb:${known[0]?.key ?? 'services_scope'}]), or, when no entry says it, leave it out, say honestly that we don't have that detail to hand, never promise to come back, and flag_human with fact_not_approved`,
      );
    // The business's "we" (ruling 269), checked last so a reply hears its other faults first.
    const singular = safety ? null : firstPersonSingular(text);
    if (singular)
      return refuse(
        `"${singular}": write for the business as "we" (ruling 269): we, us and our, never I, me or my`,
      );
    const handyman = safety ? null : (RE_THE_HANDYMAN.exec(text)?.[0] ?? null);
    if (handyman)
      return refuse(`"${handyman}": say "we" for whoever does the work (ruling 269), never "the handyman"`);
    ctx.state.reply = { text, template: null };
    ctx.state.cited = cited;
    const at = ctx.effects.findIndex((e) => e.kind === 'reply');
    if (at === -1) ctx.effects.push({ kind: 'reply', text, template: null });
    else ctx.effects[at] = { kind: 'reply', text, template: null };
    return ok({ staged: 'reply', bubbles: bubblesOf(text).length, questions: questions.length });
  },
};

const transition: LeadToolDef<{ to_stage: (typeof LEAD_STATES)[number] }> = {
  name: 'transition',
  description:
    'Move the case on: to ready once the brief has everything the category needs (the gate decides), or propose not_serviceable for work the business does not do, which Ben approves. Every other move is a person’s or a payment’s.',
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
      return atNever('transition.not_serviceable', 'flag_human so a person decides whether we do this work');
    if (c.state === args.to_stage) return refuse(`the case is already ${args.to_stage}`);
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
        } as const
      )[c.state];
    const to = args.to_stage === 'ready' ? 'scoping' : 'not_serviceable';
    const move = jobTransition({ stage: from }, to, 'agent:lead', `case:${c.caseId}`);
    if (!move.ok && !(move.reason === 'same_stage' && args.to_stage === 'ready')) return refuse(move.message);
    if (args.to_stage === 'ready') {
      const postcode = c.brief.fields.postcode?.value ?? c.brief.fields.location?.value ?? c.location;
      if (typeof postcode === 'string' && ctx.ports.serviceArea && !(await ctx.ports.serviceArea(postcode))) {
        ctx.effects.push({ kind: 'transition', to: 'not_serviceable', autonomy: 'approve' });
        ctx.state.outOfAreaLine = (await ctx.ports.outOfAreaLine?.(postcode)) ?? undefined;
        reconcileOutOfAreaReply(ctx);
        return ok({ proposed: 'not_serviceable', note: outOfAreaNote(ctx.state.outOfAreaLine) });
      }
      const offer = ctx.effects.find((e) => e.kind === 'offer_call');
      if (
        ctx.state.reply &&
        questionsIn(ctx.state.reply.text).some(
          (q) => !(offer?.kind === 'offer_call' && isCallInvitation(q, offer.when)),
        )
      )
        return refuse(
          'the reply this turn still asks the customer something: the case is not ready while a question is open',
        );
      const open = ctx.trigger === 'scoped' ? [] : unansweredQuestions(c);
      if (open.length)
        return refuse(
          `the customer has not answered ${listed(open)}: the case is not ready while a question is open. If their messages answer it or make it moot, mark it with update_brief settled_questions; otherwise ask it as a reminder`,
        );
      if (!ctx.ports.gate) return refuse('the gate is not wired: the case stays in scoping');
      const gate = ctx.ports.gate(c.brief, c);
      if (!gate.pass)
        return refuse(
          `the gate does not pass yet: missing ${missingWhy(c, gate.missing) || 'fields'}${
            questionAfterPostcode(c)?.answered
              ? `. Your one question after the postcode is answered (ruling 268): record each of those the thread does not give as "${NOT_KNOWN}" with update_brief, at confidence 0.9 from the customer's latest message, then move to ready`
              : ''
          }`,
        );
      const words = (value: unknown) => typeof value === 'string' && value.trim() !== '';
      const missing = [
        ...(!words(c.brief.fields.job_type?.value) && !words(c.jobType) ? ['job type'] : []),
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
      if (typeof postcode === 'string' && ctx.ports.coverage && !(await ctx.ports.coverage(postcode)))
        ctx.state.uncovered = true;
    }
    ctx.effects.push({ kind: 'transition', to: args.to_stage, autonomy });
    return ok(
      autonomy === 'approve'
        ? {
            proposed: args.to_stage,
            note: 'Ben approves this before the case closes; tell the customer kindly',
          }
        : {
            moved: args.to_stage,
            ...(ctx.state.uncovered
              ? {
                  note: 'Nobody can be offered work at this postcode yet, so Ben takes it from here. Tell the customer you have what you need and will come back to them; do not say the quote will follow.',
                }
              : {}),
          },
    );
  },
};

const readQuote: LeadToolDef<{ quote_ref: string | null }> = {
  name: 'read_quote',
  description:
    "Read the case's own quote: its lines, total, deposit and link. Only once the contact is proven, and only this case's quote.",
  input: z.strictObject({ quote_ref: z.string().nullable() }),
  precondition: 'contact_identity',
  async run(args, ctx) {
    const quote = ctx.leadCase.quote;
    if (!quote) return refuse('this case has no quote');
    if (args.quote_ref && args.quote_ref !== quote.ref)
      return refuse('only the case’s own quote is read back; another quote is never discussed');
    if (!ctx.ports.readQuote) return refuse('no quote reader is configured');
    const summary = await ctx.ports.readQuote(quote.ref);
    if (!summary) return refuse('the quote could not be read; flag it for Ben');
    if (summary.status === 'draft') return refuse('an unapproved draft cannot be read back; flag it for Ben');
    ctx.state.quotePence.push(
      ...summary.lines.map((l) => l.pence),
      summary.totalPence,
      ...(summary.depositPence !== null ? [summary.depositPence] : []),
    );
    ctx.state.quoteLink = summary.link;
    return ok(summary);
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
    'The days the diary has room on for this job. The only source of a day you may name to the customer.',
  input: z.strictObject({ within: z.enum(['this_week', 'next_week', 'two_weeks']) }),
  async run(args, ctx) {
    if (!ctx.ports.proposeSlots)
      return refuse('there is no diary for this case yet: the date is chosen on the quote page');
    const slots = await ctx.ports.proposeSlots({ jobId: ctx.leadCase.jobId, within: args.within });
    ctx.state.slots.push(...slots);
    return ok({ slots });
  },
};

const FLAG_REASONS = [
  'question_for_ben',
  'fact_not_approved',
  'customer_request',
  'media_review',
  'new_job',
  'other',
] as const satisfies readonly FlagReason[];

const flagHuman: LeadToolDef<{ reason: FlagReason; note: string }> = {
  name: 'flag_human',
  description:
    'Record a side matter without stopping current scoping: new_job opens a separate case for new work only once this job is done; other reasons put a question or photo on Ben’s list.',
  input: z.strictObject({ reason: z.enum(FLAG_REASONS), note: z.string() }),
  run(args, ctx) {
    const note = args.note.trim().slice(0, 300);
    if (!note) return refuse('say in a few words what Ben needs to look at');
    // Every job a customer lists is one visit and one quote, whatever the trade (the captain, 22 Oct 2026).
    if (args.reason === 'new_job' && ctx.leadCase.state !== 'post_job')
      return refuse(
        ctx.leadCase.state === 'chat_scoping' || ctx.leadCase.state === 'ready'
          ? 'every job the customer lists stays on this case, one visit and one quote: add it to job_type with update_brief (several jobs separated by semicolons, category odd_jobs when they differ) and keep scoping'
          : 'more work on a quoted or booked job changes its scope, which Ben reviews: use flag_human with question_for_ben instead',
      );
    ctx.effects.push({ kind: 'flag_human', reason: args.reason, note });
    return ok(args.reason === 'new_job' ? { new_case: 'staged' } : { flagged: args.reason });
  },
};

const ESCALATION_REASONS = [
  'complaint',
  'legal',
  'safety',
  'pricing',
  'abuse',
  'minor',
  'identity',
  'quote_clarification',
  'other',
] as const satisfies readonly EscalationReason[];

const escalate: LeadToolDef<{
  target: (typeof ESCALATION_TARGETS)[number];
  reason: EscalationReason;
  note: string;
}> = {
  name: 'escalate',
  description:
    'Hand a matter to a person: Ben for a complaint, a legal question, real danger, a price or discount demand, abuse, a minor, or an identity doubt; the handyman only for a question about his quote.',
  input: z.strictObject({
    target: z.enum(ESCALATION_TARGETS),
    reason: z.enum(ESCALATION_REASONS),
    note: z.string(),
  }),
  async run(args, ctx) {
    if (args.target === 'handyman' && args.reason !== 'quote_clarification')
      return refuse('only a question about the quote goes to the handyman; everything else is Ben’s');
    if (args.reason === 'quote_clarification' && ctx.leadCase.quote === null)
      return refuse('there is no quote to clarify');
    if (!ctx.ports.escalate) return refuse('escalation dispatch is not configured');
    const note = args.note.trim().slice(0, 300);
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

/** Every lead tool, by name. */
export const LEAD_TOOL_DEFS: Readonly<Record<LeadTool, LeadToolDef<never>>> = {
  update_brief: updateBrief,
  analyse_media: analyseMedia,
  offer_call: offerCall,
  business_facts: businessFacts,
  send_message: sendMessage,
  transition,
  read_quote: readQuote,
  read_case_notes: readCaseNotes,
  record_response: recordResponse,
  propose_slots: proposeSlots,
  flag_human: flagHuman,
  escalate,
} as unknown as Readonly<Record<LeadTool, LeadToolDef<never>>>;

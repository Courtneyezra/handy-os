import { rethrowObsoleteWork } from '../currentness';
import { staffPromisePending } from './prompt';
/**
 * The lead agent's turn on the desk (docs/handover/WORK-PACKAGES.md WP3: the turn loop extracted
 * from the desk). The Desk runs its deterministic stops first, an opt-out, a person in control or
 * holding the thread, the case router's escalation, then hands the turn here: the case is read off
 * the conversation, the state's entry is read from `state_config`, the loop runs, and its effects
 * are applied to the conversation, its decisions written to the decision log, and its one reply
 * sent through the desk's one exit. What the desk does with the outcome (its run record, its
 * health report) stays the Desk's.
 *
 * The autonomy ladder, as the loop read it this turn: a reply at `approve` is not sent but held for
 * Ben as a `send_proposed` item carrying the send as the desk would have made it, which his
 * approval sends through the one gate and his decline drops (@handy-os/desk's
 * `resolveCommunicationRecovery`). Closing a case as not serviceable at `auto` closes it without
 * him; at `approve` it is proposed to him, as at launch.
 *
 * The queue retries a turn that throws (apps/worker's desk queue), so a turn writes its decisions to
 * the log only once it has run its course, just before its reply goes: an attempt that fails earlier
 * leaves none behind. A failure after the agent staged its reply, in the draft a ready case starts or
 * in the reopen that follows it, is not the turn's: the reply still goes, the draft is held for Ben,
 * and while no draft is under way the reply says nothing about the quote following.
 */
import {
  APPROVED_TEMPLATES,
  GATE_TAXONOMY,
  QUOTE_WAIT_NO_HANDYMAN_LINE,
  greetingFirstName,
  launchAutonomy,
  skillOfState,
  QUOTE_WAIT_REVIEW_LINE,
  TENANT_DAYS_ASK_LINE,
  TENANT_DAYS_NOTE,
  type Escalation,
  type LandlordPageTab,
  type LeadState,
  type SkillId,
  type StateConfigEntry,
} from '@handy-os/contracts';
import { formMessageOf } from '@handy-os/comms';
import { gate, reopenGate, type GateFieldRule, type GateResult as GateVerdict } from '@handy-os/domain';
import {
  RE_AFFIRMS,
  angerMatch,
  appendTurn,
  closeCaseGateReopen,
  closeFile,
  isClosed,
  carriedLocation,
  escalationsInHold,
  fullPostcodeIn,
  startFromPerson,
  quoterReopensSpent,
  reopenCaseGate,
  BUBBLE_CEILING,
  leadReplyChannel,
  render,
  sentencesOf,
  stressMatch,
  readCaseContext,
  recordOffer,
  recordSaidContext,
  recordCustomerPicture,
  pictureChangeNeedsCard,
  nextPictureQuestion,
  whosePlaceSaid,
  recordWritingStyle,
  presentationOf,
  recordPresentation,
  setStage,
  turnsAsRead,
  unacceptedHandymanHold,
  unacceptedHandymanNamed,
  windowOf,
  DRAFT_START_HOLD,
  TREE_WORK_LINE,
  TREE_WORK_LANDLORD_DAYS_LINE,
  TREE_WORK_WHICH_HOME_LINE,
  TREE_WORK_LANDLORD_LINE,
  heldKindOf,
  treeWorkAsked,
  TREE_NOTICE,
  LEAD_TURN_FAILED_HOLD,
  QUOTE_PROMISE_REMOVED_HOLD,
  isModelRetry,
  messagesOf,
  modelFailureIsTransient,
  type CaseFile,
  type CaseFileDeps,
  type HeldKind,
  type Party,
  type RenderedBubble,
  type ReplyChannel,
  type SendProposal,
  type Turn,
  type WindowState,
  LANDLORD_PLAN_MENTIONED,
  recordFact,
} from '@handy-os/desk';
import { DESK_APPROVER } from '../gate';
import { RE_QUOTE_COMING, RE_QUOTE_PROMISE } from '../tools/lead/questions';
import { RE_MEDIA_ASK, isCallInvitation, mediaAsksIn, questionAfterPostcode } from '../tools/lead/tools';
import { PLAN_COVERS_LINE, planOffered, rosterFor } from '../tools/lead/landlord';
import type { ModelClient } from '../models/shape';
import type {
  LeadCase,
  LeadEffect,
  LeadPorts,
  LeadTrigger,
  QuoteDelivery,
  QuoteWaitLine,
} from '../tools/lead/types';
import { LEAD_FACT_BY, gateBriefOf, leadCaseOf, recordLeadBrief } from './desk-case';
import { runLeadTurn, type LeadDecision, type LeadTurnResult } from './loop';
import type { LeadReplay } from './quoted-split';
import { repairPriceReply } from './next-step';
import { confirmSameAddress } from '../scoping-tools';

/** What the desk is handed to run the lead agent. Absent, the desk runs its own pipeline. */
export interface LeadDeskDeps {
  /** A replay run's composer switches, handed to every lead turn. Production wires none. */
  replay?: LeadReplay;
  /** The state's entry, read from the `state_config` table. Null: the state has none, and a person is asked. */
  config(state: LeadState): Promise<StateConfigEntry | null> | StateConfigEntry | null;
  /** Whether the number a send to this party uses is a mobile WhatsApp has refused (`refusedMobile`). */
  refusedMobile?(partyId: string): Promise<boolean>;
  /**
   * The case as the record of the job holds it, over what the conversation carries: the job's stage
   * and its quote (a quote delivered by its own lane moves the job before the conversation knows).
   * Absent, the conversation's own reading stands.
   */
  enrich?(file: CaseFile, leadCase: LeadCase): Promise<LeadCase> | LeadCase;
  /**
   * The newest full postcode of this customer's earlier jobs, with the case it was on, or null: what a
   * yes to "same address as last time?" copies in (answer 224). Never shown to a model (answer 220).
   */
  earlierLocation?(file: CaseFile): Promise<{ postcode: string; caseId: string } | null>;
  /**
   * The case passed the gate (WP4) and is ready to quote: the quote agent's to draft (WP5). Absent,
   * Ben is asked to draft it, so a ready case never waits on nobody. The draft it made, when it made
   * one: its high-impact open questions reopen the gate, and the turn asks the customer them.
   */
  onReady?(file: CaseFile, leadCase: LeadCase): Promise<ReadyDraft | void>;
  /**
   * Writes the gate's pass and the quoter's reopen to the decision log (`recordGateDecision` in
   * @handy-os/desk), where gate precision is read from. Absent, they are not recorded.
   */
  recordGate?(
    file: CaseFile,
    turn: { turnId: string | null; runId: string; jobId: string | null },
    decision: LeadGateRecord,
  ): Promise<void>;
  openCase?(file: CaseFile, turn: Turn, note: string): Promise<void>;
  /** Keeps the name the customer gave on their party, as typed (the one writer is `confirmPartyName`). */
  nameCustomer?(file: CaseFile, partyId: string, name: string, turnId: string): Promise<void>;
  /** Sends a landlord their private link, opening on the page the tool named, to their own number. */
  sendHomesLink?(
    file: CaseFile,
    link: { partyId: string; tab: LandlordPageTab; propertyId: string | null },
  ): Promise<void>;
  /** Tags the job with the offer the customer named, if one is live now (the one writer is `tagJobWithOffer`). */
  tagOffer?(file: CaseFile, jobId: string): Promise<void>;
  /** The services the tools read through, for this conversation. */
  ports(file: CaseFile, leadCase: LeadCase): LeadPorts;
  /**
   * Writes everything a turn logs, its decisions and its gate records in the order it made them, in
   * one write: an attempt that fails writing them leaves none behind for its retry to repeat. Absent,
   * they go through `recordDecisions` and `recordGate` one call at a time.
   */
  recordTurn?(
    file: CaseFile,
    turn: { turnId: string | null; runId: string; jobId: string | null },
    entries: LeadLogEntry[],
  ): Promise<void>;
  /** Writes the turn's decisions to the decision log (`agent.decided`), with their rationale rows. */
  recordDecisions(
    file: CaseFile,
    turn: {
      turnId: string | null;
      runId: string;
      jobId: string | null;
      configVersion: number;
      /** The skill whose stage block the pass ran on; absent, the log reads it from the case file. */
      skill?: SkillId;
    },
    decisions: LeadDecision[],
  ): Promise<void>;
  /**
   * The reply carrying the wait line for a handyman's price has gone (`turnId`): the host starts the
   * wait's clocks from it, the customer's one update and Ben's alert. Absent, nothing follows it.
   */
  quoteWaitSent?(
    file: CaseFile,
    wait: { jobId: string; versionId: string; turnId: string; sentAt: string },
  ): Promise<void>;
  /**
   * A reply answering a question of the customer's on a job has gone (`turnId`): where their quote
   * link is out, the host times its follow-ups again from this answer. Absent, nothing follows it.
   */
  /**
   * A reply went on a case with a job. `answers`: the model reported it answered a request the quote
   * follow-ups wait on; a reply to a customer who waited out a staff hold restarts them either way.
   */
  quoteAnswered?(
    file: CaseFile,
    answer: { jobId: string; turnId: string; answers: boolean; sources?: string[] },
  ): Promise<void>;
  /**
   * The nudge schedule (WP3: DBOS sleeps with cancellation on reply). `sent` starts the state's
   * schedule after a reply to a customer's turn; `replied` cancels the schedule a customer's new
   * turn answers. Absent, nothing nudges.
   */
  nudges?: {
    sent(
      file: CaseFile,
      from: { turnId: string; sentAt: string; nudges: StateConfigEntry['nudges']; afterNudge?: number },
    ): Promise<void>;
    replied(file: CaseFile): Promise<void>;
  };
  /** In place of `LEAD_MODEL`. */
  model?: string;
}

/**
 * The draft did not start because the model did not write it, with the HTTP status the provider
 * refused it with (null when it had none). Only such a failure is one that running again may cure.
 */
export class DraftModelError extends Error {
  constructor(
    message: string,
    readonly modelFailure: { status: number | null },
  ) {
    super(message);
  }
}

/** A draft run again on its own has no first pass: the lead was asked nothing, so it said and decided nothing. */
const NO_PASS: LeadTurnResult = {
  exit: 'answered',
  toolCalls: [],
  effects: [],
  reply: null,
  replyAutonomy: null,
  rationale: 'the draft was run again',
  outcome: 'silent',
  declined: false,
  decisions: [],
  calls: [],
  error: null,
};

/** The draft a ready case started, as the gate reads it. */
export interface ReadyDraft {
  versionId: string;
  openQuestions: Array<{ question: string; impact: string; field: string | null }>;
  /** The draft waits for the customer's answers; no handyman has it yet. */
  awaitingAnswers?: boolean;
}

/** A gate decision the turn made: its verdict on a ready case, or the quoter's reopen. */
export type LeadGateRecord =
  | { kind: 'verdict'; result: GateVerdict }
  | {
      kind: 'reopen';
      category: string | null;
      taxonomyVersion: number;
      reopened: readonly GateFieldRule[];
    };

/** One write of a turn's log: a pass's decisions under the config it ran on, or a gate record. */
export type LeadLogEntry =
  | { kind: 'decisions'; configVersion: number; skill: SkillId; decisions: LeadDecision[] }
  | { kind: 'gate'; decision: LeadGateRecord };

/** What the desk lends the lead turn: its one exit, its holds and its clock. */
export interface DeskHooks {
  now: Date;
  nudge?: { fromTurnId: string; nudge: number; workingHoursOnly: boolean };
  runId: string;
  jobId: string | null;
  /** Call-first is switched on: the call is offered before any photo ask (ruling 266). Absent with no call offer wired. */
  callFirst?: boolean;
  /**
   * The customer changed the work on this turn and the desk re-priced the quote before the reply:
   * the price stands (`unchanged`), there is a new one, sent as this turn's reply (`updated`), or the
   * new draft still waits to be approved (`repricing`). `confirm`: she asked about a
   * change and the desk re-prices only on her yes, so the reply asks her once. The case carries it,
   * so the reply says what is true.
   */
  repriced?: 'unchanged' | 'updated' | 'repricing' | 'confirm';
  /** With `confirm`: the change added work, which her sent quote has no line for, so the reply neither sends her link unasked nor says the price stands. */
  updatePending?: boolean;
  /** With `confirm`: the question was asked on an earlier message and still waits, so the reply answers and does not ask again. */
  updateAskedBefore?: boolean;
  /**
   * The draft owed to this turn is being run again by rule (`case.draft_retry`): the turn was read
   * and answered or covered by the holding line already, so the lead is asked nothing and only the
   * draft starts. A question the quoter has is still asked.
   */
  redraft?: boolean;
  /**
   * The message is a complaint the desk has already put on Ben's desk (the founder, 26 Nov 2026): the
   * lead answers it warmly in its own words and does not hand it over again.
   */
  complaintCarded?: boolean;
  /** The complaint went to the handyman who did the job, not Ben (the founder, 26 Nov 2026). */
  complaintWithHandyman?: { firstName: string | null };
  /** The questions the case router's model read in the customer's message, in their words. */
  questions?: readonly string[];
  /** The router read the customer's message as asking nothing, such as a thanks or a pause. */
  asksNothing?: boolean;
  /**
   * The turn is run again by rule: answered as the customer's own, but the first run's decisions, and
   * any reply it sent, are on record under the turn's id, so this run logs and sends under its run id.
   */
  rerun?: boolean;
  /**
   * A person holds the thread: the turn only drafts the reply for them. Nothing the model asks for
   * is applied to the case (no brief, stage, quote or close), so the draft has no effect until
   * they send it.
   */
  suggest?: boolean;
  /** The chat just went back from a staff hold: staff's promise is saved on this answer, and no other. */
  returned?: boolean;
  client: ModelClient;
  fileDeps: CaseFileDeps;
  send(input: {
    channel: ReplyChannel;
    window: WindowState;
    bubbles: RenderedBubble[];
    key: string;
    unansweredSince?: string;
    /** The web form enquiry turn this send acknowledges. */
    answersEnquiry?: string;
    template: { id: string; variables: Record<string, string> } | null;
  }): Promise<
    | { ok: true; turnId: string; channel: ReplyChannel; bubbles: RenderedBubble[] }
    | { ok: false; reason: string }
  >;
  /**
   * `proposal`: the send a `send_proposed` item holds for Ben to approve. `modelFailure`: the turn
   * failed at the model, with the HTTP status the provider refused it with (null when it had none),
   * so the desk decides on the number whether running it again can help.
   */
  hold(
    kind: HeldKind,
    why: string,
    onTop?: boolean,
    proposal?: SendProposal,
    modelFailure?: { status: number | null },
  ): void;
  /**
   * Puts the lead's flag on Ben's desk as a card that holds nothing, beside a reply that went (the
   * `lead_flag` reason: "without stopping the conversation"). Resolves false when no card could be
   * raised, and the flag is held instead. Absent, every flag is held.
   */
  card?(why: string): Promise<boolean>;
  log(line: string): void;
}

export interface LeadDeskOutcome {
  result: LeadTurnResult | null;
  sent: { turnId: string; channel: ReplyChannel; bubbles: RenderedBubble[]; window: WindowState } | null;
  /** Something was held for a person on this turn. */
  held: boolean;
  note: string;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Escalations a person reads first: put on top of the desk. */
const ON_TOP = new Set(['complaint', 'legal', 'abuse', 'minor']);

const TEXT_REMINDER = 'call_request';

/** Whether the text reminder is the message this schedule counts from (Ben approved it) or went after it. */
function textReminderWent(file: CaseFile, fromTurnId: string): boolean {
  const from = file.turns.findIndex((t) => t.id === fromTurnId);
  if (from < 0) return false;
  const since = new Set(file.turns.slice(from).map((t) => t.id));
  return file.sends.some((s) => s.templateId === TEXT_REMINDER && !!s.turnId && since.has(s.turnId));
}

/**
 * The reminder of the request that followed a call, in approved words with no model call, under the
 * ladder's level for a nudge. A call opens no window and WhatsApp may refuse the number, so no words
 * of the agent's own can go and none of its templates says this truthfully. On WhatsApp the approved
 * video request goes as it is, once: a photo or video is asked for and reminded once, as in the
 * agent's own messages. To a mobile WhatsApp has refused (`byText`) a text goes instead, once,
 * offering a call or taking the details by reply, as a text carries no video.
 */
async function postCallReminder(
  file: CaseFile,
  party: Party,
  leadCase: LeadCase,
  lead: LeadDeskDeps,
  hooks: DeskHooks,
  nudge: NonNullable<DeskHooks['nudge']>,
  configVersion: number,
  byText: boolean,
): Promise<LeadDeskOutcome> {
  const ref = { turnId: null, runId: hooks.runId, jobId: hooks.jobId, configVersion };
  const ineligible = textReminderWent(file, nudge.fromTurnId)
    ? 'the text reminder after the call has gone'
    : byText && party.prefersText
      ? 'they asked for text only, and the text reminder offers a call'
      : !byText && mediaAsksIn(leadCase.thread) > 1
        ? 'the video request has been reminded once already'
        : null;
  if (ineligible) {
    await lead.recordDecisions(file, ref, [
      {
        action: 'turn.nudge_ineligible',
        tool: null,
        arguments: {},
        autonomy: 'auto',
        rationale: ineligible,
        step: 1,
      },
    ]);
    return { result: null, sent: null, held: false, note: ineligible };
  }
  const autonomy = (await lead.ports(file, leadCase).autonomy?.('nudge')) ?? launchAutonomy('nudge');
  await lead.recordDecisions(file, ref, [
    {
      action: 'turn.post_call_reminder',
      tool: null,
      arguments: { nudge: nudge.nudge },
      autonomy,
      rationale: `nothing has come back since the request after the call, and ${
        byText ? 'WhatsApp has refused the number' : 'the window is shut'
      }`,
      step: 1,
    },
  ]);
  if (autonomy === 'never')
    return { result: null, sent: null, held: false, note: 'the autonomy ladder has nudge at never' };
  const channel: ReplyChannel = byText ? 'sms' : 'whatsapp';
  const window = windowOf(party, channel, hooks.now);
  const template = {
    id: byText ? TEXT_REMINDER : 'video_request',
    variables: { '1': greetingFirstName(party.name) ?? 'there' },
  };
  const body = filled(template.id, template.variables);
  const bubbles: RenderedBubble[] = [{ text: body, gapMs: 0 }];
  const key = `${nudge.fromTurnId}:lead:nudge:${nudge.nudge}`;
  if (autonomy === 'approve') {
    hooks.hold(
      'send_proposed',
      `send_proposed: the autonomy ladder has this nudge at approve, so Ben approves it before it goes (${key})`,
      false,
      {
        channel,
        body,
        template,
        runId: hooks.runId,
        key,
        unansweredSince: nudge.fromTurnId,
        nudge: nudge.nudge,
      },
    );
    return { result: null, sent: null, held: true, note: 'the reminder waits for Ben to approve it' };
  }
  const sent = await hooks.send({
    channel,
    window,
    template,
    bubbles,
    key,
    unansweredSince: nudge.fromTurnId,
  });
  if (!sent.ok) {
    if (sent.reason === 'outside working hours')
      return { result: null, sent: null, held: false, note: sent.reason };
    hooks.hold('send_refused', `the reminder after the call was not sent: ${sent.reason}`);
    return { result: null, sent: null, held: true, note: `the reminder was refused (${sent.reason})` };
  }
  const outbound = file.turns.find((t) => t.id === sent.turnId);
  if (outbound) outbound.nudgeFromTurnId = nudge.fromTurnId;
  return { result: null, sent: { ...sent, window }, held: false, note: 'reminder after a call sent' };
}

/** A template's words with its variables filled, as the record keeps them. */
function filled(templateId: string, variables: Record<string, string>): string {
  const body = APPROVED_TEMPLATES[templateId]?.body ?? '';
  return body.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => variables[n] ?? '');
}

/** The neutral topic of a template's job slot when the case has no job title (`resolveApprovedTemplate`). */
const NO_TOPIC = 'your job';

/**
 * The job as a template's topic: the case's short job title ("your light shade"), or the neutral
 * "your job" when none is known or the title reads like a message rather than a title. Never the
 * customer's own words: rulings 49 and 58 keep the approved wording unchanged and fill a template's
 * variables only truthfully. The gate holds the same line for every sender (`carriesCustomerWords`).
 */
export function jobTopic(file: Pick<CaseFile, 'job'>): string {
  const title = file.job.type?.trim().replace(/\s+/g, ' ') ?? '';
  if (!title || /[\n.!?]/.test(title) || title.split(' ').length > 6) return NO_TOPIC;
  const lower = /^[A-Z][a-z]/.test(title) ? title[0]!.toLowerCase() + title.slice(1) : title;
  if (/^(?:your|the|a|an)\s/i.test(lower)) return lower;
  return `your ${lower.replace(/^my\s/i, '')}`;
}

const RE_DRAFT_WORDS = /quote|price|pric|cost|send .* over/i;

/**
 * The reply with every sentence that says the quote will follow taken out, as for a quote still
 * with Ben: nothing about where it has got to or when it comes. Empty when that was all it said.
 */
export function withoutQuotePromise(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        // A video ask that says why ("so we can price it without a visit") promises no quote.
        .filter(
          (sentence) =>
            !RE_DRAFT_WORDS.test(sentence) ||
            (RE_MEDIA_ASK.test(sentence) && !RE_QUOTE_PROMISE.test(sentence)),
        )
        .join(' '),
    )
    .filter(Boolean)
    .join('\n\n');
}

/** A sentence that asks a tenant for their days or names who the price goes to: both wait for the home. */
const RE_PAYER_OR_DAYS =
  /\blandlords?\b|\bwhich\s+days?\b|\bwhat\s+days?\b|\bdays?\b.*\b(?:you(?:'re|\u2019re| are)|free|in)\b|\byou(?:r|(?:'re|\u2019re| are))?\s+availab|\bwhen\b.*\bavailab/i;

/** The reply with the sentences that ask for the tenant's days or name the payer taken out. */
export function withoutPayerOrDays(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        .filter((sentence) => !RE_PAYER_OR_DAYS.test(sentence))
        .join(' '),
    )
    .filter(Boolean)
    .join('\n\n');
}

/** The reply with every sentence that says when the quote is coming taken out. */
export function withoutQuoteTiming(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        .filter((sentence) => !RE_QUOTE_COMING.test(sentence))
        .join(' '),
    )
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The reply with the wait line said in place of its own words for when the quote is coming: the
 * first sentence that says so ("We'll get your price over shortly.") becomes the line, and any
 * later one is dropped. What else the reply says about the quote (how it arrives, what it covers)
 * stays, and the reply has no more bubbles than it had. A reply that never said when ends on the line.
 */
export function withQuoteWait(text: string, line: string, promise = RE_QUOTE_PROMISE): string {
  let said = false;
  const bubbles = text
    .split(/\n\s*\n/)
    .map((bubble) =>
      sentencesOf(bubble)
        .flatMap((sentence) => {
          if (!promise.test(sentence)) return [sentence];
          if (said) return [];
          said = true;
          return [line];
        })
        .join(' '),
    )
    .filter(Boolean);
  if (said) return bubbles.join('\n\n');
  // Nothing to replace: its own last bubble while the reply has room for one, else the end of the last.
  if (bubbles.length < BUBBLE_CEILING) return [...bubbles, line].join('\n\n');
  return [...bubbles.slice(0, -1), `${bubbles.at(-1)} ${line}`].join('\n\n');
}

export { TENANT_DAYS_ASK_LINE };
export const TENANT_PRICE_SENDING_LINE =
  "We're sending the price to your landlord and will tell you when it's booked.";
export const TENANT_PRICE_SENT_LINE = "The price is with your landlord and we'll tell you when it's booked.";
export const TENANT_PHOTO_ASK_LINE = 'A photo of it would help too, if you can send one.';

const RE_PRICE_SENDING =
  /\b(?:we['’](?:re|ll)|we (?:are|will))\s+(?:now\s+)?(?:be\s+)?send(?:ing)?\s+(?:the |your |a )?(?:price|quote)\b/i;

interface TenantStands {
  priceSent: boolean;
  daysKnown: boolean;
  /** Nobody can be offered the job yet, so the price is not on its way to anybody. */
  nobodyFree: boolean;
  readied: boolean;
  photoWanted: boolean;
}

/**
 * A tenant is never sent a price, so words that promise them one say where their repair stands
 * instead. Without their days nothing goes to the landlord, so saying it is going is untrue too.
 *
 * The turn that readies the job asks for the days whatever the reply says: the send tool refuses a
 * question on that turn, and without the days the landlord never gets the price. A photo still
 * missing is asked for there too, in words that are no second question.
 *
 * A reply the channel cannot carry is held whole, so what was added must fit: the photo line is
 * given up first, then the reply's own trailing sentences.
 */
function tenantRepairWords(text: string, stands: TenantStands, fits: (said: string) => boolean): string {
  const daysDue = !stands.priceSent && !stands.daysKnown;
  const held = !stands.priceSent && stands.daysKnown && stands.nobodyFree;
  const line = stands.priceSent
    ? TENANT_PRICE_SENT_LINE
    : daysDue
      ? TENANT_DAYS_ASK_LINE
      : held
        ? QUOTE_WAIT_NO_HANDYMAN_LINE
        : TENANT_PRICE_SENDING_LINE;
  const untrue =
    daysDue || held
      ? new RegExp(`${RE_QUOTE_PROMISE.source}|${RE_PRICE_SENDING.source}`, 'i')
      : RE_QUOTE_PROMISE;
  if (!untrue.test(text) && !(daysDue && stands.readied)) return text;
  const said = withQuoteWait(text, line, untrue);
  if (daysDue && stands.readied && stands.photoWanted && !RE_MEDIA_ASK.test(said)) {
    const withPhoto = withQuoteWait(said, TENANT_PHOTO_ASK_LINE, RE_NOTHING);
    if (fits(withPhoto)) return withPhoto;
  }
  if (fits(said)) return said;
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => sentencesOf(paragraph).filter((sentence) => !untrue.test(sentence)));
  for (;;) {
    const rest = paragraphs
      .map((sentences) => sentences.join(' '))
      .filter(Boolean)
      .join('\n\n');
    const shorter = rest ? withQuoteWait(rest, line, RE_NOTHING) : line;
    if (!rest || fits(shorter)) return shorter;
    paragraphs.findLast((sentences) => sentences.length)?.pop();
  }
}

const RE_NOTHING = /(?!)/;

const hasTenantDays = (notes: Readonly<Record<string, unknown>> | undefined): boolean =>
  Object.keys(notes ?? {}).some((key) => key.split('__')[0] === TENANT_DAYS_NOTE);

const briefWords = (leadCase: LeadCase, key: string): string | null => {
  const value = leadCase.brief.fields[key]?.value;
  return typeof value === 'string' && value.trim() ? value : null;
};

/** What makes this case tree work (rule K9): the tree pages' marker on a customer message, or their words. */
const treeWorkIn = (leadCase: LeadCase): string | null =>
  treeWorkAsked(
    leadCase.thread.filter((m) => m.from === 'customer').map((m) => m.text),
    [briefWords(leadCase, 'job_type') ?? '', leadCase.jobType ?? ''],
  );
const isTreeCase = (leadCase: LeadCase): boolean => treeWorkIn(leadCase) !== null;

function applyEffect(
  file: CaseFile,
  effect: LeadEffect,
  leadCase: LeadCase,
  hooks: DeskHooks,
  ready: boolean,
  factsSince: number,
): boolean {
  const turnIdOf = (n: number) => turnsAsRead(file)[n - 1]?.id ?? null;
  switch (effect.kind) {
    case 'brief': {
      // The turn's facts begin at `factsSince`: a key and value the turn already wrote is not written again.
      const refused = recordLeadBrief(file, effect, leadCase.thread, turnIdOf, hooks.fileDeps, factsSince);
      for (const r of refused) hooks.log(`lead agent: a brief field was not kept (${r})`);
      return false;
    }
    // Already kept on the party before any effect moves (`apply`).
    case 'customer_name':
    case 'offer_mention':
      return false;
    case 'context': {
      const said = effect.signals.flatMap((signal) => {
        const turnId = turnIdOf(signal.evidence_message);
        return turnId
          ? [{ kind: signal.kind, quote: signal.quote, confidence: signal.confidence, turnId }]
          : [];
      });
      for (const r of recordSaidContext(file, said, hooks.fileDeps))
        hooks.log(`lead agent: a customer context signal was not kept (${r})`);
      return false;
    }
    case 'transition': {
      // A proposal on a quiet case never reaches here: it is closed by rule (`quietToClose`).
      if (effect.autonomy === 'approve') {
        hooks.hold(
          'not_serviceable_proposed',
          `the lead agent proposes closing this case as ${effect.to}; Ben approves it before the case closes`,
        );
        return true;
      }
      // The job and where it is, as the brief holds them, are the record's job and location.
      file.job.type ??= briefWords(leadCase, 'job_type') ?? (isTreeCase(leadCase) ? 'tree work' : null);
      file.job.location ??= briefWords(leadCase, 'postcode') ?? briefWords(leadCase, 'location');
      // A first contact is scoped before it is ready: the stages walk forward one at a time.
      if (file.stage === 'first_contact')
        setStage(file, 'scoping', 'the lead agent is scoping in chat', hooks.fileDeps);
      const moved = setStage(
        file,
        'ready',
        'the lead agent moved the case on: the gate passed',
        hooks.fileDeps,
      );
      if (!moved.ok) {
        hooks.hold('lead_turn_failed', `the case did not move to ready: ${moved.reason}`, true);
        return true;
      }
      // A ready case never reaches Ben (the founder's decision of 18 Nov 2026): the quoter drafts it, but tree work
      // (rule K9), which `startDraft` holds for Ben's hand price. With no quoter wired
      // the fault is the host's, logged for engineering, and the conversation goes on.
      if (!ready) hooks.log('lead agent: the case is ready to quote and no quote agent is wired');
      return false;
    }
    case 'offer_call':
      return false;
    case 'record_response':
      // A yes or no said in chat is answered by pointing at the quote page, where acceptance is; it
      // never reaches Ben (the founder's decision of 18 Nov 2026).
      hooks.log(
        `lead agent: the customer said ${effect.response} in chat about ${effect.lineIds.length} line(s) of quote ${effect.quoteRef}; acceptance is on the quote page`,
      );
      return false;
    // A flag is a note, never a hold: the caller puts it on Ben's activity list (`noted`).
    case 'flag_human':
      return false;
    case 'escalate':
      return true;
    case 'home_issue':
    case 'homes_link':
    case 'landlord_ask':
      return false;
    case 'reply':
      return false;
  }
}

/** Whether something of this case's is a person's: a matter held for them, or one this turn hands to Ben. */
function personsMatter(file: CaseFile, effects: readonly LeadEffect[], said: string | null): boolean {
  if (file.held.length) return true;
  if (effects.some((e) => e.kind === 'escalate')) return true;
  // Stress or anger is raised after the turn's effects (ruling 238), too late for a case already closed.
  return !!(said && (stressMatch(said) || angerMatch(said)));
}

/**
 * Whether a turn-away the autonomy ladder holds at approve may close by rule all the same: the case
 * is still being scoped in chat, nothing quoted, booked or paid for, and nothing on it is a person's
 * (the founder, 23 Nov 2026: closing a quiet case needs no approval).
 */
export function quietToClose(
  file: CaseFile,
  leadCase: LeadCase,
  effects: readonly LeadEffect[],
  said: string | null,
): boolean {
  if (leadCase.state !== 'chat_scoping' || leadCase.quote) return false;
  return !personsMatter(file, effects, said);
}

/**
 * Close the case as work we do not do: the job moves through the ports and the conversation is
 * closed. `why` says by what rule: the ladder has the move at auto, or the case is quiet
 * (`quietToClose`). A job that does not move is proposed to Ben instead.
 * Returns whether something was held.
 */
async function closeNotServiceable(
  file: CaseFile,
  leadCase: LeadCase,
  lead: LeadDeskDeps,
  hooks: DeskHooks,
  why: string,
): Promise<boolean> {
  const move = lead.ports(file, leadCase).transitionStage;
  try {
    if (!move) throw new Error('no job transition is wired');
    await move('not_serviceable');
  } catch (error) {
    hooks.hold(
      'not_serviceable_proposed',
      `the lead agent closed this case as not_serviceable and the job did not move (${messageOf(error)}); Ben approves it before the case closes`,
    );
    return true;
  }
  const closed = closeFile(file, 'done', { why }, hooks.fileDeps);
  if (closed.ok) return false;
  hooks.hold('lead_turn_failed', `the case did not close as not_serviceable: ${closed.reason}`, true);
  return true;
}

/** Run the lead agent on one turn of the conversation. Never throws for the model: a failed turn is held. */
/**
 * A returning customer's yes to the lead's own "same address as last time?" (answers 220 and 224,
 * golden conversation 140): their earlier job's postcode is carried onto this case as the Person
 * context's location, never shown to a model or spoken back, and the yes copies it into the job as
 * the Scoping lane's `confirmSameAddress` does. Only a turn whose own words affirm, answering the
 * last thing we sent, on a case with no postcode of its own.
 */
async function confirmedSameAddress(
  file: CaseFile,
  turn: Turn,
  party: Party,
  lead: LeadDeskDeps,
  hooks: DeskHooks,
): Promise<void> {
  if (!lead.earlierLocation || fullPostcodeIn(file.job.location)) return;
  if (!RE_AFFIRMS.test(turn.body) || /\b(?:no|not|different|new address|moved)\b/i.test(turn.body)) return;
  const at = file.turns.findIndex((t) => t.id === turn.id);
  const asked = file.turns
    .slice(0, at < 0 ? file.turns.length : at)
    .findLast((t) => t.direction === 'outbound');
  if (!asked || !/\bsame address\b[^?\n]*\?/i.test(asked.body)) return;
  if (!carriedLocation(file)) {
    const earlier = await lead.earlierLocation(file);
    if (!earlier) return;
    startFromPerson(
      file,
      {
        personId: party.personId,
        viaKey: party.canonical,
        viaChannel: turn.channel,
        items: [{ kind: 'location', ref: earlier.caseId, label: earlier.postcode, status: null, at: null }],
      },
      hooks.fileDeps,
    );
  }
  const rec = confirmSameAddress(file, turn, 'agent:lead', hooks.fileDeps);
  if (!rec.ok) hooks.log(`lead agent: the same-address confirmation was not written (${rec.reason})`);
}

/** A flag that goes to Ben's activity list. A new job is its own case, and says itself there. */
const noted = (file: CaseFile, effect: LeadEffect): effect is Extract<LeadEffect, { kind: 'flag_human' }> =>
  effect.kind === 'flag_human' &&
  effect.reason !== 'new_job' &&
  // A photo the desk could not describe is on Ben's list already, from the intake: one card, not two.
  !(
    effect.reason === 'media_review' &&
    file.held.some((item) => item.reason.startsWith('customer_media_review:'))
  );

const QUOTE_THING =
  '(?:an? )?(?:(?:rough|free|quick|ballpark) )?(?:quote|quotation|price|estimate|idea of (?:the )?(?:price|cost))';
const PRICED_THING = '(?:it|that|this|they|it all|that all|the job|the work|the lot)';
const PRICE_ASKS = [
  `how much(?: (?:roughly|approx(?:imately)?|ish))?(?: (?:is|was|would|will|does|do) ${PRICED_THING})?(?: (?:be|cost|come to))?(?: (?:roughly|approx(?:imately)?|ish))?`,
  `what(?:'s| is| would be| will be) (?:the|your)(?: (?:rough|total|ballpark))? (?:price|cost|quote|total)`,
  `what (?:would|will|does|do) ${PRICED_THING} cost`,
  `(?:can|could|may) (?:i|we) (?:please )?(?:get|have) ${QUOTE_THING}`,
  `(?:can|could|would) you (?:please )?(?:give|send) (?:me|us) ${QUOTE_THING}`,
  `(?:can|could|would) you (?:please )?(?:quote|price)(?: (?:me|us|it|that|this|them|the job|the work))?`,
];
/**
 * A question that asks only the price, or for a quote, of the work: the quote answers it by going.
 * Fails closed: a purpose after it ("to fit three doors") may name the work but join no other ask, so
 * "how much, and do you do weekends" or "does the price include materials" is never one.
 */
const RE_PRICE_ONLY_ASK = new RegExp(
  `^(?:${PRICE_ASKS.join('|')})(?: (?:for|to|on) (?!.*\\b(?:and|also|or|plus|too|as well|includ\\w*|vat|deposit|extra)\\b).+?)?(?: please)?$`,
  'i',
);
const askedOnlyThePrice = (question: string): boolean =>
  RE_PRICE_ONLY_ASK.test(
    question
      .toLowerCase()
      .replace(/[’`]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[\s?.!]+$/, '')
      .replace(/^(?:(?:hi|hello|hey|so|and|ok|okay|also|just)\b[,\s]*)+/, ''),
  );

/**
 * The flag Ben gets for what else the customer asked on the turn, which nothing we sent answered:
 * the quote went in its fixed words or waits to go in them, or its draft waits to be run again. A new
 * web form's first turn is the usual case of the first two: the WhatsApp window is shut, so the lead
 * may stage only the approved acknowledgement, and no words of its own ride in the quote. The case
 * router's reading names the questions (`DeskHooks.questions`).
 */
const unansweredNote = (since: string, questions: readonly string[] = []): string | null => {
  const open = questions.filter((question) => !askedOnlyThePrice(question));
  return open.length
    ? `${since} nothing we sent answered what the customer asked: ${open.map((question) => `"${question}"`).join(', ')}`
    : null;
};

/**
 * The last word on a handyman's name before the lead's words leave (ruling 276): whatever the turn
 * put together, words naming a handyman who has not accepted this job are held for Ben, never sent.
 * An open offer is not an acceptance. Returns why they are held, ending on `unsent`.
 */
async function handymanNameHold(
  file: CaseFile,
  party: Party,
  lead: LeadDeskDeps,
  leadCase: LeadCase,
  words: string,
  unsent?: string,
): Promise<string | null> {
  const roster = await lead.ports(file, leadCase).handymen?.();
  if (!roster) return null;
  const named = unacceptedHandymanNamed(words, {
    ...rosterFor(roster, leadCase),
    customer: roster.customer ?? party.name,
  });
  return named ? unacceptedHandymanHold(named, roster, unsent) : null;
}

/** What a reply of the lead's that went leaves on the case: its presentation receipt and any call it offered. */
function recordReplyWent(
  file: CaseFile,
  party: Party,
  hooks: DeskHooks,
  result: LeadTurnResult,
  sent: { turnId: string; bubbles: RenderedBubble[] },
): void {
  const receipt = file.context?.presentations?.find((r) => r.id === `presentation:${hooks.runId}`);
  if (receipt) receipt.replyTurnId = sent.turnId;
  const offer = result.effects.find((e) => e.kind === 'offer_call');
  if (
    offer?.kind === 'offer_call' &&
    sent.bubbles.some((b) => sentencesOf(b.text).some((s) => isCallInvitation(s, offer.when)))
  ) {
    recordOffer(file, {
      at: hooks.now,
      turnId: sent.turnId,
      nowOffered: true,
    });
    party.callOffered = true;
  }
}

/**
 * The lead's answer, sent on its own where the quote went by text or email. It is the desk's own
 * reply, so the gate decides how it reaches them (never as a text to a number that never texted,
 * ruling 34), and one that cannot go is Ben's.
 */
async function answerBesideQuote(
  file: CaseFile,
  turn: Turn,
  party: Party,
  lead: LeadDeskDeps,
  leadCase: LeadCase,
  hooks: DeskHooks,
  key: string,
  answer: string,
  result: LeadTurnResult,
  quoted: LeadDeskOutcome,
): Promise<LeadDeskOutcome> {
  const unsent = (kind: 'send_refused' | 'reply_not_rendered', why: string): LeadDeskOutcome => {
    hooks.hold(kind, why);
    return {
      ...quoted,
      // The quote alone answers nothing they asked, so no request is closed as answered by it.
      result: {
        ...result,
        requestOutcomes: result.requestOutcomes?.filter(
          (o) => o.outcome === 'human' || o.outcome === 'action',
        ),
      },
      held: true,
      note: `lead agent: the quote went; ${why}`,
    };
  };
  const channel: ReplyChannel = leadReplyChannel(turn.channel, party);
  const rendered = render(channel, answer, { name: party.name });
  if (!rendered.ok)
    return unsent(
      'reply_not_rendered',
      `the lead's answer beside the quote could not be rendered (${rendered.reason})`,
    );
  const named = await handymanNameHold(
    file,
    party,
    lead,
    leadCase,
    answer,
    'the quote went and this answer did not',
  );
  if (named) return unsent('send_refused', named);
  const window = windowOf(party, channel, hooks.now);
  const sent = await hooks.send({ channel, window, bubbles: rendered.bubbles, key, template: null });
  if (!sent.ok)
    return unsent('send_refused', `the lead agent's answer beside the quote was not sent: ${sent.reason}`);
  recordReplyWent(file, party, hooks, result, sent);
  return { ...quoted, sent: { ...sent, window } };
}

/** What the one rewrite of a refused reply may use: it reads and replies, and does nothing else. */
const REWRITE_TOOLS: ReadonlySet<string> = new Set([
  'send_message',
  'business_facts',
  'check_area',
  'propose_slots',
  'read_quote',
  'read_case_notes',
]);

/** The gate's refusals that are about what a message says. */
const REFUSED_WORDS = /^(?:empty|personal_contact):/;

/**
 * The quote went as the turn's reply (`LeadPorts.deliverQuote`): it is kept on the conversation and
 * the state's nudges start from it, as from any reply to the customer's turn.
 */
async function quoteWentAsReply(
  file: CaseFile,
  turn: Turn,
  party: Party,
  lead: LeadDeskDeps,
  hooks: DeskHooks,
  trigger: LeadTrigger,
  result: LeadTurnResult,
  held: boolean,
  delivery: QuoteDelivery,
): Promise<LeadDeskOutcome> {
  const note = 'lead agent: the quote went as the reply';
  const sent = delivery.sent;
  if (!sent) return { result, sent: null, held, note: `${note}; it had gone already` };
  const channel: ReplyChannel =
    sent.channel === 'sms' || sent.channel === 'email' ? sent.channel : 'whatsapp';
  const window = windowOf(party, channel, hooks.now);
  // The quote message is what we said on this turn, so the conversation keeps it like any reply: the
  // case router's latest words, the lead's thread and the desk's last words all read it (the live
  // golden 220 of 26 Nov 2026 routed her next message against a thread that ended on our question).
  if (!file.turns.some((t) => t.id === sent.turnId)) {
    const last = file.turns[file.turns.length - 1];
    const at = new Date(Math.max(hooks.now.getTime(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
    const kept = appendTurn(
      file,
      {
        id: sent.turnId,
        at,
        channel,
        direction: 'outbound',
        partyId: party.personId,
        kind: 'text',
        body: sent.body,
        media: [],
        runId: hooks.runId,
        approver: DESK_APPROVER,
      },
      hooks.fileDeps,
    );
    if (!kept.ok)
      hooks.log(`lead agent: the quote message was not kept on the conversation (${kept.reason})`);
  }
  if (trigger === 'inbound' || hooks.redraft) {
    const current = leadCaseOf(file, turn, party, {
      now: hooks.now,
      jobId: hooks.jobId,
      callFirst: hooks.callFirst,
    });
    const next = await lead.config((lead.enrich ? await lead.enrich(file, current) : current).state);
    if (next?.nudges.length)
      await lead.nudges
        ?.sent(file, { turnId: sent.turnId, sentAt: hooks.now.toISOString(), nudges: next.nudges })
        .catch((error: unknown) =>
          hooks.log(`lead agent: the nudge schedule did not start (${messageOf(error)})`),
        );
  }
  return {
    result,
    sent: {
      turnId: sent.turnId,
      channel,
      bubbles: [{ text: sent.body, gapMs: 0 }],
      window,
    },
    held,
    note,
  };
}

/**
 * A draft for a chat staff hold changes nothing: the ports that write to a quote, the stage, the home or the
 * knowledge gaps are absent, so those tools refuse, and only the reply is staged for a person.
 */
const DRAFT_ONLY_PORTS = {
  nameQuote: undefined,
  transitionStage: undefined,
  deliverQuote: undefined,
  knowledgeGap: undefined,
  recordHomeIssue: undefined,
  landlordChanges: undefined,
} as const;

/**
 * The lead's turn, with its notes put on Ben's activity list once the reply's fate is known: every
 * flag is a note that holds nothing, reply or none (the `lead_flag` reason). A note nobody could
 * keep is held instead, so it is not lost. What they asked on a turn whose draft waits for its
 * retries, and the lead's own words did not reply to, is such a note too.
 */
export async function leadDeskTurn(
  file: CaseFile,
  turn: Turn,
  party: Party,
  leadDeps: LeadDeskDeps,
  hooks: DeskHooks,
  trigger: LeadTrigger = 'inbound',
): Promise<LeadDeskOutcome> {
  // A draft for a chat staff hold changes nothing, so every port that writes is absent for the whole
  // turn, delivery included, and only its reply is staged.
  const lead: LeadDeskDeps = hooks.suggest
    ? { ...leadDeps, ports: (f, c) => ({ ...leadDeps.ports(f, c), ...DRAFT_ONLY_PORTS }) }
    : leadDeps;
  const flags: string[] = [];
  const awaitingDraft: string[] = [];
  // A draft for a chat staff hold records nothing on the case.
  if (!hooks.suggest) recordCustomerPicture(file, [], hooks.fileDeps);
  const outcome = await leadTurn(file, turn, party, lead, hooks, trigger, flags, awaitingDraft);
  // The customer context is read afresh on each customer turn: the shadow version records it for Ben
  // and changes nothing the customer sees.
  if (trigger === 'inbound' && !hooks.suggest) readCaseContext(file, hooks.fileDeps);
  let held = outcome.held;
  // An approved template answers no question. With no words of the lead's gone, Ben's draft card waits
  // for the retries and the quote a retry sends reads no question: this is the one time he can be told.
  const answered = !!outcome.sent && !outcome.result?.reply?.template;
  for (const why of [...flags, ...(answered ? [] : awaitingDraft)]) {
    if (hooks.card && (await hooks.card(why))) continue;
    hooks.hold('lead_flag', why);
    held = true;
  }
  return { ...outcome, held };
}

async function leadTurn(
  file: CaseFile,
  turn: Turn,
  party: Party,
  lead: LeadDeskDeps,
  hooks: DeskHooks,
  trigger: LeadTrigger,
  flags: string[],
  awaitingDraft: string[],
): Promise<LeadDeskOutcome> {
  const scopedAt = file.benMarkedScoped?.at;
  // Decisions are logged once a key: under the turn's id, a rerun's would be dropped as the first run's.
  const loggedTurnId = trigger === 'inbound' && !hooks.rerun ? turn.id : null;
  const factsSince = file.facts.length;
  if (trigger === 'inbound' && !hooks.suggest) await confirmedSameAddress(file, turn, party, lead, hooks);
  const read = leadCaseOf(file, turn, party, {
    now: hooks.now,
    jobId: hooks.jobId,
    callFirst: hooks.callFirst,
  });
  // A reply to this turn covers every earlier message of theirs on the case by position
  // (`coveredByReply` in @handy-os/desk), so none of them counts against the link it will find.
  if (trigger === 'inbound')
    read.answering = [
      ...new Set([
        ...file.turns
          .filter((t) => t.direction === 'inbound' && t.partyId === turn.partyId)
          .flatMap(messagesOf),
        ...messagesOf(turn),
      ]),
    ];
  const enriched = lead.enrich ? await lead.enrich(file, read) : read;
  const repricedCase: LeadCase =
    hooks.repriced && enriched.quote
      ? {
          ...enriched,
          quote: {
            ...enriched.quote,
            ...(hooks.repriced === 'repricing'
              ? // A re-priced draft held for a person's check is not on its way by itself.
                { link: enriched.quote.link === 'frozen' ? ('frozen' as const) : ('repricing' as const) }
              : hooks.repriced === 'confirm'
                ? {
                    change: 'confirm' as const,
                    ...(hooks.updatePending ? { updatePending: true } : {}),
                    ...(hooks.updateAskedBefore ? { updateAskedBefore: true } : {}),
                  }
                : {
                    // A tenant's repair has no link of theirs to open.
                    ...(enriched.tenantRepair ? {} : { link: 'open' as const }),
                    change: hooks.repriced,
                  }),
          },
        }
      : enriched;
  const leadCase: LeadCase = hooks.complaintCarded
    ? {
        ...repricedCase,
        complaintCarded: true,
        ...(hooks.complaintWithHandyman ? { complaintWithHandyman: hooks.complaintWithHandyman } : {}),
      }
    : repricedCase;
  if (trigger === 'released' && !hooks.redraft) {
    const release = file.releases.find((r) => `released_${r.itemId}` === hooks.runId);
    if (!release?.itemId) throw new Error('the released question is missing');
    const source = turnsAsRead(file).findIndex((t) => t.id === turn.id);
    leadCase.releasedQuestion = {
      itemId: release.itemId,
      message: source < 0 ? null : source + 1,
      asked: release.asked ?? turn.body,
      answer: release.words,
      approver: release.approver,
      at: release.at,
    };
  }
  if (hooks.suggest) leadCase.draftOnly = true;
  // The failed run handed the turn's ask to a person on the item the rule has taken back. This run
  // serves it again, so the lead can report it answered as on the turn itself.
  if (hooks.rerun) {
    const retaken = new Set(file.releases.filter(isModelRetry).map((r) => r.itemId));
    leadCase.requests = [
      ...(leadCase.requests ?? []),
      ...(file.requests ?? [])
        .filter(
          (r) => r.turnId === turn.id && r.outcome === 'human' && !!r.evidenceId && retaken.has(r.evidenceId),
        )
        .map(({ id, intent, words }) => ({ id, intent, words })),
    ];
  }

  if (trigger === 'released' && !hooks.redraft && !leadCase.window.open) {
    const channel: ReplyChannel =
      turn.channel === 'sms' || turn.channel === 'email' ? turn.channel : 'whatsapp';
    const window = windowOf(party, channel, hooks.now);
    // The topic is the job's short title, never the question the customer asked (the held item's
    // `asked`, the turn's body): those are their words, not ours (rulings 49 and 58).
    const template = {
      id: 'answer_ready_reopen_v1',
      variables: { '1': greetingFirstName(party.name) ?? 'there', '2': jobTopic(file) },
    };
    const sent = await hooks.send({
      channel,
      window,
      template,
      key: hooks.runId,
      bubbles: [{ text: filled(template.id, template.variables), gapMs: 0 }],
    });
    if (!sent.ok) throw new Error(`released reply was not sent: ${sent.reason}`);
    return {
      result: null,
      sent: { ...sent, window },
      held: false,
      note: 'released question: reopening template sent',
    };
  }
  // A landlord with a repair price waiting reads it back in any state.
  const configFor = async (c: LeadCase) => {
    let entry = await lead.config(c.state);
    // The answer on the chat's return saves the promise staff made, even in a state with no brief tool.
    if (entry && !hooks.suggest && hooks.returned && staffPromisePending(c)) {
      c.staffReturn = true;
      if (!entry.tools.includes('update_brief')) {
        entry = { ...entry, tools: [...entry.tools, 'update_brief' as const] };
        c.staffPromiseOnly = true;
      }
    }
    return entry && c.landlordRepairs && !c.quote
      ? {
          ...entry,
          tools: [...new Set([...entry.tools, 'read_quote' as const])],
          nudges: repairPriceReply(c) ? [] : entry.nudges,
        }
      : entry;
  };
  const config = hooks.redraft ? null : await configFor(leadCase);
  if (!config && !hooks.redraft) {
    await lead.recordDecisions(
      file,
      {
        turnId: loggedTurnId,
        runId: hooks.runId,
        jobId: hooks.jobId,
        configVersion: 0,
      },
      [
        {
          action: 'turn.missing_config',
          tool: null,
          arguments: {},
          autonomy: 'auto',
          rationale: 'the state config is missing',
          step: 1,
        },
      ],
    );

    hooks.hold(
      'lead_turn_failed',
      `the state config has no entry for ${leadCase.state}; nothing was sent`,
      true,
    );
    return { result: null, sent: null, held: true, note: `no state config for ${leadCase.state}` };
  }
  if (config && hooks.nudge && !config.nudges[hooks.nudge.nudge - 1]) {
    await lead.recordDecisions(
      file,
      { turnId: null, runId: hooks.runId, jobId: hooks.jobId, configVersion: config.version },
      [
        {
          action: 'turn.nudge_ineligible',
          tool: null,
          arguments: {},
          autonomy: 'auto',
          rationale: 'the current state has no matching nudge',
          step: 1,
        },
      ],
    );
    return { result: null, sent: null, held: false, note: 'the current state has no matching nudge' };
  }
  if (config && hooks.nudge && leadCase.state === 'chat_scoping') {
    const afterCall = !!turn.runId?.startsWith('post-call:');
    const byText = afterCall && turn.channel !== 'email' && !!(await lead.refusedMobile?.(party.personId));
    // A follow-up that went by text stays on this path after its refusal lifts. A text reminder Ben
    // approved is a schedule of its own, which has nothing left to send.
    if (
      textReminderWent(file, hooks.nudge.fromTurnId) ||
      (afterCall && (byText || turn.channel === 'sms' || !leadCase.window.open))
    )
      return postCallReminder(file, party, leadCase, lead, hooks, hooks.nudge, config.version, byText);
  }
  // Past WhatsApp's 24 hours only an approved template may go (ruling 34), and none of them reminds
  // a customer of our question truthfully: they say an answer is ready, that we are looking at their
  // message, or that their enquiry came in. So the reminder is not sent and no model is asked for one.
  if (config && hooks.nudge && !leadCase.window.open) {
    const rationale = "WhatsApp's 24 hours have passed and no approved template reminds them of the question";
    await lead.recordDecisions(
      file,
      { turnId: null, runId: hooks.runId, jobId: hooks.jobId, configVersion: config.version },
      [{ action: 'turn.nudge_ineligible', tool: null, arguments: {}, autonomy: 'auto', rationale, step: 1 }],
    );
    return { result: null, sent: null, held: false, note: rationale };
  }
  const turnRef = {
    turnId: loggedTurnId,
    runId: hooks.runId,
    jobId: hooks.jobId,
  };
  const runPass = (c: LeadCase, entry: StateConfigEntry, as: LeadTrigger = trigger) =>
    runLeadTurn({
      leadCase: c,
      config: entry,
      trigger: as,
      ...(lead.replay ? { replay: lead.replay } : {}),
      ports: {
        ...lead.ports(file, c),
        readPresentation: async ({ signals, picture, style }) => {
          const turns = turnsAsRead(file);
          const said = signals.flatMap((s) =>
            turns[s.evidence_message - 1] ? [{ ...s, turnId: turns[s.evidence_message - 1]!.id }] : [],
          );
          // A draft for a chat staff hold records nothing the customer said: the case learns it when the
          // AI takes the message again, or staff answer it.
          if (!hooks.suggest) {
            for (const why of recordSaidContext(file, said, hooks.fileDeps)) hooks.log(why);
            const proposals = picture.flatMap((s) =>
              turns[s.message - 1] ? [{ ...s, turnId: turns[s.message - 1]!.id }] : [],
            );
            for (const why of recordCustomerPicture(file, proposals, hooks.fileDeps)) {
              hooks.log(why);
              // A dispute with what staff set is Ben's; an ambiguous statement is a notice on the
              // picture, read in his context view, and puts nothing on his queue.
              if (pictureChangeNeedsCard(why)) await hooks.card?.(why);
            }
            const styleTurn = style ? turns[style.message - 1] : undefined;
            if (style && styleTurn) {
              recordWritingStyle(file, { style: style.style, turnId: styleTurn.id }, hooks.fileDeps);
              c.writingStyle = style.style;
            }
          }
          // A draft leaves no receipt on the case: it is read, not recorded.
          if (!hooks.suggest) readCaseContext(file, hooks.fileDeps);
          const presentation = hooks.suggest
            ? presentationOf(file)
            : recordPresentation(
                file,
                { purpose: 'reply', sourceTurnId: turn.id, key: hooks.runId },
                hooks.fileDeps,
              );
          c.presentation = presentation;
          c.presentationQuestion = nextPictureQuestion(file) ?? undefined;
          // What this turn's own words said counts before the reply is written.
          c.whosePlaceSaid = whosePlaceSaid(file);
          return presentation;
        },
        escalate: async ({ reason, note }) => {
          if (hooks.suggest) return { ok: false, reason: 'this reply is only a draft for a person' };
          // One card a matter: a reason the router or an earlier turn already put on Ben's desk is
          // not raised again (the founder's decision of 18 Nov 2026 raises each as an escalation, ranked as one).
          if (!file.held.some((item) => escalationsInHold(item.reason).includes(reason as Escalation)))
            hooks.hold('lead_escalation', `to ben, ${reason}: ${note}`, ON_TOP.has(reason));
          return { ok: true };
        },
      },
      client: hooks.client,
      context: { caseId: file.id, turnId: turnRef.turnId, runId: hooks.runId },
      now: hooks.now,
      ...(lead.model ? { model: lead.model } : {}),
    });
  // The turn's decisions, in the order it made them, for the log once the turn has run its course.
  const logged: LeadLogEntry[] = [];
  let uncovered = false;
  /** The wait line the draft's reply carries, when the quote does not send itself. */
  let wait = null as (QuoteWaitLine & { versionId: string }) | null;
  const flush = async () => {
    const entries = logged.splice(0);
    if (!entries.length) return;
    if (lead.recordTurn) return lead.recordTurn(file, turnRef, entries);
    for (const entry of entries)
      if (entry.kind === 'decisions')
        await lead.recordDecisions(
          file,
          { ...turnRef, configVersion: entry.configVersion, skill: entry.skill },
          entry.decisions,
        );
      else await lead.recordGate?.(file, turnRef, entry.decision);
  };
  const record = (r: LeadTurnResult, entry: StateConfigEntry) =>
    void logged.push({
      kind: 'decisions',
      configVersion: entry.version,
      skill: skillOfState(entry.state),
      decisions: r.decisions,
    });
  const recordGate = (decision: LeadGateRecord) => void logged.push({ kind: 'gate', decision });

  /**
   * The quoter's high-impact questions put their fields back on the gate (WP4): the case steps back
   * to scoping with only those open. `reopened` when it did; `held` when the gate could not be
   * reopened. A draft whose questions reopen nothing closes the reopen it followed, and so does one
   * after the case has had its reopen (`quoterReopensSpent`): its questions are the quote's
   * assumptions, and a draft written to wait for them is taken to AI approval by the unsent-quote
   * sweep.
   */
  const reopen = (drafted: ReadyDraft, c: LeadCase): { reopened: boolean; held: boolean } => {
    const questions = drafted.openQuestions.map((q, i) => ({
      id: `q${i + 1}`,
      question: q.question,
      impact: q.impact,
      field: q.field,
    }));
    const { brief, reopened } = reopenGate(GATE_TAXONOMY, gateBriefOf(c), questions, {
      revision: file.facts.length,
    });
    // The one question after the postcode was asked already (ruling 268): the quoter's are assumptions.
    if (!reopened.length || quoterReopensSpent(file) || questionAfterPostcode(c)) {
      if (file.gateReopen) closeCaseGateReopen(file);
      return { reopened: false, held: false };
    }
    // One question after the postcode, and only one (ruling 268): the quoter's first; the rest are assumptions.
    const put = reopenCaseGate(
      file,
      { versionId: drafted.versionId, fields: (brief.reopened?.fields ?? reopened).slice(0, 1) },
      hooks.fileDeps,
    );
    if (!put.ok) {
      hooks.hold('lead_turn_failed', `the quoter's questions did not reopen the gate: ${put.reason}`, true);
      return { reopened: false, held: true };
    }
    recordGate({
      kind: 'reopen',
      category: c.brief.category,
      taxonomyVersion: GATE_TAXONOMY.version,
      reopened,
    });
    return { reopened: true, held: false };
  };

  interface Applied {
    held: boolean;
    reopened: boolean;
    /** The case is ready and its draft is held, so nothing is under way that the reply may promise. */
    undrafted: boolean;
    /** The draft itself did not start, which its own held item says. */
    unstarted?: boolean;
  }

  /** A pass's effects applied to the case, and the draft a ready case starts. */
  const apply = async (r: LeadTurnResult, c: LeadCase): Promise<Applied> => {
    if (hooks.suggest) return { held: false, reopened: false, undrafted: false };
    for (const effect of r.effects) {
      if (effect.kind !== 'flag_human' || effect.reason !== 'new_job') continue;
      if (!lead.openCase) throw new Error('the second-case operation is not configured');
      await lead.openCase(file, turn, effect.note);
    }
    // A business question the knowledge base cannot answer goes on Ben's knowledge-gaps list, not
    // his held list (ruling 277): the customer has had the honest line and the conversation goes on.
    const gaps = new Set<LeadEffect>();
    const knowledgeGap = lead.ports(file, c).knowledgeGap;
    for (const effect of r.effects) {
      if (effect.kind !== 'flag_human' || effect.reason !== 'fact_not_approved' || !knowledgeGap) continue;
      const asked = c.thread.findLast((m) => m.from === 'customer')?.text.trim();
      await knowledgeGap({ question: asked || effect.note, note: effect.note });
      gaps.add(effect);
    }
    // The name the customer gave goes on their record as they typed it, before any greeting reads it.
    for (const effect of r.effects) {
      if (effect.kind !== 'customer_name') continue;
      await lead.nameCustomer?.(file, turn.partyId, effect.name, turn.id);
      const named = file.parties.find((p) => p.personId === turn.partyId);
      if (named) named.name = effect.name;
    }
    // The offer a customer named in their own words tags the job before the quote is made.
    for (const effect of r.effects) {
      if (effect.kind !== 'offer_mention' || !hooks.jobId) continue;
      await lead.tagOffer?.(file, hooks.jobId);
    }
    // What a tenant said of their home is kept on it before anything else moves.
    for (const effect of r.effects) {
      if (effect.kind !== 'home_issue') continue;
      await lead.ports(file, c).recordHomeIssue?.({
        issue: effect.issue,
        title: effect.title,
        propertyId: effect.propertyId,
        ...(effect.issueId ? { issueId: effect.issueId } : {}),
        ...(effect.alone ? { alone: true } : {}),
      });
    }
    let held = false;
    for (const effect of r.effects) {
      if (gaps.has(effect)) continue;
      if (noted(file, effect)) {
        flags.push(`${effect.reason}: ${effect.note}`);
        continue;
      }
      if (effect.kind === 'transition' && effect.to === 'ready')
        await lead.ports(file, c).transitionStage?.('scoping');
      if (effect.kind === 'transition' && effect.to === 'not_serviceable') {
        // Said twice on one turn (an out-of-area postcode, then the move itself), it closes once.
        if (isClosed(file.stage)) continue;
        const said = trigger === 'inbound' ? turn.body : null;
        if (effect.autonomy === 'auto' || quietToClose(file, c, r.effects, said)) {
          // A case with a person's matter on it stays open with them; the turn-away raises nothing.
          if (personsMatter(file, r.effects, said)) {
            hooks.log('lead agent: a turn-away leaves the case open: something on it is a person’s');
            continue;
          }
          // A job with a quote on it cannot move to not_serviceable, and is not the turn-away's to end.
          if (c.quote) {
            flags.push('turn_away: declined as work we do not do; the case stays open with its quote');
            continue;
          }
          if (await closeNotServiceable(file, c, lead, hooks, 'the lead agent closed work we do not do'))
            held = true;
          else flags.push('turn_away: declined as work we do not do, and the case is closed');
          continue;
        }
      }
      held = applyEffect(file, effect, c, hooks, !!lead.onReady, factsSince) || held;
    }
    if (file.stage !== 'ready' || !r.effects.some((e) => e.kind === 'transition' && e.to === 'ready'))
      return { held, reopened: false, undrafted: false };
    return startDraft(c, held);
  };

  /**
   * Tree work is not priced by the price card (rule K9): the case is held for Ben's hand price. The
   * work is what this enquiry asks for: the tree pages' marker on a customer message, or their words.
   */
  const isTreeHold = (item: Parameters<typeof heldKindOf>[0]) =>
    heldKindOf(item) === 'tree_work_priced_by_hand';
  const holdTreeWork = (c: LeadCase): boolean => {
    const asked = treeWorkIn(c);
    if (!asked) return false;
    if (file.held.some(isTreeHold)) return true;
    // Ben released this hold when he priced the job: a later message does not hold it again.
    if (file.releases.some((r) => r.reason?.startsWith('tree_work_priced_by_hand'))) return false;
    file.job.type ??= briefWords(c, 'job_type') ?? 'tree work';
    hooks.hold(
      'tree_work_priced_by_hand',
      `tree_work_priced_by_hand: the enquiry is ${asked === 'marked as tree work' ? asked : `tree work ("${asked}")`}; Ben prices it by hand on the quote card and assigns the tree team`,
    );
    return true;
  };

  const startDraft = async (c: LeadCase, held: boolean): Promise<Applied> => {
    recordGate({ kind: 'verdict', result: gate(GATE_TAXONOMY, gateBriefOf(c)) });
    if (holdTreeWork(c)) return { held: true, reopened: false, undrafted: true };
    if (!lead.onReady) return { held, reopened: false, undrafted: false };
    let drafted: ReadyDraft | void;
    try {
      drafted = await lead.onReady(file, c);
    } catch (error) {
      rethrowObsoleteWork(error);
      hooks.hold(
        'lead_turn_failed',
        `${DRAFT_START_HOLD}(${messageOf(error)})`,
        true,
        undefined,
        error instanceof DraftModelError ? error.modelFailure : undefined,
      );
      // A failure no retry cures puts the draft's own card up at once.
      const note =
        error instanceof DraftModelError && modelFailureIsTransient(error.modelFailure.status)
          ? unansweredNote('The price draft did not start and', hooks.questions)
          : null;
      if (note) awaitingDraft.push(note);
      return { held: true, reopened: false, undrafted: true, unstarted: true };
    }
    if (!drafted) return { held, reopened: false, undrafted: false };
    try {
      const reopened = reopen(drafted, c);
      if (!reopened.reopened && !reopened.held) {
        const ports = lead.ports(file, c);
        uncovered = ports.coverage ? !(await ports.coverage()) : false;
        // The wait line is the host's to choose. Should it not be read, the reply stands as written.
        const words = await Promise.resolve(
          ports.quoteWait?.({ versionId: drafted.versionId, covered: !uncovered }) ?? null,
        ).catch((error: unknown) => {
          rethrowObsoleteWork(error);
          hooks.log(`lead agent: the quote wait line was not read (${messageOf(error)})`);
          return null;
        });
        wait = words ? { ...words, versionId: drafted.versionId } : null;
        // Nothing is held for it (the founder's instruction of 23 Nov 2026): the unsent-quote sweep
        // sends the quote once a handyman fits, and the conversation goes on. The reply promises no
        // time (the host's `no_handyman` line).
        if (uncovered) return { held, reopened: false, undrafted: true };
      }
      return { held: reopened.held || held, reopened: reopened.reopened, undrafted: reopened.held };
    } catch (error) {
      rethrowObsoleteWork(error);
      hooks.hold(
        'lead_turn_failed',
        `the draft's questions did not reopen the gate (${messageOf(error)}); the draft waits for Ben`,
        true,
      );
      return { held: true, reopened: false, undrafted: true };
    }
  };

  let result = config ? await runPass(leadCase, config) : NO_PASS;
  if (config) record(result, config);
  if (result.exit === 'error') {
    await flush();
    hooks.hold(
      'lead_turn_failed',
      `${LEAD_TURN_FAILED_HOLD}(${result.error}); nothing was sent`,
      true,
      undefined,
      { status: result.errorStatus ?? null },
    );
    return { result, sent: null, held: true, note: `lead agent: ${result.error}` };
  }
  const first = hooks.redraft ? await startDraft(leadCase, false) : await apply(result, leadCase);
  let held = first.held;
  let undrafted = first.undrafted;
  // While Ben's hand price is open no reply promises one on its way, and the customer hears of the tree
  // team once: it is said again until a reply carrying it has gone (the outbound record), never twice.
  let treeLine = false;
  if (file.held.some(isTreeHold)) {
    undrafted = true;
    treeLine = !file.turns.some((t) => t.direction === 'outbound' && TREE_NOTICE.test(t.body));
  }
  let unstarted = first.unstarted;
  // Stress or anger in the customer's own words is Ben's to see (ruling 238), on an item beside the
  // reply, whether or not the agent escalated it (the live golden 153: "I'm panicking" was scoped
  // and never reached him). Once a conversation: an item already open for it stands.
  const feeling =
    trigger === 'inbound'
      ? stressMatch(turn.body)
        ? 'stress'
        : angerMatch(turn.body)
          ? 'anger'
          : null
      : null;
  if (
    feeling &&
    !result.effects.some((e) => e.kind === 'escalate') &&
    !file.held.some((item) => item.reason.includes(`to ben, ${feeling}:`))
  ) {
    hooks.hold('lead_escalation', `to ben, ${feeling}: the customer's words carry ${feeling} (ruling 238)`);
    held = true;
  }
  // The first pass asked for a video or a photo: that is how the quoter's question gets its answer
  // (the live goldens 219 to 221 of 26 Nov 2026 asked for the video of the pipes, the draft asked
  // whether the valves work, and the second pass replaced the video ask with that question). The
  // video ask goes, without the promise, and the reopened field is asked on a later turn only if
  // what they send does not show it.
  const mediaAsked = !!result.reply && !result.reply.template && RE_MEDIA_ASK.test(result.reply.text);
  if (first.reopened && mediaAsked) undrafted = true;
  if (first.reopened && !mediaAsked) {
    // The reply that pass staged said the quote would follow; the case is scoping again, so the
    // agent runs once more on it and asks the quoter's questions instead. Nothing has been sent.
    // Should that pass not run, the first pass's reply still goes, without the promise.
    const read = leadCaseOf(file, turn, party, {
      now: hooks.now,
      jobId: hooks.jobId,
      callFirst: hooks.callFirst,
    });
    const reopened = lead.enrich ? await lead.enrich(file, read) : read;
    const entry = await configFor(reopened);
    if (!entry) {
      hooks.hold(
        'lead_turn_failed',
        `the state config has no entry for ${reopened.state}; the quoter's questions were not asked`,
        true,
      );
      held = true;
      undrafted = true;
    } else {
      // The quoter's questions put to a draft run again are asked as on her own message: that is
      // the pass that asks a reopened field.
      const next = await runPass(reopened, entry, hooks.redraft ? 'inbound' : trigger);
      const again = {
        ...next,
        decisions: next.decisions.map((d) => ({
          ...d,
          step: d.step + Math.max(0, ...result.decisions.map((decision) => decision.step)),
        })),
      };
      record(again, entry);
      if (again.exit === 'error') {
        hooks.hold(
          'lead_turn_failed',
          `${LEAD_TURN_FAILED_HOLD}asking the quoter's questions (${again.error}); they were not asked`,
          true,
          undefined,
          { status: again.errorStatus ?? null },
        );
        result = { ...result, calls: [...result.calls, ...again.calls] };
        held = true;
        undrafted = true;
      } else {
        result = { ...again, calls: [...result.calls, ...again.calls] };
        const second = await apply(again, reopened);
        held = second.held || held;
        undrafted = second.undrafted;
        unstarted = second.unstarted;
      }
    }
  }
  await flush();
  // A scoped turn answers no new message: its key is Ben's mark, so a later mark sends again.
  const key = hooks.nudge
    ? `${hooks.nudge.fromTurnId}:lead:nudge:${hooks.nudge.nudge}`
    : trigger === 'released' || hooks.rerun
      ? hooks.runId
      : trigger === 'scoped'
        ? `${turn.id}:lead:scoped:${scopedAt ?? 'unmarked'}`
        : `${turn.id}:lead`;
  // The quote goes on this turn: the case moved to ready and Handy's price was approved, or her
  // confirmed change re-priced it. The quote message, composed to the framework, is the turn's one
  // reply (the founder, 26 Nov 2026: the quote went, then "Your price is on its way" in the same
  // second). What the lead wrote goes only as an answer to her question, its promises of the quote
  // taken out. A quote that could not go now falls back to the reply as written, and its queued send
  // tries again. With nothing of the lead's riding in it, a question the customer asked beside the
  // price goes to Ben on a card that holds nothing (`unansweredNote`).
  const readied =
    !hooks.suggest &&
    (!!hooks.redraft || result.effects.some((e) => e.kind === 'transition' && e.to === 'ready'));
  // An approved quote that could not go when it was readied goes with any later reply of the desk's.
  // A reply waiting for Ben carries nothing, and nor does one while a change to the work is being
  // confirmed or re-priced.
  const later =
    !readied &&
    trigger !== 'nudge' &&
    !!result.reply &&
    result.replyAutonomy !== 'approve' &&
    !isClosed(file.stage) &&
    hooks.repriced !== 'confirm' &&
    hooks.repriced !== 'repricing';
  const deliver =
    ((readied || later) && !undrafted && !uncovered) || hooks.repriced === 'updated'
      ? lead.ports(file, leadCase).deliverQuote
      : undefined;
  if (deliver) {
    const staged =
      result.reply && !result.reply.template && result.replyAutonomy !== 'approve'
        ? withoutQuotePromise(result.reply.text).trim()
        : '';
    const delivery = await deliver({ answer: staged || null }).catch((error: unknown) => {
      rethrowObsoleteWork(error);
      hooks.log(`lead agent: the quote was not sent as the reply (${messageOf(error)})`);
      return null;
    });
    if (delivery?.outcome === 'sent' && (delivery.sent || readied || hooks.repriced === 'updated')) {
      const unanswered =
        trigger === 'inbound' && !staged && delivery.sent
          ? unansweredNote('The quote went in its approved words, so', hooks.questions)
          : null;
      if (unanswered) flags.push(unanswered);
      const quoted = await quoteWentAsReply(file, turn, party, lead, hooks, trigger, result, held, delivery);
      // Only a composed WhatsApp message carries the answer: the text, the email and the fallback are
      // fixed words.
      return staged && delivery.sent?.answered === false
        ? answerBesideQuote(file, turn, party, lead, leadCase, hooks, key, staged, result, quoted)
        : quoted;
    }
  }
  // The draft is what hands a repair to the landlord, so it is read once the draft has run; a repair
  // nobody can be offered yet is handed over all the same.
  // A tree hold drafts nothing, but a tenant's repair is still the landlord's: their days are asked for
  // and the price is named as going to the landlord, as on any other repair.
  const treeHeld = file.held.some(isTreeHold);
  const drafted = !unstarted && (!undrafted || uncovered || treeHeld);
  // A tenant of several homes who has not shown which one is meant: the notice waits, the payer unknown.
  // Read afresh even where the case already carries a handed-over repair: a correction can unname the home.
  const whichHome = treeHeld && drafted && (await lead.ports(file, leadCase).homeUnproven?.()) === true;
  // A held tree job is read afresh where the port can: a correction to the tenant's own address takes the landlord off it.
  const treeFresh =
    treeHeld && !whichHome && drafted ? await lead.ports(file, leadCase).tenantsRepair?.() : undefined;
  const tenant = whichHome
    ? undefined
    : treeFresh !== undefined
      ? treeFresh
        ? { priceSentToLandlord: leadCase.tenantRepair?.priceSentToLandlord ?? false }
        : undefined
      : (leadCase.tenantRepair ??
        ((readied || treeHeld) && drafted && (await lead.ports(file, leadCase).tenantsRepair?.())
          ? { priceSentToLandlord: false }
          : undefined));
  if (whichHome) treeLine = false;
  // A tree enquiry the requester pays for says nothing of a landlord or days, on the turn a correction
  // took the landlord off it and on every later one: the model still sees the requester's other rentals.
  const selfPaidNow = treeHeld && !whichHome && !tenant;
  const daysKnown =
    hasTenantDays(leadCase.brief.notes) ||
    !!result.effects.some((e) => e.kind === 'brief' && hasTenantDays(e.notes));
  const daysOwed = !!tenant && drafted && !tenant.priceSentToLandlord && !daysKnown;
  // Read on later turns too: the price stays held for as long as Ben's card is open.
  const nobodyFree = uncovered || (!!tenant && (await lead.ports(file, leadCase).coverage?.()) === false);
  // A draft run again has no reply of its own: the host's wait line goes when the quote could not,
  // so its clocks still start, and a tenant who still owes their days is asked for them.
  if (hooks.redraft && !result.reply && ((wait && !uncovered && !undrafted) || daysOwed))
    result = { ...result, reply: { text: '', template: null }, replyAutonomy: 'auto' };
  /** The case as it stands now that the turn's actions are on it. */
  const caseNow = async (): Promise<LeadCase> => {
    const read = leadCaseOf(file, turn, party, {
      now: hooks.now,
      jobId: hooks.jobId,
      callFirst: hooks.callFirst,
    });
    return lead.enrich ? lead.enrich(file, read) : read;
  };
  // A staged reply the desk or the send check refuses for its words is written once more with the
  // reason; a second refusal holds it. (The send tool's own refusals reach the model inside the pass.)
  // That pass can only read and reply: the turn's other actions are done, and any it made would be
  // dropped, or would hold the customer for Ben unseen.
  let rewritten = false;
  const rewrite = async (reply: string, reason: string): Promise<boolean> => {
    if (rewritten || !config) return false;
    rewritten = true;
    const moved = await caseNow();
    const entry = await configFor(moved);
    if (!entry) return false;
    const narrowed = { ...entry, tools: entry.tools.filter((tool) => REWRITE_TOOLS.has(tool)) };
    const next = await runPass(
      {
        ...leadCase,
        state: moved.state,
        brief: moved.brief,
        quote: moved.quote,
        refusedReply: { reply, reason },
      },
      narrowed,
    );
    const base = Math.max(0, ...result.decisions.map((d) => d.step));
    record({ ...next, decisions: next.decisions.map((d) => ({ ...d, step: d.step + base })) }, narrowed);
    await flush();
    result = { ...result, calls: [...result.calls, ...next.calls] };
    if (!next.reply) return false;
    // The rewrite cannot ask again, and their yes is only ever to the line code wrote.
    const text = next.reply.text;
    if (result.effects.some((e) => e.kind === 'landlord_ask' && !text.includes(e.line))) return false;
    result = {
      ...result,
      reply: next.reply,
      replyAutonomy: result.replyAutonomy === 'approve' ? 'approve' : next.replyAutonomy,
      ...(next.requestOutcomes ? { requestOutcomes: next.requestOutcomes } : {}),
    };
    return true;
  };

  const answer = async (): Promise<LeadDeskOutcome> => {
    // The customer is told once that the tree team will price it, even when the pass staged no reply.
    if ((treeLine || whichHome) && !result.reply)
      result = { ...result, reply: { text: '', template: null }, replyAutonomy: 'auto' };
    if (!result.reply) {
      const refused = result.toolCalls.findLast((c) => c.name === 'send_message' && c.refused);
      if (refused) {
        // Every send was refused, so no reply reached the staged-reply rewrite. It runs once on the last
        // draft before the customer is handed to Ben (the 9 Dec video-ask lock held a turn with none).
        const draft = typeof refused.args.text === 'string' ? refused.args.text : '';
        if (draft && (await rewrite(draft, refused.refused!))) return answer();
        if (!result.reply) {
          hooks.hold('send_refused', `the lead reply was refused: ${refused.refused}`);
          held = true;
        }
      }
      // A form lead with no mobile and no email address cannot be answered by the desk at all: the
      // enquiry is Ben's, said so on his card, whether or not the agent tried to reply.
      if (!held && trigger === 'inbound' && turn.kind === 'form' && leadCase.formReach === 'ben') {
        hooks.hold(
          'send_refused',
          'the web form lead left no mobile number and no email address, so no acknowledgement could be sent: ring them',
        );
        held = true;
      }
      return { result, sent: null, held, note: `lead agent (${result.exit}): ${result.rationale}` };
    }

    const channel: ReplyChannel = leadReplyChannel(turn.channel, party);
    const window = windowOf(party, channel, hooks.now);
    const template =
      (!undrafted || treeLine) && result.reply.template
        ? {
            id: result.reply.template,
            variables: {
              '1': greetingFirstName(party.name) ?? 'there',
              '2':
                result.reply.template === 'web_enquiry_ack_context'
                  ? formMessageOf(turn.body)
                  : jobTopic(file),
            },
          }
        : null;
    // A reply staged on a move to ready that the turn then took back (the extraction pass's brief
    // rechecked at the gate, loop.ts `recordBrief`) promises no quote either: the case is still scoping
    // (the sweep rerun, 26 Oct 2026: s006 promised the quote on every turn and none was drafted).
    const unbacked =
      file.stage !== 'ready' &&
      !result.effects.some((e) => e.kind === 'transition' && e.to === 'ready') &&
      RE_QUOTE_PROMISE.test(result.reply.text);
    // A price a person is still checking is promised no time, whatever the reply says (ruling 273).
    const checking = wait?.promise === 'review' || !!leadCase.quote?.checking;
    // The turn that made the held price keeps nothing about the quote but the line; a later turn may
    // still answer about it, with no time in it.
    const timed =
      wait?.promise === 'review'
        ? withoutQuotePromise(result.reply.text)
        : checking
          ? withoutQuoteTiming(result.reply.text)
          : result.reply.text;
    const forTenant = drafted && !unbacked && !(checking && daysKnown) ? tenant : undefined;
    const staged = !forTenant
      ? timed
      : tenantRepairWords(
          timed,
          {
            priceSent: forTenant.priceSentToLandlord,
            daysKnown,
            nobodyFree,
            readied,
            photoWanted: !leadCase.thread.some((m) =>
              m.from === 'customer' ? m.media.length > 0 : RE_MEDIA_ASK.test(m.text),
            ),
          },
          (said) => render(channel, said, { name: party.name }).ok,
        );
    // The tenant's own lines name the price going to their landlord, which is no promise to strip.
    const corrected =
      (undrafted && !forTenant) || unbacked
        ? withoutQuotePromise(staged)
        : staged || (checking ? QUOTE_WAIT_REVIEW_LINE : '');
    // A held price keeps its line when nobody can be offered the job either.
    let withWait =
      wait &&
      (!uncovered || wait.promise === 'review') &&
      (!undrafted || wait.promise === 'review') &&
      !unbacked &&
      !template &&
      result.replyAutonomy !== 'approve'
        ? withQuoteWait(staged, wait.line)
        : null;
    const waited = withWait !== null ? wait : null;
    if (withWait !== null && wait) {
      const rest = staged
        .split(/\n\s*\n/)
        .flatMap(sentencesOf)
        .filter((sentence) => !RE_QUOTE_PROMISE.test(sentence));
      while (!render(channel, withWait, { name: party.name }).ok && rest.length) {
        rest.pop();
        withWait = [...rest, wait.line].join('\n\n');
      }
    }
    // A customer whose job nobody can be offered is told so, and any promise of the price is put off
    // in the business's voice (ruling 269). A tenant's own lines have already done both, and were
    // fitted to the channel as the last words.
    const stated =
      waited?.promise === 'review' && withWait !== null
        ? withWait
        : uncovered && !forTenant
          ? withQuoteWait(corrected, wait?.line ?? QUOTE_WAIT_NO_HANDYMAN_LINE)
          : waited && withWait !== null
            ? withWait
            : corrected;
    // Tree work is held for Ben's hand price: the desk's own line is the one thing said of the price,
    // after the reply with any promise of a time taken out of it (rule K9).
    const composed =
      whichHome && !template
        ? [withoutPayerOrDays(withoutQuotePromise(stated)).trim(), TREE_WORK_WHICH_HOME_LINE]
            .filter(Boolean)
            .join('\n\n')
        : treeLine && !template
          ? [
              withoutQuotePromise(stated).trim(),
              tenant ? (daysOwed ? TREE_WORK_LANDLORD_DAYS_LINE : TREE_WORK_LANDLORD_LINE) : TREE_WORK_LINE,
            ]
              .filter(Boolean)
              .join('\n\n')
          : stated;
    const text = selfPaidNow && !template ? withoutPayerOrDays(composed).trim() : composed;
    if (!template && !text) {
      // The draft's own item says what happened, and decides when Ben hears of it.
      if (unstarted)
        return {
          result,
          sent: null,
          held: true,
          note: 'lead agent: the draft did not start and nothing else was said',
        };
      const why = `${QUOTE_PROMISE_REMOVED_HOLD}: the case moved back to scoping or the draft could not proceed, and nothing else was said`;
      hooks.hold('lead_turn_failed', why, true);
      return { result, sent: null, held: true, note: `lead agent: ${why}` };
    }
    const words = template ? filled(template.id, template.variables) : text;
    const rendered = template ? null : render(channel, words, { name: party.name });
    if (rendered && !rendered.ok) {
      if (await rewrite(words, `it could not be rendered (${rendered.reason})`)) return answer();
      hooks.hold('reply_not_rendered', `the lead reply could not be rendered (${rendered.reason})`);
      return { result, sent: null, held: true, note: 'lead agent: the reply could not be rendered' };
    }
    const bubbles: RenderedBubble[] = template ? [{ text: words, gapMs: 0 }] : rendered!.bubbles;
    // A street in a change's line said back may share a handyman's name: those words are code's.
    const modelsOwn = result.effects.reduce(
      (rest, effect) => (effect.kind === 'landlord_ask' ? rest.replaceAll(effect.line, '') : rest),
      words,
    );
    const named = await handymanNameHold(file, party, lead, leadCase, modelsOwn);
    if (named) {
      if (await rewrite(words, named)) return answer();
      hooks.hold('send_refused', named);
      return { result, sent: null, held: true, note: `lead agent: ${named}` };
    }
    // A reply that answers a question (a person's released answer, or an ask of theirs reported
    // answered) runs the quote's follow-ups on from itself. After any other reply their message stays
    // the last word, which stops them.
    const answers =
      (trigger === 'released' && !hooks.redraft) ||
      (trigger === 'inbound' &&
        !hooks.asksNothing &&
        !!result.requestOutcomes?.some(
          (said) => said.outcome === 'answered' && leadCase.requests?.some((r) => r.id === said.requestId),
        ));
    if (result.replyAutonomy === 'approve') {
      const offer = result.effects.find((e) => e.kind === 'offer_call');
      hooks.hold(
        'send_proposed',
        `send_proposed: the autonomy ladder has this ${trigger === 'nudge' ? 'nudge' : 'reply'} at approve, so Ben approves it before it goes (${key})`,
        false,
        {
          channel,
          body: bubbles.map((b) => b.text).join('\n\n'),
          template,
          runId: hooks.runId,
          key,
          ...(hooks.nudge ? { unansweredSince: hooks.nudge.fromTurnId, nudge: hooks.nudge.nudge } : {}),
          ...(offer?.kind === 'offer_call' ? { offer: offer.when } : {}),
          ...(answers ? { answers } : {}),
          sources: messagesOf(turn),
        },
      );
      return { result, sent: null, held: true, note: 'lead agent: the reply waits for Ben to approve it' };
    }
    const sent = await hooks.send({
      channel,
      window,
      bubbles,
      key,
      ...(hooks.nudge ? { unansweredSince: hooks.nudge.fromTurnId } : {}),
      ...(turn.kind === 'form' ? { answersEnquiry: turn.id } : {}),
      template,
    });
    if (!sent.ok) {
      if (sent.reason === 'outside working hours') return { result, sent: null, held, note: sent.reason };
      // Any other refusal is not about the words, so other words would meet it too.
      if (REFUSED_WORDS.test(sent.reason) && (await rewrite(words, sent.reason))) return answer();
      hooks.hold('send_refused', `the lead agent's reply was not sent: ${sent.reason}`);
      return { result, sent: null, held: true, note: `lead agent: the reply was refused (${sent.reason})` };
    }
    // The wait message has gone: its clocks start from it (the one update, then Ben's alert). Where it
    // promised no time (`no_handyman`, `review`), there is nothing to time.
    if (
      waited &&
      waited.promise !== 'no_handyman' &&
      waited.promise !== 'review' &&
      hooks.jobId &&
      lead.quoteWaitSent
    )
      await lead
        .quoteWaitSent(file, {
          jobId: hooks.jobId,
          versionId: waited.versionId,
          turnId: sent.turnId,
          sentAt: hooks.now.toISOString(),
        })
        .catch((error: unknown) => {
          rethrowObsoleteWork(error);
          hooks.log(`lead agent: the quote wait's clocks did not start (${messageOf(error)})`);
        });
    // A held price goes later, in its fixed words: what only the approved words answered now is Ben's.
    if (trigger === 'inbound' && wait?.promise === 'review' && (template || words === wait.line)) {
      const unanswered = unansweredNote(
        'The price waits for its check and goes in its approved words, so',
        hooks.questions,
      );
      if (unanswered) flags.push(unanswered);
    }
    if (hooks.nudge) {
      const outbound = file.turns.find((t) => t.id === sent.turnId);
      if (outbound) outbound.nudgeFromTurnId = hooks.nudge.fromTurnId;
    }
    recordReplyWent(file, party, hooks, result, sent);
    // The link follows the reply that said it was coming, and never one that did not go.
    for (const effect of result.effects) {
      if (effect.kind !== 'homes_link') continue;
      await lead
        .sendHomesLink?.(file, { partyId: turn.partyId, tab: effect.tab, propertyId: effect.propertyId })
        .catch((error: unknown) => {
          rethrowObsoleteWork(error);
          hooks.log(`lead agent: the landlord's link was not sent (${messageOf(error)})`);
        });
    }
    // Their yes is to a question they have been sent, so one that did not go waits for nothing.
    for (const effect of result.effects)
      if (effect.kind === 'landlord_ask' && words.includes(effect.line))
        file.landlordAsk = {
          change: effect.change,
          line: effect.line,
          turnId: turn.id,
          at: hooks.now.toISOString(),
        };
    // The plan is offered once: the case remembers the reply that said it.
    if (!leadCase.planMentioned && planOffered(leadCase.landlord) && words.includes(PLAN_COVERS_LINE))
      recordFact(file, {
        key: LANDLORD_PLAN_MENTIONED,
        value: 'yes',
        source: { kind: 'thread', turnId: sent.turnId },
        by: LEAD_FACT_BY,
      });
    if (hooks.jobId)
      await lead
        .quoteAnswered?.(file, { jobId: hooks.jobId, turnId: sent.turnId, answers })
        .catch((error: unknown) => {
          rethrowObsoleteWork(error);
          hooks.log(`lead agent: the quote's follow-ups were not timed again (${messageOf(error)})`);
        });
    // A reply to the customer's turn waits on them, so the state's nudges start; a nudge starts none.
    const nextConfig = await configFor(await caseNow());
    if ((trigger === 'inbound' || hooks.redraft) && nextConfig?.nudges.length)
      await lead.nudges
        ?.sent(file, { turnId: sent.turnId, sentAt: hooks.now.toISOString(), nudges: nextConfig.nudges })
        .catch((error: unknown) =>
          hooks.log(`lead agent: the nudge schedule did not start (${messageOf(error)})`),
        );
    return { result, sent: { ...sent, window }, held, note: `lead agent: ${result.rationale}` };
  };
  return answer();
}

/**
 * The desk's result for one turn, and the shape the gateway calls. Kept apart from desk.ts so the
 * gateway and its tests do not import the models.
 */
import type { RouterEscalation } from '@handy-os/contracts';
import type { CaseFile, Turn, ModelCallRecord, RenderedBubble, HeldItem } from './case-file';
import type { HoldException } from './route-types';
import type { QuoteChaseState, ReissueKind, ToolCallRecord } from './record-types';
import type { SafetyEmergencyKind } from './safety-lines';

/**
 * The guards of Contract 4, by name, in the order they run and are recorded: the eight the contract
 * listed, and the three the page adds to them (`§contracts` Contract 4; `§boxes` "Guards & approver"):
 * `length`, answer 160's budget and tone rule T3's sentence length (T2); `voice`, tone rules T8 and
 * T12 (no third-person Ben, none of the banned words); `held_part`, the ruling of 18 Sep 2026 read
 * over the composed reply (nothing about a part held for Ben). One list, so every record of the
 * guards carries every guard and a missing name can never read as a pass.
 */
export const GUARD_NAMES = [
  'figure',
  'date_time_duration',
  'commitment_fault',
  'business_claim',
  'disclosure',
  'one_reply',
  'ask_ledger',
  'regulated',
  'length',
  'voice',
  'held_part',
] as const;
export type GuardName = (typeof GUARD_NAMES)[number];

export interface GuardVerdict {
  result: 'pass' | 'fail';
  note: string | null;
}

/**
 * One sentence's source, as the composer returns it beside the reply (`composer.ts`
 * `sentenceSourceSchema`; Contract 3's invariant and the page's `§drift` row 107, "Per sentence, as
 * the invariant says"): the sentence copied as written, and the facts and knowledge-base rows THAT
 * sentence was written from. The figure, date and business-claim guards read a sentence against the
 * entry under it and never against the reply's ids as a whole (`guards.ts` `factsBehind`).
 */
export interface SentenceSource {
  sentence: string;
  factIds: string[];
  kbIds: string[];
}

/** What the desk did with one turn: the planned send (planned-send.ts), in the desk's own terms. */
export interface DeskResult {
  runId: string;
  /** send: a reply goes (or went, in dry run). none: nothing goes. hold: held with or without an acknowledgement. */
  decision: 'send' | 'none' | 'hold';
  partyId: string;
  channel: 'whatsapp' | 'sms' | 'email' | null;
  windowState: 'open' | 'shut';
  templateId: string | null;
  bubbles: RenderedBubble[];
  factIds: string[];
  kbIds: string[];
  guards: Record<GuardName, GuardVerdict>;
  approver: string | null;
  /** The conversation's open held items after this run, oldest first (a copy). */
  held: HeldItem[];
  delivered: boolean;
  stageAfter: string;
  calls: ModelCallRecord[];
  /** Why nothing went, or what went wrong, in one line. */
  note: string | null;
  /** The route and the proposal in one line, so a report shows why the reply is what it is. */
  summary: string | null;
  error: string | null;
  /** The outbound turn id the reply landed as, when it did. */
  landedTurnId: string | null;
  composerCalls: number;
  /**
   * The messages from the same party that landed while this run was writing its reply
   * (`TurnOptions.lateArrivals`): nothing went, and the gateway hands the desk the turn again with
   * them joined, so one reply answers both (answers 2, 27, 91; the page's Desk API row, fault C).
   */
  joined?: string[];
}

/** What the gateway gives the desk with a turn. */
export interface TurnOptions {
  /**
   * The same party's messages that have landed since the turn's newest one and join it, asked just
   * before the reply goes: any at all, and this run sends nothing and returns them as `joined`.
   */
  lateArrivals?: () => Turn[];
  /** The job this conversation was opened for, when the intake already has one. */
  jobId?: string;
  /**
   * A turn on a booked job that its handyman holds: the desk answers it only with the date picker,
   * and otherwise sends nothing so the turn stays his.
   */
  pickerOnly?: boolean;
  /**
   * Why the case router sent this message to Ben's queue before any reply beyond an acknowledgement
   * (PRD.md requirement 2): only the acknowledgement may be sent.
   */
  escalation?: readonly RouterEscalation[];
  /**
   * The danger now the case router read in this message, its belts' or its model's (batch 5): the
   * turn gets the safety line for it as a danger in the words would (rulings 256, 279).
   */
  danger?: SafetyEmergencyKind;
  /** The case router read anger aimed at us, its model or its words: Ben's complaint routing (ruling 238). */
  angerAtUs?: boolean;
  /** The questions the case router's model read in this message, in the customer's words. */
  questions?: readonly string[];
}

export interface DeskLike {
  handleTurn(file: CaseFile, turn: Turn, opts?: TurnOptions): Promise<DeskResult>;
  clockPass(file: CaseFile): Promise<DeskResult>;
}

// ---------------------------------------------------------------- what a specialist returns

/** Contract 3 gather: facts with sources, and a proposal. Never prose. */
/** The one job-list question's words (the page's `§nets` R11; answer 187) and its ask-ledger subject, asked once per conversation. */
export const JOB_LIST_QUESTION = "Is that everything, or anything else while we're there?";
export const JOB_LIST_SUBJECT = 'anything_else' as const;

export interface Proposal {
  /** The one subject to ask next, with short labels of what is unknown about it; null when nothing to ask. */
  nextQuestion: {
    subject: 'job' | 'postcode' | 'same_address' | 'media' | 'anything_else' | 'timeframe';
    unknowns: string[];
    /** Stable material unknown, recorded on the ledger only when the ask is sent. */
    key?: string;
  } | null;
  offerCall: boolean;
  /** Say once, on the first reply of a job that arrived without a photo, that one would help if easy. Not a question. */
  mentionPhotos: boolean;
  /** A photo has arrived on the thread and has not been thanked for yet, whichever turn brought it: the ledger's one thanks is still owed (checklist 1.7). */
  thankForMedia: boolean;
  ready: boolean;
  /** Every part of the turn the specialist holds for Ben, each its own held item (X25); empty when it holds nothing. */
  holds: ProposalHold[];
}

/**
 * regulated from Scoping; Service's reasons (service/hold-reasons.ts); money beyond a quote line, acceptance in chat,
 * a failed draft, a stale quote and a chase the desk may say nothing about from Quoting; a date change, an unconfirmed date, "cannot book" on a picker
 * showing no dates, and a callback for help to book while it shows none, from Scheduling.
 * `acceptedInChat`: the same turn also said yes to the quote, whatever the reason.
 * `rest`: on a regulated hold, the work we do the same message also asked for, which is still scoped (scoping-tools.ts workBesideRegulated).
 */
export interface ProposalHold {
  reason:
    | HoldException
    | 'acceptance'
    | 'draft_failed'
    | 'stale_quote'
    | 'cannot_book'
    | 'quote_chase'
    | 'postcode_after_send';
  match: string;
  acceptedInChat?: boolean;
  rest?: string;
}

export interface SpecialistReturn {
  specialist: 'scoping' | 'quoting' | 'scheduling' | 'service';
  /** Ids of the facts this pass recorded on the file. */
  factIds: string[];
  proposal: Proposal;
  calls: ModelCallRecord[];
  error: string | null;
  /**
   * What a lane hands the composer: facts with their sources, never sentences (tone rule T7, answer 28,
   * audit row 100). How each kind of note is said, and what may not be said beside it, is the composer's own rule
   * (composer.ts `laneNoteLine`), so no lane writes words the composer reads as prose.
   */
  notes?: LaneNote[];
  /** One line of evidence for the run summary. */
  note?: string | null;
  /** Every tool call the pass made through its lane's MCP connection, with the server that answered (mcp/connection.ts). */
  toolCalls?: ToolCallRecord[];
  /**
   * Quoting only: the draft failed because the model did not write it, with the HTTP status the
   * provider refused the call with (null when it had none). Absent for a refusal or any other failure.
   */
  modelFailure?: { status: number | null };
  /** Service only: everything the turn asked was the gas item, which the gas line going with this reply answers. */
  onlyTheGasItem?: boolean;
}

/** A figure or value read from a source, under the label the source gives it, with the fact that records it. */
export interface SourcedValue {
  label: string;
  value: string;
  factId: string;
}

/**
 * One fact a lane hands the composer, with its source: a fact id on the file, a knowledge-base id, or a link the
 * file records. `asked` is the lane's short label for the question it answers (service-specialist.ts `askedLabel`),
 * never words for the customer. A kind with no value says what the lane found (nothing booked, held for Ben): the
 * composer knows what each means.
 */
export type LaneNote =
  // The shared read server, any lane: what we already hold on a returning person's number (answer 148)
  | { kind: 'earlier_job'; items: Array<{ value: string; factId: string }>; askedAlready: boolean }
  // Service
  | { kind: 'answer_only' }
  | { kind: 'kb_answer'; asked: string; words: string; kbId: string; factId: string }
  | { kind: 'record_item'; asked: string; item: string; values: SourcedValue[] }
  | { kind: 'record_field'; asked: string; field: string; value: string; factId: string }
  | { kind: 'record_masked'; asked: string; field: string }
  | { kind: 'no_source'; asked: string | null }
  | { kind: 'change_unread'; field: string }
  | { kind: 'address_incomplete' }
  | { kind: 'change_noted'; field: string; value: string | null; factId: string }
  | { kind: 'change_read_back'; field: string; factId: string }
  | { kind: 'booked_job'; asked: string; values: SourcedValue[] }
  // Scheduling
  | { kind: 'no_booking_to_move' }
  | { kind: 'booked_date'; words: string; factId: string }
  | { kind: 'date_unconfirmed' }
  | { kind: 'no_date_to_confirm' }
  | { kind: 'date_change_held' }
  | { kind: 'picker_link'; url: string; factId: string }
  | { kind: 'lead_time'; factId: string }
  | { kind: 'dates_with_quote' }
  | { kind: 'no_lead_time' }
  | { kind: 'dates_held' }
  | { kind: 'no_picker_link' }
  | { kind: 'cannot_book' }
  // Quoting
  | { kind: 'quote_unpriced'; drafted: boolean }
  // Before the draft, once per conversation: more than one job is named or the customer is still sending (`§nets` R11; answer 187)
  | { kind: 'job_list_check' }
  // Scoping: they asked which job we mean after the one confirmation question; the job the call recorded (answer 186)
  | { kind: 'job_from_call'; job: string; factId: string }
  | { kind: 'quote_draft_failed' }
  | { kind: 'quote_unreadable' }
  | { kind: 'quote_scope_unpriced'; scope: string[]; notIncluded: string[]; assumptions: string[] }
  | { kind: 'quote_on_its_way'; factId: string | null }
  | { kind: 'quote_stale'; status: string; factId: string | null }
  | { kind: 'quote_reissued'; amount: string; link: string; factId: string; issue: ReissueKind }
  | { kind: 'quote_reissued_before' }
  // A chase (`§routing` "Chasing a quote"): the state quote_status read, and the link as a fact id or as the row gave it
  | {
      kind: 'quote_chase';
      state: QuoteChaseState | 'nothing_held' | 'unreadable';
      link: { factId: string } | { url: string } | null;
    }
  | { kind: 'quote_accepted'; factId: string | null }
  | { kind: 'accepted_in_chat'; linkFactId: string | null }
  | { kind: 'money_beyond_quote'; scope: string[] | null }
  | { kind: 'quote_figures'; figures: Array<{ label: string; factId: string }>; asked: string[] }
  | { kind: 'shared_title'; title: string; factIds: string[] }
  | { kind: 'quote_lines'; scope: string[]; notIncluded: string[]; assumptions: string[] }
  | { kind: 'quote_link'; factId: string }
  | { kind: 'money_beyond_figures' }
  | { kind: 'not_ready' };

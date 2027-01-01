/**
 * Contract 2 - the Conversation (the page's `§contracts`, Contract 2; the file is still called the
 * case file in code and in the `comms_v2_case_files` table).
 *
 * The job's folder. One per job, never per channel, with every party on it. It is the only state
 * specialists share; nothing passes between them any other way.
 *
 * Every call here is a pure function over the file's record: it returns a refusal or applies the
 * change in place. Turns are append only: what arrives late for a turn (a transcript, a restored
 * link) is an amendment linked to it (`amendTurn`), never an edit. A fact without a source is
 * refused, and a figure from a quote line that was not read live. The stages move only
 * through `setStage`, the stale-quote reopen included. The ask ledger is keyed by turn; it refuses a
 * second ask of an unanswered subject and a second thank, and it is also where anything the desk
 * does once per thread is recorded, so a second attempt at it is refused by the same row (the
 * missed-call acknowledgement, checklist 3.5). The conversation holds its intent and every change
 * of it with the turn that caused it, and the router's reading of each turn.
 *
 * Escalation holds an item, not the conversation (the page's `§escalation`, answers 155, 165): the
 * file carries a list of held items, each with what was asked, why, who may release it, since when
 * and the tool, row or lane that would have answered it, and each released on its own with the
 * approver's words. Every held item is also in the flag record. A send carries a run id, an
 * approver and the facts it was written from.
 */
import type { AddPaperRequest, CasePlacement, HomePlaceKind, TailoringVersion } from '@handy-os/contracts';
import type { CustomerRequest } from './requests';
import { randomUUID } from 'node:crypto';
import { isCallRecordKey, type ModelRoute } from './record-types';
import {
  e164Of,
  upgradeRole,
  type CanonicalKey,
  type ChannelKind,
  type ResolveResult,
  type Role,
} from './identity';
import { callerSide, fullPostcodeIn, fullPostcodesIn, partHeldBy } from './lexicon';
import type { HeldAsk, HoldException, RouteContinuity, RoutedParty } from './route-types';
import type { CallOffer } from './call-offer';
import type { ScopingCallRecord } from './scoping-call-route';
import type { CustomerContextBlock } from './customer-context';
import { writtenWords } from './sign-off';
import { noteHold } from './trace-notes';

// ---------------------------------------------------------------- the record

/**
 * The stages of the desk's conversation, separate from the job's lifecycle.
 */
export const STAGES = ['first_contact', 'scoping', 'ready', 'quoted', 'accepted', 'booked', 'done'] as const;
export type Stage = (typeof STAGES)[number];

/**
 * The moves the stages allow: forward one step, back to scoping while nothing is quoted, and done
 * from anywhere. The walk is otherwise forward only; the single step back is the stale-quote reopen,
 * which `reopenStaleClosed` asks `setStage` for and `isStaleQuoteReopen` names.
 */
export function stageMoveAllowed(from: Stage, to: Stage): boolean {
  if (from === to) return false;
  if (to === 'done') return true;
  const i = STAGES.indexOf(from);
  const j = STAGES.indexOf(to);
  if (j === i + 1) return true;
  if (to === 'scoping' && from === 'ready') return true;
  return false;
}

/**
 * The stages that close a file: the job is booked or done
 * (answer 112; the page's `§state` "The Conversation", X22). A closed file is never where a person's next turn lands (store.ts
 * `newestOpenFor`), so a later message opens a new conversation, which starts from the Person
 * (person-context.ts): the closed one's job, quote and booking reach it as context, so after booking
 * the desk keeps talking (answers 156, 183). A file also closes after 30 days quoted with no
 * acceptance (the watch skill, orchestration `watch.ts`, answer 125) and by hand (`closeByHand`). A booked file's clocks still
 * run (channels/live-clock.ts), because a hold on it is still Ben's.
 */
export const CLOSED_STAGES: readonly Stage[] = ['booked', 'done'];

export function isClosed(stage: Stage): boolean {
  return CLOSED_STAGES.includes(stage);
}

export type ReplyChannel = 'whatsapp' | 'sms' | 'email';
/** Which WhatsApp sender carries the thread: the Twilio number, or the coexistence number Meta serves directly. */
export type WhatsAppTransport = 'twilio' | 'meta';

/** The channels a customer writes on, so writing on one records it: a form and a call are neither written on nor replied to. */
const WRITTEN_ON_CHANNELS: ReadonlySet<ChannelKind> = new Set<ChannelKind>(['whatsapp', 'sms', 'email']);

export interface PartyChannel {
  kind: ChannelKind;
  /** The canonical address on the wire: E.164 for a phone channel, the lowercase email for email. */
  address: string;
  /**
   * When the customer last wrote on this channel, which is what makes it a channel they use rather
   * than one we can reach them on. Null: never. On WhatsApp it is also the 24-hour window clock.
   */
  lastInboundAt: string | null;
  /** WhatsApp has refused this channel's number, as last read when a web form arrived (`formReach`). */
  notOnWhatsApp?: boolean;
  /** WhatsApp only: the sender the customer last wrote to, so the reply goes back the same way. Null: not yet known, Twilio is assumed. */
  transport?: WhatsAppTransport | null;
  /** Email only: the thread the customer wrote on, so the reply stays on it (channels/email-adapter.ts). */
  thread?: { subject: string | null; messageId: string | null; references: string[] } | null;
}

/**
 * The conversation's copy of who the customer is with, kept in step with the Person record
 * (desk/control.ts `syncControl`; the page's Conversation row "control: read from the Person").
 * Present only while a named person is in control; the one sender reads it and refuses any
 * approver that is not a person (`§control`, "The hard stop").
 */
export interface PartyControl {
  /** `human:<email or user id>`: the person who has this customer. */
  approver: string;
  /** The reason they gave taking over, as they typed it (a free-text leaf the scrub regenerates). */
  reason: string;
  since: string;
}

export interface Party {
  personId: string;
  role: Role;
  name: string | null;
  canonical: CanonicalKey;
  channels: PartyChannel[];
  /** The party has said text only; the desk never offers a call again. */
  prefersText: boolean;
  /** The party has already rung us; "is it OK if we call" is never asked. */
  alreadyRung: boolean;
  /** A call has been offered to this party on this file. */
  callOffered: boolean;
  /** Set while a person is in control of this customer (desk/control.ts); absent is the desk's. */
  control?: PartyControl;
  /**
   * The company this person named as theirs, which marks them commercial on Ben's job list
   * (`keepAnEyeOf` in @handy-os/quoting; answer 159, "Anyone with a company name"). It stays on the
   * conversation it was named in, so that badge reads every conversation of theirs. The customer
   * reading counts it as one signal about the property. Absent while nobody has named one.
   */
  companyName?: string | null;
}

export type TurnKind = 'text' | 'media' | 'call_transcript' | 'form' | 'portal_action' | 'system';
export type Direction = 'inbound' | 'outbound';

export interface TurnMedia {
  id: string;
  kind: 'image' | 'video';
  mime: string;
  /** Local path once downloaded; the adapter downloads on arrival. */
  path: string | null;
  url: string | null;
  /** Set once by describe_media. */
  description: MediaDescriptionRecord | null;
  /**
   * Whether the file was mirrored to durable storage on arrival (desk/media-durability.ts).
   * `local_only` is lost on the next deploy and the thread shows it as a failure. Absent on
   * media that landed before this was recorded, which was never mirrored.
   */
  stored?: 'durable' | 'local_only';
  /**
   * Set only when the file behind `url` was lost and put back from the old desk's copy of the same
   * message under a new name (server/comms-v2/media-backfill.ts): the url it replaced, when, and
   * how it was paired: by the turn's `providerMessageId`, by the isolated rule, or by a person.
   */
  restored?: { from: string; at: string; by: 'message_id' | 'isolated' | 'person' };
}

export interface MediaDescriptionRecord {
  kind: 'image' | 'video';
  description: string;
  confidence: 'low' | 'medium' | 'high';
  model: string;
  at: string;
}

export interface Turn {
  id: string;
  at: string;
  channel: ChannelKind;
  direction: Direction;
  partyId: string;
  kind: TurnKind;
  body: string;
  media: TurnMedia[];
  /** Outbound only. */
  runId: string | null;
  approver: string | null;
  /**
   * Outbound only, on a person's own message: `handyman` when the job's handyman wrote it from his
   * app (@handy-os/comms `sendHandymanMessage`). Ben and the handyman both send as `party:<id>`, so
   * the approver alone cannot tell them apart; absent, a person's message is Ben's.
   */
  sentAs?: 'handyman';
  /** Only on the desk's reading of a burst (desk/turn-window.ts): the ids of the messages it carries, oldest first. Never on a turn stored on the file. */
  burst?: string[];
  /**
   * Outbound only, on a reply the desk wrote to a customer turn: the ids of the messages that turn
   * carried (`messagesOf`). Absent on a person's own words and on a reply written before it was
   * recorded, which answer everything before them (`customerTurnUnanswered`).
   */
  answers?: string[];
  requestIds?: string[];
  nudgeFromTurnId?: string;
  /**
   * Inbound call turns from the telephony intake only: the `calls` row the turn was made from.
   * The same call passed again (its transcript and summary landing after hang-up) fills in this
   * turn rather than adding one (channels/channel-gateway.ts `attachCall`).
   */
  callId?: string;
  /**
   * Inbound turns handed over by a durable intake only (the inbound email store,
   * channels/inbound-email-store.ts): the provider's delivery, such as `resend:<email id>`. A
   * delivery a file already holds is never landed again (channels/channel-gateway.ts).
   */
  deliveryId?: string;
  /**
   * Inbound only: the CRM client (service_clients.id) this turn's own address proved on a proven
   * channel (desk/identity.ts `resolveKnown`, answer 126). The customer's record is read for this
   * turn only when it carries one; a web-form or call turn, or one from a key linked only through a
   * form, never does, whatever an earlier turn of the same person proved.
   */
  customerId?: string | null;
  /**
   * A delivery's turn only: the desk run that returned a result on it, whatever it decided (a
   * reply, a hold, nothing). A delivery handed over again whose turn has neither this nor a reply
   * covering it (`coveredByReply`) goes to the desk again (channels/channel-gateway.ts).
   */
  handledBy?: string;
  /**
   * Inbound turns carrying media only: the provider's id for the message (Twilio's MessageSid, Meta's
   * message id), so a photo or video that was not stored durably can be traced to the provider's
   * copy and to the old desk's copy of the same message rather than matched by arrival time.
   */
  providerMessageId?: string;
  /**
   * Nothing writes this. The typing indicator names the inbound turn's `deliveryId` (Twilio's
   * MessageSid, with a `whatsapp:` prefix), which a burst's turn takes from its newest message.
   */
  twilioMessageSid?: string;
  /**
   * Inbound call turns only: the call was a voicemail, or a note left when nobody answered, so
   * nobody spoke to the customer on it (the captain, 26 Oct 2026). Absent on a connected call.
   */
  voicemail?: boolean;
  /**
   * Inbound only: how many photos or videos the customer sent that never reached us (an MMS on
   * SMS, a download that failed), so the desk knows they tried rather than reading an empty turn.
   */
  mediaFailed?: number;
  /**
   * Inbound only: what the customer sent that the desk cannot open, as they would call it ("voice
   * note", "document"), one entry each, so it is not mistaken for a photo that failed to arrive.
   */
  unopened?: string[];
  /**
   * Inbound only: how many voice notes the turn's words were transcribed from at intake (ruling
   * 206). The words are in `body` like typed ones; this says they were spoken.
   */
  voiceNotes?: number;
}

/** A turn's failure fields from an adapter's failures: photos and videos that did not arrive are counted, anything else is named. */
export function failedMediaFields(
  failures: ReadonlyArray<{ what?: string }>,
): Pick<Turn, 'mediaFailed' | 'unopened'> {
  const failed = failures.filter((f) => !f.what).length;
  const unopened = failures.flatMap((f) => (f.what ? [f.what] : []));
  return { ...(failed ? { mediaFailed: failed } : {}), ...(unopened.length ? { unopened } : {}) };
}

/**
 * How many of each kind a turn carried, as the thread shows it: "1 photo", "2 videos", "1 photo and
 * 1 video"; empty for none. A burst can carry both, and naming only the first kind told the router
 * and composer a video was a photo.
 */
export function mediaCountLabel(media: readonly Pick<TurnMedia, 'kind'>[]): string {
  return (['image', 'video'] as const)
    .map((kind) => {
      const n = media.filter((m) => m.kind === kind).length;
      const noun = kind === 'image' ? 'photo' : 'video';
      return n ? `${n} ${noun}${n > 1 ? 's' : ''}` : '';
    })
    .filter(Boolean)
    .join(' and ');
}

/** The thread's note for media a turn carried that never reached us or cannot be opened; empty when there was none. */
export function mediaFailedNote(turn: Turn): string {
  const n = turn.mediaFailed ?? 0;
  const notes =
    n > 0 ? [`[${n} photo${n > 1 ? 's or videos' : ' or video'} sent that did not reach us]`] : [];
  const kinds = Array.from(new Set(turn.unopened ?? []));
  if (kinds.length) {
    const counted = kinds.map((k) => {
      const c = turn.unopened!.filter((u) => u === k).length;
      return `${c} ${k}${c > 1 ? 's' : ''}`;
    });
    notes.push(`[${counted.join(' and ')} sent, which you cannot open]`);
  }
  return notes.join(' ');
}

/** The thread's note on a turn whose words came from a voice note; empty for a typed one. */
export function voiceNoteNote(turn: Pick<Turn, 'voiceNotes'>): string {
  const n = turn.voiceNotes ?? 0;
  return n > 0 ? `[sent as ${n > 1 ? `${n} voice notes` : 'a voice note'}: the words are transcribed]` : '';
}

/** The ids of the messages a turn the desk is answering carries: each message of a burst, or the turn itself. */
export function messagesOf(turn: Turn): string[] {
  return turn.burst ?? [turn.id];
}

/**
 * The customer's questions the case router read in a turn, kept so that a later run of the turn still
 * names them: the router's own record keeps only their count, as an event holds no person's words.
 */
export interface TurnQuestions {
  /** The turn the desk answers: the newest message of a burst. */
  turnId: string;
  questions: string[];
}

/** Keeps the questions read in a turn; a later reading of the same turn replaces them, an empty one changes nothing. */
export function keepQuestions(file: CaseFile, turnId: string, questions: readonly string[]): void {
  if (!questions.length) return;
  file.turnQuestions = [
    ...(file.turnQuestions ?? []).filter((kept) => kept.turnId !== turnId),
    { turnId, questions: [...questions] },
  ];
}

export function questionsOf(file: Pick<CaseFile, 'turnQuestions'>, turnId: string): string[] {
  return file.turnQuestions?.find((kept) => kept.turnId === turnId)?.questions ?? [];
}

/**
 * A quick run of customer messages the gateway is holding for the desk (desk/turn-window.ts), kept on
 * the file from the first message until the desk pass that reads them has finished. The quiet window
 * is timed in the gateway's memory, so this is what lets a clock pass tell a burst a live process is
 * still timing or answering from one a restart left behind (desk/gateway.ts `clock`).
 */
export interface TurnWait {
  partyId: string;
  channel: ChannelKind;
  /** The messages, oldest first. */
  turnIds: string[];
  /** When the burst goes to the desk if nothing more arrives: the newest message's arrival plus the quiet window. */
  dueAt: string;
  /** The gateway holding it, one per process; a wait any other gateway holds was left by a restart. */
  holder: string;
  /** When it was handed to the desk; null while it is still waiting for quiet. */
  handedAt: string | null;
}

/** Whether a turn on the file is part of the turn the desk is answering: that turn itself, or one message of a burst read as one turn. */
export function isTurnOf(t: Turn, turn: Turn): boolean {
  return turn.burst ? turn.burst.includes(t.id) : t.id === turn.id;
}

export type FactSource =
  /**
   * `carried` marks the location a customer's yes copied in from the carried postcode (answer 224): the
   * job's location, but never spoken back, since a yes is not the customer giving the address again (answer 220).
   */
  | {
      kind: 'thread';
      turnId: string;
      sourceTurnIds?: string[];
      carried?: true;
      /** Call facts confirmed by Ben or the evidenced post-call reading; no repeated question. */ callConfirmed?: true;
    }
  | { kind: 'quote_line'; quoteRef: string; line: string }
  | { kind: 'knowledge_base'; entryId: string }
  | { kind: 'customer_record'; customerId: string; field: string }
  | { kind: 'diary'; rowId: string }
  | { kind: 'media_description'; turnId: string; mediaId: string }
  | { kind: 'seed'; note: string }
  /**
   * What the Person record carried into this conversation when it opened (desk/person-context.ts;
   * `§state`, answer 148): an earlier conversation, a quote on their number, a booking or an invoice,
   * with the key and the channel of the turn the context was read on (answer 176 reads that).
   */
  | {
      kind: 'person_context';
      personId: string;
      item: 'thread' | 'quote' | 'booking' | 'invoice' | 'location';
      ref: string;
      viaKey: CanonicalKey;
      viaChannel: ChannelKind;
    };

export interface Fact {
  id: string;
  key: string;
  value: string;
  source: FactSource;
  at: string;
  by: string;
  /** How sure the reader that wrote it was, 0 to 1: the lead agent's brief carries it (WP3). Absent elsewhere. */
  confidence?: number;
}

/** The subjects the desk asks a customer about. The ledger also carries one-per-thread markers that are not questions. */
export const ASK_SUBJECTS = ['media', 'postcode', 'access', 'someone_in', 'handoff', 'job'] as const;
export type AskSubject = string;

/**
 * One subject of the ask ledger, keyed by turn (Contract 2): the turn it was asked on, answered on
 * and thanked on, each the newest turn on the file when it was written. The times beside them are
 * for display; a rule that orders the ledger against the thread reads the turn ids (`turnIndex`),
 * because the sandbox ages times and two turns can share one.
 */
export interface LedgerEntry {
  subject: AskSubject;
  askedAt: string | null;
  answeredAt: string | null;
  thankedAt: string | null;
  /** The turn the subject was last asked on; absent on an entry written before the ledger was keyed by turn. */
  askedTurnId?: string | null;
  answeredTurnId?: string | null;
  thankedTurnId?: string | null;
  /** How many times the subject has been asked on this file, across every channel. */
  askCount: number;
}

export type ApproverSlot =
  | { kind: 'human'; id: string }
  /** A rule-based approver is a legal value from day one and has no rules until the landlord service attaches. */
  | { kind: 'rules'; id: string; then: { kind: 'human'; id: string } };

/**
 * What would have answered a held item, had it existed: a tool on a lane's server, a reviewed
 * knowledge row, or a lane for the intent (answers 155, 165; Contract 3a's "no lane"). `rule` names
 * the ruling that keeps an item Ben's where no tool would answer it (a complaint, a callback): the
 * page leaves that case open, so it is one kind in this list and nowhere else (MISSING_KINDS).
 */
export const MISSING_KINDS = ['tool', 'row', 'lane', 'rule'] as const;
export type MissingKind = (typeof MISSING_KINDS)[number];

export interface Missing {
  kind: MissingKind;
  /** The tool, the knowledge row's subject, the lane or intent, or the ruling, in a few words. */
  name: string;
}

/**
 * One held item (Contract 2; answer 155): a part of the conversation the desk could not answer,
 * waiting for a person while the rest carries on. The conversation carries a list of them, each
 * released on its own with the approver's words (`releaseItem`); the conversation itself is never
 * held, and no item stops it: Ben's complaint, refund and trust lines leave only their item waiting
 * (answer 247), and gas and regulated work are answered (answer 254).
 */
export interface HeldItem {
  /**
   * The lead agent's turn failed at the model: the HTTP status the provider refused it with, null
   * when it had none (a time-out, a dropped connection). The number decides whether the turn is run
   * again by itself (model-retry.ts `modelFailureIsTransient`), never a reading of the reason's
   * words. Absent on any other item, and on one held before 24 Nov 2026.
   *
   * `asksNothing`: the case router read the turn as asking nothing (a thanks, a pause). The rule's
   * release keeps it (`HoldRelease.asksNothing`), because the turn run again is not read again and
   * its reply then answers no question of theirs, whatever the model reports.
   */
  modelFailure?: { status: number | null; asksNothing?: true };
  optOutReview?: {
    sourceTurnIds: string[];
    proposedKind: 'none' | 'call_only' | 'calls_allowed' | 'all_contact' | 'delivery_status' | null;
    confidence: number | null;
    threshold: number;
  };
  scopeReview?: { jobId: string; sourceTurnId: string; versionIds: string[] };
  /** A reply the lead drafted for a person who holds the thread, bound to that hold (`staff-suggestion.ts`). */
  staffSuggestion?: { holdId: string };
  requestId?: string;
  id: string;
  /** What was asked: the customer's words for the part held, or what the desk was doing. */
  asked: string;
  /**
   * Why it is held, in the desk's words; it may quote the customer (a change of details names the
   * new address), so the scrub rewrites it as free text (server/scrub/plan.ts `reason`).
   */
  reason: string;
  /** Who may release it. */
  approver: ApproverSlot;
  since: string;
  /** The tool, row or lane that would have answered it. */
  missing: Missing;
  /** The router exception that raised it, when one did. */
  exception: HoldException | null;
  /** The turn that raised it; null for an item raised off a turn (a clock pass, a background draft). */
  turnId: string | null;
  /** What the desk said about the item since it was raised, oldest first. Never a customer's words: a new question is its own item. */
  notes: string[];
  /**
   * The guard failures behind an item a refused reply raised. Never the refused reply itself: no
   * composed reply is kept as a sendable draft (answer 185; firstmate decision f1-shape Q1, 22 Sep
   * 2026: no draft now, not at B1).
   */
  failures: string[];
  /**
   * Put above every other card on Ben's desk: a turn the desk could not read (answer 170 - the
   * fallback route failed too, or the failed reading named an exception nothing in code re-read,
   * answer 212), or an item re-chased the next working morning because nobody picked it up
   * (answer 177, `raisePriority`). One flag, so the desk has one notion of priority.
   */
  onTop?: boolean;
  /**
   * Ben's "keep this" on a money card (answer 216): the desk clears a money card itself once a live
   * quote line answers it (`§nets` R2), except a card he has marked, which stays until he answers or
   * releases it. A deliberate mark by the item's approver, never read off a tap, an open or a draft.
   * Absent while unmarked.
   */
  kept?: KeptMark;
  /**
   * A reply the lead agent wrote that the autonomy ladder holds for a person to approve (`send_proposed`):
   * approved, it goes through the one gate as written; declined, it never goes. Unlike a refused
   * reply (answer 185), these words passed every guard: they wait only on the ladder's level.
   */
  proposal?: SendProposal;
}

/** The send a `send_proposed` item holds, as the desk would have handed it to the gate. */
export interface SendProposal {
  channel: ReplyChannel;
  /** The words as they would have gone, one paragraph a bubble. */
  body: string;
  template: { id: string; variables: Record<string, string> } | null;
  /** The desk run that wrote it, and the key its send would have gone under. */
  runId: string;
  key: string;
  /** A nudge's reply: the agent's message it follows up. */
  unansweredSince?: string;
  nudge?: number;
  /** The call offer the reply carries. An older held reply may name the next working morning. */
  offer?: 'now' | 'next_working_morning';
  /** The reply answers what the customer asked: approved and gone, the quote's follow-ups run from it. */
  answers?: boolean;
  /** The customer messages the reply was written for (a burst's), so the pickup that returned any of them dates the reminders' clock when it is approved. */
  sources?: string[];
}

/** Who marked a held item to keep, and when (`keepItem`). */
export interface KeptMark {
  approver: ApproverSlot;
  at: string;
}

/** A held item as `holdItem` takes it: the id, the time and the notes are the file's to write. */
export interface HoldItemInput {
  requestId?: string;
  approver: ApproverSlot;
  asked: string;
  reason: string;
  missing: Missing;
  exception?: HoldException | null;
  turnId?: string | null;
  failures?: string[];
  /** How the flag record files it: `refused_reply` for a reply the guards refused (answer 185); otherwise `held`. */
  flag?: Flag['kind'];
  /** The card goes on top of Ben's desk (answer 170). */
  onTop?: boolean;
  proposal?: SendProposal;
  /** The turn failed at the model (`HeldItem.modelFailure`). */
  modelFailure?: HeldItem['modelFailure'];
}

/**
 * One entry in the flag record (answer 165): every held item is flagged when it is raised, and a
 * reply the guards refused is flagged with what was asked and why it was refused (answer 185). The
 * record is kept whatever becomes of the item, so it is counted weekly as the backlog of tools and
 * rows to add, never read as an alert.
 */
export interface Flag {
  id: string;
  at: string;
  kind: 'held' | 'refused_reply';
  /** The held item it records; null for a refused reply that held nothing of its own. */
  itemId: string | null;
  asked: string;
  reason: string;
  missing: Missing;
  turnId: string | null;
}

export interface HoldRelease {
  /** The held item released. Absent on a release recorded before held items, which cleared the single hold. */
  itemId?: string;
  /**
   * The customer's turn the released item was held on. Kept on a release by the model-retry rule,
   * which is counted a turn (model-retry.ts `modelRetriesOf`); absent on any other release, and on
   * one recorded before 24 Nov 2026, whose turn is read from the flag record instead.
   */
  turnId?: string | null;
  /**
   * A release by the model-retry rule of a turn the case router read as asking nothing
   * (`HeldItem.modelFailure`). Absent on any other release.
   */
  asksNothing?: true;
  approver: ApproverSlot;
  words: string;
  at: string;
  /** Why the item was held. */
  reason: string;
  /** What the item said was asked. */
  asked?: string;
  /** How many turns stood on the thread when the hold was released, so a rule can count what has happened since. Not a timestamp: the sandbox ages those. */
  turnsBefore: number;
  /** Each subject's ask count at the release, so a rule can count the asks since it without clearing the ledger. */
  asksBefore: Record<AskSubject, number>;
}

/**
 * The intent catalogue (the page's "Intent-first routing"): what the person wants from this
 * conversation now. The router names one each turn and the lane registry maps it to lanes; a call
 * with no words is not routed, so it has none.
 */
export const INTENTS = [
  'quote_request',
  'after_quote',
  'booking',
  'paying',
  'job_in_progress',
  'general_question',
  'aftercare',
  'complaint_refund_trust',
  'change_of_details',
  'sales',
  'chasing_quote',
  'accepting_in_chat',
  'changing_booked_date',
  'asking_for_call',
  'someone_else_existing_job',
  'stop_messaging',
  'not_ready_or_more',
  'regulated_work',
  'not_a_customer',
] as const;
export type Intent = (typeof INTENTS)[number];

/** One change of intent and the turn that caused it (Contract 2; X2). */
export interface IntentChange {
  from: Intent | null;
  to: Intent;
  turnId: string;
  at: string;
}

/**
 * The router's reading of one turn, kept on the conversation (the page's routing step 5): the
 * intent it named, the lanes it chose, the exceptions and safety nets it raised, and why.
 */
export interface RouteRecord {
  turnId: string;
  /** The messages of a burst the route read as one turn (`messagesOf`), oldest first; absent for a single message. */
  messages?: string[];
  at: string;
  intent: Intent | null;
  lanes: string[];
  exceptions: string[];
  nets: string[];
  reason: string | null;
  /** Continue, shift, a further job, or a new job (Contract 3); absent on a route kept before the intent-first router. */
  continuity?: RouteContinuity;
  /** The party the router named as addressed (Contract 3). */
  party?: RoutedParty;
  /** The router read the turn as asking to reduce or negotiate the price: an observed customer context signal. */
  priceNegotiation?: true;
  /** The subjects the turn asked about that no lane answered, each a held item (X31; Contract 3a's "no lane"). */
  held?: HeldAsk[];
  /**
   * Every subject the router's reading named, primary first (`Route.asks`), without the customer's
   * words: the lanes alone cannot say whether a turn got one lane because the reading named one
   * subject or because two subjects share a lane, so a turn whose second half was never named
   * reads exactly like a turn that only had one. Stored so that reading is inspectable after the
   * fact and a single label over a mixed turn can be found in the record rather than only by a
   * live drive. Absent on a route kept before it was stored, and on the fallback route, which
   * named nothing.
   */
  asks?: Intent[];
  /**
   * The half of the turn that no reading named, where the conversation itself says one was there:
   * the job the desk is still scoping, whose lane this turn's route did not carry (router.ts R12).
   * `kept` where R12 put the lane back inside the two-lane cap, and the conversation's intent then
   * stays with the job; `not_routed` where both lanes were already taken, or the turn routed no
   * lane at all, and the job half went unanswered, which is also a held item. It is the one
   * unnamed half anything can detect: a second subject that is neither named by the reading nor
   * the conversation's own standing work leaves nothing behind to find it by.
   */
  unnamed?: { intent: Intent; lane: string; what: 'kept' | 'not_routed' };
  /**
   * The router's reading failed and the fallback route ran (answer 170): why, what failed after it
   * if it failed too, and when Ben was paged for it. `named` are the exceptions the failed reading's
   * own output named where nothing in code re-read them, on the one failure the fallback route does
   * not run (router.ts `fallbackNamed`): the names alone, never the output's text.
   */
  fallback?: { error: string; failed: string | null; pagedAt: string | null; named?: string[] };
}

/**
 * What arrived for a turn after it was appended (the page's drift row 6.2): a call's transcript
 * landing after hang-up, or a photo's link put back after a deploy lost the file. It is appended
 * beside the turn and linked to it; the turn itself is never edited. `turnAsRead` is the turn with
 * its amendments applied, which is what every reader of a turn's words or media takes.
 */
export type TurnAmendment =
  | { id: string; turnId: string; at: string; kind: 'transcript'; body: string; by: string }
  | {
      id: string;
      turnId: string;
      at: string;
      kind: 'media_restored';
      mediaId: string;
      url: string;
      path: string | null;
      restored: NonNullable<TurnMedia['restored']>;
      by: string;
    };

/** A turn amendment as `amendTurn` takes it: the id and the time are the file's to write. */
export type TurnAmendmentInput =
  | { turnId: string; kind: 'transcript'; body: string; by: string }
  | {
      turnId: string;
      kind: 'media_restored';
      mediaId: string;
      url: string;
      path: string | null;
      restored: NonNullable<TurnMedia['restored']>;
      by: string;
    };

export interface Job {
  type: string | null;
  location: string | null;
  quoteRef: string | null;
  bookingRef: string | null;
}

export interface ModelCallRecord {
  role: 'router' | 'specialist' | 'composer' | 'vision' | 'lead' | 'transcribe';
  model: string;
  /** The effort the call was asked for; Haiku 4.5 has no effort control, so it is the intent only. */
  effort: 'low' | 'medium' | 'high' | 'extra-high' | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The call's cost in pence, unrounded (a record kept before 23 Sep 2026 carries whole pence); null when agent-cost.ts does not price the model. */
  costPence: number | null;
  /** The call's latency, request to answer. */
  durationMs: number;
  /**
   * The conversation the call was made for, its turn and its desk run (the page's `§boxes`
   * "Observability, cost tracker"; `§drift` rows 23, 24 and 69; answer 30): the turn's client stamps
   * them on every call it makes (desk/model-health.ts `TurnModelWatch`) and `recordRun` fills any a
   * call reached the file without. Absent only on a record kept before 23 Sep 2026.
   */
  caseId?: string;
  turnId?: string | null;
  runId?: string;
  /**
   * Which road the call took; `packages/agents/src/models/layer.ts` owns routing policy.
   * Absent on a record kept before the gateway landed, which reads as `direct`,
   * and on a description served from the cache, which carries `cached` instead.
   */
  route?: ModelRoute;
  /** A vision description read from the description cache: no provider was called, so no route. */
  cached?: true;
  /**
   * The model id the gateway reported serving the call with: "the exact dated model version is not
   * recoverable through the gateway, so the record keeps whatever the gateway reports instead"
   * (answer 199). `model` stays the id we asked for, which is what agent-cost.ts prices and what
   * the desk's own model rulings (answers 30, 189) are written in. Null on any other route.
   */
  reportedModel?: string | null;
  /** A transcription only: the seconds of audio the provider billed, which is what its cost is priced from. */
  audioSeconds?: number;
}

/**
 * What one desk run cost and decided, kept on the conversation whether or not anything was sent
 * (`§boxes` "Observability, cost tracker": "cost per conversation including held turns", answer 30).
 * A send's own `calls` are the same records as its run's; a held turn, a turn answered with a meant
 * silence and a quote drafted in the background have no send, so this is the one place their cost
 * is. The route the run took is the turn's `RouteRecord` (`routes`, by `turnId`).
 */
export interface RunRecord {
  runId: string;
  /** The customer turn the run answered; null for a run off any turn (a background draft). */
  turnId: string | null;
  at: string;
  /** `turn`: a customer turn through the desk. `call`: a call turn read, at hang-up or when its transcript lands later. `background_draft`: the quote drafted off the reply path. `voice_note`: a turn's voice notes transcribed at intake, before the desk read it. `found_work_read`: Handy's reading of a handyman's video or voice note of work found on site. */
  kind: 'turn' | 'call' | 'background_draft' | 'voice_note' | 'found_work_read';
  /** What the desk decided (DeskResult.decision); null for a run that decides nothing (a draft). */
  decision: 'send' | 'none' | 'hold' | null;
  /** Every model call the run made, each stamped with this conversation, turn and run. */
  calls: ModelCallRecord[];
  /** The run's cost in whole pence, the calls that carry a price summed unrounded and rounded once (`pencePriced`); null when none does. */
  costPence: number | null;
  /** How many calls carry no price (a model agent-cost.ts does not know), so a null or low cost is not read as free. */
  unpricedCalls: number;
  /** The run's model latency: the calls' durations summed. */
  durationMs: number;
  /** Every tool call the lanes made on the run, `server.tool` in order, one entry per call and a refused one marked `server.tool refused` (`§boxes` "tool calls"); empty when none ran. */
  tools: string[];
  /**
   * The one line the desk wrote about the run: its route, its proposal, and every lane error on it
   * (desk/desk.ts `summarise`, which already writes `<lane> error: <error>`). Kept so a turn the
   * desk could not answer part of leaves a trace on the turn, not only in the process log. Absent
   * on a run kept before 26 Sep 2026, and null on a run the desk wrote no summary for.
   */
  summary?: string | null;
  /**
   * Every model call on the run that came back with nothing the desk could use, in the order they
   * happened (desk/model-health.ts `TurnModelWatch.failures`). This is the ONE record of a
   * specialist's unusable answer: its whole-turn hold is correctly dropped where the reply is
   * still right (answer 215, "No card - the page is enough"), its lane note with it, so without
   * this the failure leaves no trace a person could ever see. A refusal is not here: the model
   * declining is not a failure (model-health.ts), and the lane says so in `summary`. Absent on a
   * run kept before 26 Sep 2026; empty on a run where every call answered.
   */
  failures?: RunFailure[];
}

/**
 * One model call on a run that did not come back with an answer the desk could use. `provider`: no
 * answer came back (the request threw - any HTTP status, auth, a spend cap, an outage, a timeout).
 * `output`: an answer came back and could not be used. Structural, never a reading of the error's
 * words (models/layer.ts `failureKindOf`). The same shape the model-health row keeps, so the record
 * on the turn and the number in the health read describe the same thing
 * (desk/model-health.ts `ModelFailure`).
 */
export interface RunFailure {
  role: ModelCallRecord['role'];
  model: string;
  /** The provider's or the client's error, verbatim. */
  error: string;
  kind: 'provider' | 'output';
  /**
   * The lane whose model call it was, where the run knows it: found by the call's own record in
   * that lane's `SpecialistReturn.calls`, never by reading the error. Absent on a router, composer
   * or vision call, and on a run kept before 26 Sep 2026.
   */
  lane?: string;
  /**
   * The HTTP status a `provider` failure came back with, where it had one (402 out of credit, 401 a
   * bad key, 429, a 5xx). Absent on a time-out, on an `output` failure, and on a run kept before
   * 24 Nov 2026.
   */
  status?: number;
}

/** What a send measured as it went (`§voice`, "Every send records its characters, bubbles and sentences beside its cost"). */
export interface SendMeasure {
  /** Characters the writer wrote across the bubbles that went: not the renderer's greeting or sign-off lines, nor the bubble breaks. */
  characters: number;
  /** Bubbles as they went, a sign-off bubble included: what the customer received. */
  bubbles: number;
  /** Sentences over the same words as `characters`, each bubble with written words at least one. */
  sentences: number;
}

export interface RenderedBubble {
  text: string;
  /** The typing gap before this bubble, in milliseconds. */
  gapMs: number;
}

export interface SendRecord {
  runId: string;
  approver: string;
  partyId: string;
  channel: ReplyChannel;
  windowState: 'open' | 'shut';
  templateId: string | null;
  bubbles: RenderedBubble[];
  factIds: string[];
  kbIds: string[];
  /** Every model call behind this reply, so cost per thread is a number from day one. */
  calls: ModelCallRecord[];
  at: string;
  mode: 'dry_run' | 'live';
  /** Live delivery failed part way: `bubbles` are the ones that reached the customer. */
  partial: boolean;
  /** The outbound turn the send landed on the thread. */
  turnId: string | null;
  /** The send's characters, bubbles and sentences (`measureSend`); `recordSend` fills it. Absent only on a send kept before 23 Sep 2026. */
  measure?: SendMeasure;
}

export interface StageChange {
  from: Stage | null;
  to: Stage;
  at: string;
  /** The desk's own words about the move. Never a person's typed words, which go in `words`. */
  why: string;
  /** Who closed the file by hand, `human:<email or user id>`; absent on every move the desk or an event made. */
  approver?: string;
  /** What that person said closing it, as typed. */
  words?: string;
  /** Set only on a close by the 30-day stale quote rule (the watch skill). `reopenStaleClosed` is the one step back from it; no live path calls it yet, so a later message opens a new file. */
  staleQuote?: true;
  /** Set only on the step back a stale close allows: `reopenStaleClosed` putting the file at `quoted` because that quote was taken up. */
  reopened?: true;
}

/**
 * A landlord's record as the desk answers from it, read again on every message
 * (./landlord-home.ts). Days are ISO dates and money is pence; tenants are named only as their
 * landlord named them, and repairs and wishes only by the record's titles, never a tenant's words.
 */
export interface LandlordSummary {
  homes: LandlordHomeSummary[];
  /** Homes of theirs left out of `homes`: on a large list, those with nothing open and not named. */
  moreHomes: string[];
  plan: {
    /** Whether a landlord can join it now. */
    open: boolean;
    status: 'none' | 'joining' | 'active' | 'ended';
    monthlyFeePence: number;
    homesOnPlan: number;
    nextCharge: { on: string; pence: number } | null;
    owedPence: number | null;
    spendingLimitPence: number;
    emergencyLimitPence: number;
    cardSaved: boolean;
    foundingHomesLeft: number;
    endsOn: string | null;
  };
}

export interface LandlordHomeSummary {
  propertyId: string;
  address: string;
  onPlan: boolean;
  tenants: string[];
  nextVisit: {
    day: string | null;
    dueOn: string;
    half: 'am' | 'pm' | null;
    handyman: string | null;
    booked: boolean;
  } | null;
  lastVisit: { day: string; needsWork: string[]; reportSent: boolean } | null;
  repairs: { title: string; stands: string; day: string | null }[];
  papers: { kind: string; dueOn: string; state: 'in date' | 'runs out soon' | 'overdue' }[];
  /** Kinds a let home needs that are not on file. */
  missingPapers: string[];
  /** What their tenants have asked to have done at the next visit. */
  wishes: string[];
}

export interface TenantHome {
  propertyId: string;
  address: string;
  postcode: string | null;
  /** Earlier and open repairs at the home, newest first. */
  repairs: { title: string; reportedAt: string; open: boolean }[];
  /** What this tenant has put right themselves at the home, newest first, that has not come back. */
  sorted?: { issueId: string; title: string }[];
  /** What the home's file says is where, and what is in it, in words the desk may say. Absent when empty. */
  file?: {
    places: { thing: string; where: string; note: string }[];
    inventory: string[];
    /** How many items are on file; `inventory` holds only the first of them. */
    inventoryTotal: number;
  };
}

/** The chat file a paper is filed from: a photo the desk copied, or a PDF still with the provider. */
export type ChatPaperSource = { documentId: string } | { ref: string };

/** A small change to a landlord's own record. No money moves in any of them. */
export type LandlordChange =
  | { kind: 'visit_day'; propertyId: string; day: string; slot: 'am' | 'pm' }
  | { kind: 'next_visit'; propertyId: string; title: string }
  | { kind: 'home_place'; propertyId: string; place: HomePlaceKind; where: string }
  | {
      kind: 'home_item';
      propertyId: string;
      item: string;
      make: string;
      model: string;
      year: number | null;
    }
  | {
      kind: 'paper';
      propertyId: string;
      source: ChatPaperSource;
      paper: Omit<AddPaperRequest, 'documentId'>;
    };

export interface CaseFile {
  /**
   * Which version of the desk's tailoring this customer was placed in when the conversation opened
   * (./tailoring.ts). Absent for a customer who wrote before the test began: tailored, and not counted.
   */
  tailoring?: CasePlacement;
  /**
   * A change said back to the landlord and waiting for their yes in their next message. Kept only
   * once the reply that says `line` has gone.
   */
  landlordAsk?: { change: LandlordChange; line: string; turnId: string; at: string };
  /** What their yes did, or why it could not, for the reply to the turn that carried it. */
  landlordDone?: { turnId: string; text: string };
  /** The home or homes the person rents (./tenant-home.ts). Absent for everyone else. */
  homes?: TenantHome[];
  /** The record of the landlord writing (./landlord-home.ts). Absent for everyone else. */
  landlord?: LandlordSummary;
  /**
   * This conversation is about the landlord's own record rather than a piece of work: it has no job,
   * and a new job they ask for is another conversation's.
   */
  landlordAccount?: true;
  /** The home a landlord lets that this piece of work is at (./let-home-work.ts). */
  letHome?: { propertyId: string; address: string };
  /** They said work guessed onto a let home is somewhere else: a home they then name is still taken. */
  letHomeElsewhere?: true;
  briefCompletedAt?: string;
  scopeReviewTurnId?: string;
  /**
   * The turn whose change to quoted work the desk asked her to confirm before re-pricing. Where she
   * asked for no price the desk asks "shall we update?" once; a yes on her next message re-prices.
   * Added work she asked a price for is priced at once and never waits here (HAO-846). A pending
   * ask waits for her yes or no (see `pendingSettled`); nothing is held or frozen while it waits.
   */
  requoteAskedTurnId?: string;
  /**
   * The work that change added to the quote, as the router read it from her words:
   * what her yes is a yes to. Recorded with `requoteAskedTurnId` and dropped with it; on her yes the
   * added jobs go on the job list, so the re-price owes each a line of its own.
   */
  requoteChange?: { added: string[] };
  requests?: CustomerRequest[];
  /** Contact-control generation read before drafting; the gate rejects a draft from an earlier owner. */
  contactRevision?: string;
  /** The job this prepared desk turn addresses, including a new enquiry beside an existing visit. */
  contactJobId?: string;
  id: string;
  openedAt: string;
  parties: Party[];
  turns: Turn[];
  stage: Stage;
  stageHistory: StageChange[];
  facts: Fact[];
  ledger: LedgerEntry[];
  /** The open held items, oldest first (Contract 2; answer 155). Empty when nothing is held. */
  held: HeldItem[];
  /** Every release of a held item, oldest first, with the approver's words. */
  releases: HoldRelease[];
  /** The flag record (answer 165): every held item and every refused reply, kept after release. */
  flags: Flag[];
  /** What this conversation is about now, one of the intent catalogue; null until the router names one. */
  intent: Intent | null;
  /** Every change of intent with the turn that caused it, oldest first (`setIntent`). */
  intentHistory: IntentChange[];
  /** The router's reading of each turn it read, one per turn (`recordRoute`). */
  routes: RouteRecord[];
  /** Late additions to turns already on the file, each linked to its turn (`amendTurn`); a turn itself is never edited. */
  amendments: TurnAmendment[];
  /** How many turns stood on the thread when it was first found being scoped, so convergence counts only the replies since. Null until then. */
  scopingFrom: number | null;
  job: Job;
  sends: SendRecord[];
  /** Run ids that have been sent, so one run id sends once. */
  sentRunIds: string[];
  /** The gate key of every send the gate turned down, once per refusal, so the next attempt goes under a fresh key. Absent when none. */
  refusedSends?: string[];
  /** Every desk run on the conversation with its model calls and cost, sent or not (`recordRun`). Absent on a file stored before 23 Sep 2026; read it through `runsOf`. */
  runs?: RunRecord[];
  /** Bursts of customer messages the gateway is holding for the desk or has handed to it and not yet seen answered (`TurnWait`). Absent or empty when none. */
  waits?: TurnWait[];
  /** The router's reading of each turn's questions (`keepQuestions`). Absent while no turn has asked one. */
  turnQuestions?: TurnQuestions[];
  /**
   * The call offer on this conversation (answer 250; desk/call-offer.ts): offered, declined or
   * taken, with its one nudge. Absent until the desk makes the offer, and on every conversation
   * while call-first is switched off.
   */
  callOffer?: CallOffer | null;
  /**
   * When the customer last asked, out of hours, to be rung later (ISO). Ben's ring list reads it for a
   * quote over the ring line (packages/quoting/src/ring-list.ts). Absent until they do.
   */
  callAskedAt?: string;
  /**
   * When a call became owed (ISO): we missed a call they asked for, or they asked for one when none
   * could ring. Ben's callback list reads it until a call connects (`callbackOwedAt` in ./call-situation).
   */
  callbackOwedAt?: string;
  /**
   * Set once, when scoping took the staff-call route for this case (`scopingCallRoute`): the trigger, the
   * turn and the one gap the quote gate named. Absent until then, and while the switch is off.
   */
  scopingCall?: ScopingCallRecord | null;
  /**
   * The quoter's questions put back on the gate (WP4, `reopenCaseGate` in ./gate.ts): the quote
   * agent's draft that asked them, and the fields it put back. Absent or null while nothing is reopened.
   */
  gateReopen?: GateReopenRecord | null;
  /**
   * How often the quoter's questions have reopened the gate on this case (`reopenCaseGate`). One is
   * all a case gets: after it, a draft's remaining questions are assumptions on the quote and the
   * draft goes to the handyman (`QUOTER_REOPENS_PER_CASE`). Absent before the first.
   */
  gateReopens?: number;
  /**
   * Ben marked the case scoped (WP4, `markCaseScoped` in ./gate.ts): the gate passes on what the
   * brief holds. The quoter's questions reopening the gate take it off. Absent or null while unmarked.
   */
  benMarkedScoped?: BenScopedMark | null;
  /**
   * The customer context (./customer-context.ts): evidence about the job's situation and the
   * customer's stated needs, the reading made of it, and Ben's marks. Beside the brief, never in it,
   * and never read by anything that prices. Absent until the first reading.
   */
  context?: CustomerContextBlock;
}

/** Who marked the case scoped, as an actor, and when. */
export interface BenScopedMark {
  by: string;
  at: string;
}

/** One field the quoter's questions put back, as the gate rule reads it. */
export interface GateReopenField {
  key: string;
  /** The taxonomy's label, or the quoter's question when the taxonomy does not name the field. */
  label: string;
  evidence: 'photo' | 'measurement' | 'answer';
  minConfidence: number;
}

export interface GateReopenRecord {
  /** The quote agent's draft whose high-impact questions reopened the gate; it waits for the answers. */
  versionId: string;
  fields: GateReopenField[];
  /** How many facts stood on the file at the reopen: a reopened field is met only by a later one. */
  atFact: number;
  atMessage: number;
  at: string;
}

export type Refusal = { ok: false; reason: string };
export type Outcome<T = void> = { ok: true; value: T } | Refusal;

const refuse = (reason: string): Refusal => ({ ok: false, reason });
const accept = <T>(value: T): Outcome<T> => ({ ok: true, value });

export type Clock = () => Date;

export interface CaseFileDeps {
  now?: Clock;
  newId?: (prefix: string) => string;
}

const defaultNewId = (prefix: string) => `${prefix}_${randomUUID()}`;

// ---------------------------------------------------------------- open

export interface OpenInput {
  identity: ResolveResult;
  channel: ChannelKind;
  address: string;
  firstTurn: Omit<Turn, 'id' | 'partyId' | 'direction' | 'runId' | 'approver'>;
}

/**
 * Creates a file from an identity result and the first turn, stage first contact. Refuses when
 * identity returned candidates rather than one person. The "already has an open file" refusal is
 * the store's (store.ts findOpenFor): a file cannot know about other files.
 */
export function open(input: OpenInput, deps: CaseFileDeps = {}): Outcome<CaseFile> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? defaultNewId;
  if (!input.identity.ok)
    return refuse(
      input.identity.reason === 'candidates'
        ? 'identity returned candidates; no file until a person picks one'
        : input.identity.detail,
    );
  const id = input.identity;
  const at = now().toISOString();
  const party: Party = {
    personId: id.personId,
    role: id.role,
    name: id.name,
    canonical: id.canonical,
    channels: [
      {
        kind: input.channel,
        address: input.address,
        lastInboundAt: WRITTEN_ON_CHANNELS.has(input.channel) ? input.firstTurn.at : null,
      },
    ],
    prefersText: false,
    // Opened on their call: they have spoken to us, unless it was a voicemail nobody answered.
    alreadyRung: input.channel === 'call' && !input.firstTurn.voicemail,
    callOffered: false,
  };
  const file: CaseFile = {
    id: newId('case'),
    openedAt: at,
    parties: [party],
    turns: [],
    stage: 'first_contact',
    stageHistory: [{ from: null, to: 'first_contact', at, why: 'opened' }],
    facts: [],
    ledger: [],
    held: [],
    releases: [],
    flags: [],
    intent: null,
    intentHistory: [],
    routes: [],
    amendments: [],
    scopingFrom: null,
    job: { type: null, location: null, quoteRef: null, bookingRef: null },
    sends: [],
    sentRunIds: [],
    runs: [],
  };
  const turn = appendTurn(
    file,
    { ...input.firstTurn, partyId: party.personId, direction: 'inbound', runId: null, approver: null },
    deps,
  );
  if (!turn.ok) return turn;
  return accept(file);
}

// ---------------------------------------------------------------- parties

export function partyOf(file: CaseFile, personId: string): Party | null {
  return file.parties.find((p) => p.personId === personId) ?? null;
}

/** Adds a party. Refuses when two parties would share a channel address. */
export function addParty(file: CaseFile, party: Party): Outcome<Party> {
  if (partyOf(file, party.personId)) return refuse('the party is already on the file');
  for (const existing of file.parties)
    for (const c of existing.channels) {
      if (party.channels.some((pc) => pc.kind === c.kind && pc.address === c.address))
        return refuse(`two parties would share the ${c.kind} address`);
    }
  file.parties.push(party);
  return accept(party);
}

// ---------------------------------------------------------------- turns

/**
 * Adds a turn. Refuses when the party is not on the file or the turn is out of order. An inbound
 * WhatsApp turn opens the window on the party's WhatsApp channel; the channel itself is the
 * gateway's to put there from the address the turn proves, never invented from another channel's.
 */
export function appendTurn(
  file: CaseFile,
  turn: Omit<Turn, 'id'> & { id?: string },
  deps: CaseFileDeps = {},
): Outcome<Turn> {
  const newId = deps.newId ?? defaultNewId;
  const party = partyOf(file, turn.partyId);
  if (!party) return refuse('the party is not on the file');
  const last = file.turns[file.turns.length - 1];
  if (last && Date.parse(turn.at) < Date.parse(last.at)) return refuse('the turn is out of order');
  if (turn.direction === 'outbound' && (!turn.runId || !turn.approver))
    return refuse('an outbound turn carries a run id and an approver');
  const t: Turn = { ...turn, id: turn.id ?? newId('turn') };
  file.turns.push(t);
  if (t.direction === 'inbound' && WRITTEN_ON_CHANNELS.has(t.channel)) {
    const ch = party.channels.find((c) => c.kind === t.channel);
    if (ch) ch.lastInboundAt = t.at;
  }
  return accept(t);
}

/**
 * Appends what arrived late for a turn already on the file (the page's drift row 6.2): a call's
 * transcript after hang-up, a photo's link put back. The turn is never edited; the amendment is
 * linked to it by id and `turnAsRead` applies it. Refuses a turn not on the file, an empty
 * transcript, and a media id the turn does not carry.
 */
export function amendTurn(
  file: CaseFile,
  input: TurnAmendmentInput,
  deps: CaseFileDeps = {},
): Outcome<TurnAmendment> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? defaultNewId;
  const turn = file.turns.find((t) => t.id === input.turnId);
  if (!turn) return refuse('the turn is not on the file');
  if (input.kind === 'transcript' && !input.body.trim()) return refuse('a transcript amendment needs words');
  if (input.kind === 'media_restored' && !turn.media.some((m) => m.id === input.mediaId))
    return refuse('the turn carries no such media');
  const amendment = { ...input, id: newId('amend'), at: now().toISOString() } as TurnAmendment;
  (file.amendments ??= []).push(amendment);
  return accept(amendment);
}

/** A turn as it now reads: the turn on the file with every amendment linked to it applied, newest last. The turn itself is untouched. */
export function turnAsRead(file: CaseFile, turn: Turn): Turn {
  const mine = (file.amendments ?? []).filter((a) => a.turnId === turn.id);
  if (!mine.length) return turn;
  let read: Turn = { ...turn, media: turn.media.map((m) => ({ ...m })) };
  for (const a of mine) {
    if (a.kind === 'transcript') read = { ...read, body: a.body };
    else
      read = {
        ...read,
        media: read.media.map((m) =>
          m.id === a.mediaId
            ? { ...m, url: a.url, path: a.path, stored: 'durable' as const, restored: a.restored }
            : m,
        ),
      };
  }
  return read;
}

/** Every turn on the file as it now reads (`turnAsRead`), in order. */
export function turnsAsRead(file: CaseFile): Turn[] {
  if (!file.amendments?.length) return file.turns;
  return file.turns.map((t) => turnAsRead(file, t));
}

/** The newest turn, and whether the customer has written since the desk last replied to them. */
export function lastTurn(file: CaseFile): Turn | null {
  return file.turns[file.turns.length - 1] ?? null;
}

export const CUSTOMER_MEDIA_REVIEW_TEXT =
  'I’m having a look at what you sent. You can tell me what needs doing here, or ask me to give you a ring.';

export const MEDIA_RECEIPT_TEXT = 'I’ll have a look at that.';

export function isAgentTurn(turn: Turn): boolean {
  return (
    turn.direction === 'outbound' &&
    (!!turn.approver?.startsWith('agent:') || !!turn.runId?.startsWith('approved:'))
  );
}

export function isMediaReceipt(turn: Turn): boolean {
  return (
    turn.direction === 'outbound' &&
    turn.approver === 'agent:desk' &&
    (turn.body === MEDIA_RECEIPT_TEXT ||
      turn.body === CUSTOMER_MEDIA_REVIEW_TEXT ||
      turn.body === "Got that, thanks. I'll have a look.") &&
    turn.answers?.length === 1 &&
    turn.answers[0]!.startsWith('media:')
  );
}

/**
 * Whether the party has written something the desk's replies to them have not answered: an inbound
 * turn after the newest turn any reply to them answered. A reply the desk wrote records the messages
 * it answered (`Turn.answers`), so a message that landed while that reply was being written - after
 * the turn it answers, before it was sent, so before it on the file - still counts; a reply with no
 * record (a person's own words, a reply written before the record) answers everything before it.
 * A media receipt acknowledges arrival only and does not answer the turn.
 * True when no answering reply has been sent to the party yet. The one-reply guard's question.
 */
export function customerTurnUnanswered(file: CaseFile, partyId: string): boolean {
  const upTo = answeredUpTo(file, partyId);
  return (
    upTo === null || file.turns.some((t, i) => i > upTo && t.partyId === partyId && t.direction === 'inbound')
  );
}

/** Whether the replies to the turn's party cover this turn, by `customerTurnUnanswered`'s position rule. */
export function coveredByReply(file: CaseFile, turn: Turn): boolean {
  const upTo = answeredUpTo(file, turn.partyId);
  return upTo !== null && file.turns.findIndex((t) => t.id === turn.id) <= upTo;
}

/** The position of the newest turn the replies to a party answer; null when nothing has been sent to them. */
function answeredUpTo(file: CaseFile, partyId: string): number | null {
  const index = new Map(file.turns.map((t, i) => [t.id, i]));
  let answeredTo: number | null = null;
  file.turns.forEach((t, i) => {
    if (t.partyId !== partyId || t.direction !== 'outbound' || isMediaReceipt(t)) return;
    const upTo = t.answers ? Math.max(-1, ...t.answers.map((id) => index.get(id) ?? i)) : i;
    answeredTo = Math.max(answeredTo ?? -1, upTo);
  });
  return answeredTo;
}

/** Whether a reply on the file records answering this message (`Turn.answers`). */
export function answeredByReply(file: CaseFile, turnId: string): boolean {
  return file.turns.some((t) => t.direction === 'outbound' && !!t.answers?.includes(turnId));
}

// ---------------------------------------------------------------- stage

/**
 * Moves the stage and records why. Refuses a move the stages do not allow, and ready without type and
 * location; a move to the stage it is already at is a no-op. The one step back is the stale-quote
 * reopen: asked for with `reopen`, it is allowed only from a file the 30-day rule closed, to
 * `quoted`, so every stage move goes through here (the page's drift row 6.2).
 */
export function setStage(
  file: CaseFile,
  to: Stage,
  why: string,
  deps: CaseFileDeps = {},
  opts: { reopen?: boolean; at?: string } = {},
): Outcome<StageChange> {
  const now = deps.now ?? (() => new Date());
  if (!STAGES.includes(to)) return refuse(`${to} is not one of the stages`);
  const reopen = !!opts.reopen;
  // A move to the stage the file is already at changes nothing and records nothing (the sweep, 27
  // Oct 2026: s004's lead moved to ready twice in one turn and the second was held as a refusal).
  if (!reopen && file.stage === to) return accept({ from: to, to, at: opts.at ?? now().toISOString(), why });
  if (reopen && !(staleClosed(file) && to === 'quoted'))
    return refuse('only a file closed as a stale quote reopens, and only to quoted');
  if (!reopen && !stageMoveAllowed(file.stage, to))
    return refuse(`the move ${file.stage} -> ${to} is not one the stages allow`);
  if (to === 'ready' && !(file.job.type && file.job.location))
    return refuse('ready needs the job type and the location');
  const change: StageChange = {
    from: file.stage,
    to,
    at: opts.at ?? now().toISOString(),
    why,
    ...(reopen ? { reopened: true as const } : {}),
  };
  file.stage = to;
  file.stageHistory.push(change);
  return accept(change);
}

export interface CloseInput {
  /** The desk's own words about what closed it: the event, or "closed by hand". */
  why: string;
  /** A person closing it by hand, `human:<email or user id>`. */
  approver?: string;
  /** What that person said, as typed. */
  words?: string;
  /** The booking that landed, written onto the job. */
  bookingRef?: string | null;
  /** A close by the 30-day stale quote rule. */
  staleQuote?: boolean;
}

/**
 * Closes the file (CLOSED_STAGES). `booked` walks forward from wherever the file stands, one step
 * at a time as `setStage` allows, because the booking is real whether or not the file saw every step
 * before it; `done` is a move from anywhere. Refuses a file already at or past the stage asked for,
 * so an event delivered twice changes nothing, and a hand close without a person.
 */
export function closeFile(
  file: CaseFile,
  to: 'booked' | 'done',
  input: CloseInput,
  deps: CaseFileDeps = {},
): Outcome<StageChange> {
  if (STAGES.indexOf(file.stage) >= STAGES.indexOf(to)) return refuse(`the file is already ${file.stage}`);
  if (input.approver !== undefined && !/^human:\S/.test(input.approver))
    return refuse('a hand close names the person, human:<email or user id>');
  if (to === 'booked') {
    for (const next of ['scoping', 'ready', 'quoted', 'accepted'] as const) {
      if (STAGES.indexOf(file.stage) >= STAGES.indexOf(next)) continue;
      const r = setStage(file, next, input.why, deps);
      if (!r.ok) return r;
    }
  }
  const r = setStage(file, to, input.why, deps);
  if (!r.ok) return r;
  if (input.approver) r.value.approver = input.approver;
  if (input.words?.trim()) r.value.words = input.words.trim();
  if (input.staleQuote) r.value.staleQuote = true;
  if (input.bookingRef) file.job.bookingRef = input.bookingRef;
  return r;
}

/** Whether the file stands closed by the 30-day stale quote rule, nothing having moved it since. */
export function staleClosed(file: CaseFile): boolean {
  return file.stage === 'done' && !!file.stageHistory[file.stageHistory.length - 1]?.staleQuote;
}

/**
 * Reopens a file the stale quote rule closed, back at `quoted`, because its quote was taken up after
 * all: the event then moves it on as it would have. A system turn records why. Refuses every other
 * file, so a file closed by its booking, its completion or by hand stays closed.
 */
export function reopenStaleClosed(
  file: CaseFile,
  why: string,
  deps: CaseFileDeps = {},
): Outcome<StageChange> {
  if (!staleClosed(file)) return refuse('only a file closed as a stale quote reopens');
  const now = deps.now ?? (() => new Date());
  const last = file.turns[file.turns.length - 1];
  const at = new Date(Math.max(now().getTime(), last ? Date.parse(last.at) : 0)).toISOString();
  const party = file.parties[0];
  const turn = appendTurn(
    file,
    {
      at,
      channel: 'form',
      direction: 'inbound',
      partyId: party!.personId,
      kind: 'system',
      body: `Reopened: the stale quote ${file.job.quoteRef ?? ''} was taken up (${why}).`,
      media: [],
      runId: null,
      approver: null,
    },
    deps,
  );
  if (!turn.ok) return turn;
  return setStage(file, 'quoted', `reopened: the stale quote was taken up (${why})`, deps, {
    reopen: true,
    at,
  });
}

/**
 * The one step back the walk through the stages allows, so `invariantViolations` admits it: a file the
 * 30-day stale quote rule closed, put back at `quoted` because that quote was taken up after all.
 * Both records must be there, the stale close it steps back from and the reopen itself, so every
 * other backward move stays refused. `stageMoveAllowed`, and with it `setStage`, is forward only:
 * this move is asked for by `reopenStaleClosed` alone, through `setStage`'s `reopen`.
 */
export function isStaleQuoteReopen(before: StageChange | null, change: StageChange): boolean {
  return (
    !!before?.staleQuote &&
    before.to === 'done' &&
    change.reopened === true &&
    change.from === 'done' &&
    change.to === 'quoted'
  );
}

// ---------------------------------------------------------------- intent and route

/**
 * Changes the conversation's intent, recording the turn that caused it (Contract 2: "Intent changes
 * only through the router, with the turn that caused it"). The router is the one caller. Refuses an
 * intent outside the catalogue, a turn not on the file, and no change.
 */
export function setIntent(
  file: CaseFile,
  to: Intent,
  turnId: string,
  deps: CaseFileDeps = {},
): Outcome<IntentChange> {
  const now = deps.now ?? (() => new Date());
  if (!(INTENTS as readonly string[]).includes(to)) return refuse(`${to} is not in the intent catalogue`);
  if (turnIndex(file, turnId) < 0) return refuse('the turn that caused it is not on the file');
  const from = file.intent ?? null;
  if (from === to) return refuse(`the intent is already ${to}`);
  const change: IntentChange = { from, to, turnId, at: now().toISOString() };
  file.intent = to;
  (file.intentHistory ??= []).push(change);
  return accept(change);
}

/** Keeps the router's reading of a turn on the conversation, once per turn. Refuses a turn not on the file and a turn already read. */
export function recordRoute(
  file: CaseFile,
  input: Omit<RouteRecord, 'at'>,
  deps: CaseFileDeps = {},
): Outcome<RouteRecord> {
  const now = deps.now ?? (() => new Date());
  if (turnIndex(file, input.turnId) < 0) return refuse('the turn is not on the file');
  const routes = (file.routes ??= []);
  if (routes.some((r) => r.turnId === input.turnId)) return refuse("that turn's route is already kept");
  const record: RouteRecord = { ...input, at: now().toISOString() };
  routes.push(record);
  return accept(record);
}

// ---------------------------------------------------------------- facts

const FIGURE_SOURCES: ReadonlySet<FactSource['kind']> = new Set<FactSource['kind']>([
  'quote_line',
  'customer_record',
]);
const RE_FIGURE_VALUE = /£\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:pounds?|quid|gbp)\b|\b\d+p\b/i;

/**
 * Adds an established fact with its source. Refuses no source, and a figure whose source is not a
 * live quote line or a customer record. Liveness is checked here as well as at the figure guard
 * (the page's drift row 6.2): a figure cited to a quote line is recorded only when the caller read
 * that quote live for figures this run and names it in `liveQuoteRefs`. Ben's own facts
 * (`INTERNAL_FACT_KEYS`) never reach a customer, so they are not asked for it. Ben's record of his
 * own call keeps a figure said on the call, from the call's turn, while that record is internal
 * (`isCallRecordFact`).
 */
export function recordFact(
  file: CaseFile,
  input: {
    key: string;
    value: string;
    source: FactSource | null | undefined;
    by: string;
    liveQuoteRefs?: ReadonlySet<string>;
    confidence?: number;
  },
  deps: CaseFileDeps = {},
): Outcome<Fact> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? defaultNewId;
  if (!input.source || !input.source.kind) return refuse('a fact without a source is refused');
  if (!input.key.trim() || !input.value.trim()) return refuse('a fact needs a key and a value');
  const figure = RE_FIGURE_VALUE.test(input.value);
  if (figure && !FIGURE_SOURCES.has(input.source.kind) && !isCallRecordFact(input.key.trim()))
    return refuse('a figure may only come from a live quote line or a customer record');
  if (
    figure &&
    input.source.kind === 'quote_line' &&
    !isInternalFact({ key: input.key.trim() }) &&
    !input.liveQuoteRefs?.has(input.source.quoteRef)
  )
    return refuse(
      `a figure may only come from a live quote line: quote ${input.source.quoteRef} was not read live for figures`,
    );
  const value = input.value.trim();
  const source = restatesCarriedLocation(file, input.key.trim(), value, input.source)
    ? { ...input.source, carried: true as const }
    : input.source;
  const fact: Fact = {
    id: newId('fact'),
    key: input.key.trim(),
    value,
    source,
    at: now().toISOString(),
    by: input.by,
    ...(input.confidence !== undefined ? { confidence: Math.min(1, Math.max(0, input.confidence)) } : {}),
  };
  file.facts.push(fact);
  if (fact.key === 'job_type') file.job.type = fact.value;
  if (fact.key === 'location') file.job.location = fact.value;
  const party = file.parties[0];
  if (party && fact.key === 'prefers_text') party.prefersText = /^(true|yes)$/i.test(fact.value);
  if (party && fact.key === 'already_rung' && /^(true|yes)$/i.test(fact.value)) party.alreadyRung = true;
  return accept(fact);
}

/** Kept once a reply has told a landlord their plan covers what they asked about. */
export const LANDLORD_PLAN_MENTIONED = 'landlord_plan_mentioned';

/**
 * Facts the desk writes for Ben, never for a customer: each carries an admin link, an internal note
 * or what he may want to request before pricing. They sit on the file like any other fact, so the
 * one place they are kept out of a customer reply is the composer boundary
 * (`customerVisibleFacts`). Any new fact written for Ben's eyes belongs in this list on the day it
 * is written.
 */
export const INTERNAL_FACT_KEYS: readonly string[] = [
  'ben_notified',
  'ben_chased',
  'ben_to_request',
  'quote_accepted',
  'quote_drafting',
  'quote_reissued',
  'quote_postcode',
  'call_recorded_outcome',
  'call_record',
  'declined_messages',
  'post_call_decided',
  'post_call_follow_up_waiting',
  'full_address_asked',
  LANDLORD_PLAN_MENTIONED,
];

/** True when the fact was written for Ben, not for the customer. Matches the key and any `key:label` form. */
export function isInternalFact(fact: Pick<Fact, 'key'>): boolean {
  return (
    fact.key === 'scoping_assessment' ||
    INTERNAL_FACT_KEYS.some((k) => fact.key === k || fact.key.startsWith(`${k}:`))
  );
}

/**
 * Ben's record of his own call (shared/ben-call-record.ts), which may carry a figure said on the
 * call: it is kept whole only while the record is internal, so it never reaches the composer.
 */
function isCallRecordFact(key: string): boolean {
  return isCallRecordKey(key) && isInternalFact({ key });
}

/**
 * A quote figure the quote has moved on from. Facts are append-only, so when a line's amount changes
 * (the desk reissuing an expired quote at a new price, most often) the old `quote_line:<label>` fact
 * stays beside the new one; the newest for a key on a quote is that quote's current figure, and
 * only it is shown to the composer or accepted by the figure guard.
 */
export function isSupersededFigure(file: CaseFile, fact: Fact): boolean {
  if (fact.source.kind !== 'quote_line' || !fact.key.startsWith('quote_line:')) return false;
  const ref = fact.source.quoteRef;
  const at = file.facts.indexOf(fact);
  return file.facts.some(
    (f, i) => i > at && f.key === fact.key && f.source.kind === 'quote_line' && f.source.quoteRef === ref,
  );
}

/** The source field prefix of a fact read from the customer's CRM record (service/customer-record.ts). */
export const RECORD_READ_FIELD_PREFIX = 'crm:';

/**
 * A fact that is true only as of the read that wrote it: a diary date, or anything read from the
 * customer's CRM record (an invoice's status and balance, a visit day). The composer is shown one,
 * and the figure and date guards accept one, only when this run looked it up; one from an earlier
 * turn may have moved since (an invoice paid, a visit moved).
 */
export function isReadThisRunOnly(fact: Pick<Fact, 'source'>): boolean {
  return (
    fact.source.kind === 'diary' ||
    (fact.source.kind === 'customer_record' && fact.source.field.startsWith(RECORD_READ_FIELD_PREFIX))
  );
}

/** The facts a customer reply may be written from: everything on the file except Ben's own, and Person context not yet speakable (`contextSpeakable`). */
export function customerVisibleFacts(file: CaseFile): Fact[] {
  return file.facts.filter((f) => !isInternalFact(f) && contextSpeakable(file, f));
}

/** The channels a person proves their own address on by writing (answer 126). */
const PROVEN_WRITTEN: ReadonlySet<ChannelKind> = new Set<ChannelKind>(['whatsapp', 'sms', 'email']);

/**
 * Whether a fact may be spoken back. Person context read on a web-form turn routes and holds but is
 * never spoken back until the person writes on a proven channel from that number or address (answer
 * 176, "Use it to route and to hold, never spoken back until the person writes on a proven channel";
 * X13): a party channel on WhatsApp, SMS or email at the key's own address that the person has
 * written on. Every other fact is speakable.
 *
 * The location an earlier conversation carried in is the one thing no channel unlocks (answer 220,
 * "never repeats the address to them unless they give it again on a channel they have proven"): the
 * desk reads it to ask the customer to confirm the job is at the same address (answer 224), and the address is spoken only once the person
 * gives it again themselves, which records a `location` fact of their own turn that is speakable as
 * any other. A yes to that confirmation is not giving it again: the copy it makes is the job's location
 * but stays unspeakable (`isConfirmedCarriedLocation`). So a carried location, confirmed or not, is
 * refused here whatever channel the turn came on.
 */
export function contextSpeakable(file: CaseFile, fact: Pick<Fact, 'source'>): boolean {
  if (isCarriedLocation(fact) || isConfirmedCarriedLocation(fact)) return false;
  return formContextProven(file, fact);
}

/**
 * Answer 176's test alone, with no carried-location rule in front of it: whether a fact may be acted on
 * in words the customer reads. Person context read on a web-form turn is not, until the person has
 * written from that same number or address on WhatsApp, SMS or email, because anyone can type a number
 * into a web form. Context read on any other channel, and every other fact, is. Read by
 * `contextSpeakable` and by the same-address confirmation (scoping-tools.ts `sameAddressAskable`).
 */
export function formContextProven(file: CaseFile, fact: Pick<Fact, 'source'>): boolean {
  const src = fact.source;
  if (src.kind !== 'person_context' || src.viaChannel !== 'form') return true;
  const party = partyOf(file, src.personId);
  if (!party) return false;
  const address = e164Of(src.viaKey) ?? src.viaKey.slice('email:'.length);
  return party.channels.some(
    (c) =>
      PROVEN_WRITTEN.has(c.kind) && !!c.lastInboundAt && c.address.toLowerCase() === address.toLowerCase(),
  );
}

/**
 * A location an earlier conversation carried in (answer 220): read by the desk's own rules through
 * person-context.ts `carriedLocation` and handed to no model (answer 46).
 */
export function isCarriedLocation(fact: Pick<Fact, 'source'>): boolean {
  return fact.source.kind === 'person_context' && fact.source.item === 'location';
}

/**
 * A `location` of a customer's turn that is the carried postcode, on a turn whose own words do not give
 * it: a yes to the same-address line, or a model restating what it was shown (answer 220). On a call
 * only the caller's side counts, so our side naming it on the call is not them giving it; a web form is
 * not a proven channel (answer 176), so nothing on a form turn gives it, whoever wrote the fact. Every
 * writer of a location goes through `recordFact`, which marks such a fact `carried` so it is never
 * speakable; only a postcode the customer gives on that turn, on a proven channel, becomes theirs.
 */
function restatesCarriedLocation(file: CaseFile, key: string, value: string, source: FactSource): boolean {
  if (key !== 'location' || source.kind !== 'thread' || source.carried) return false;
  const given = fullPostcodeIn(value);
  if (!given) return false;
  if (!file.facts.some((f) => isCarriedLocation(f) && fullPostcodeIn(f.value) === given)) return false;
  const turnId = source.turnId;
  const turn = file.turns.find((t) => t.id === turnId);
  if (turn?.kind === 'form') return true;
  const theirs = turn?.kind === 'call_transcript' ? callerSide(turn.body) : turn?.body;
  return !fullPostcodesIn(theirs).includes(given);
}

/** The carried location a customer's yes copied into the job (scoping-tools.ts `confirmSameAddress`): the job's location, never speakable. */
export function isConfirmedCarriedLocation(fact: Pick<Fact, 'source'>): boolean {
  return fact.source.kind === 'thread' && fact.source.carried === true;
}

/** The Person context on the file, speakable or not, for routing (answer 176: it routes and holds); never a carried location. */
export function personContextFacts(file: CaseFile): Fact[] {
  return file.facts.filter((f) => f.source.kind === 'person_context' && !isCarriedLocation(f));
}

/** The newest fact for a key. */
export function factFor(file: CaseFile, key: string): Fact | null {
  for (let i = file.facts.length - 1; i >= 0; i--) if (file.facts[i]!.key === key) return file.facts[i]!;
  return null;
}

// ---------------------------------------------------------------- the ask ledger

/** Where a turn stands on the thread, for ordering the ledger against it; -1 for a turn not on the file. */
export function turnIndex(file: CaseFile, turnId: string | null | undefined): number {
  return turnId ? file.turns.findIndex((t) => t.id === turnId) : -1;
}

export function ledgerEntry(file: CaseFile, subject: AskSubject): LedgerEntry | null {
  return file.ledger.find((l) => l.subject === subject) ?? null;
}

export function askedUnanswered(file: CaseFile, subject: AskSubject): boolean {
  const l = ledgerEntry(file, subject);
  return !!l && !!l.askedAt && !l.answeredAt;
}

/**
 * The questions the desk is waiting on from this turn: the subjects asked and unanswered since the
 * party's previous inbound turn. An older unanswered ask is not pending; the desk has written or
 * been answered on something else since.
 */
export function pendingAsks(file: CaseFile, turn: Turn): AskSubject[] {
  const at = turnIndex(file, turn.id);
  let previous = -1;
  for (let i = (at < 0 ? file.turns.length : at) - 1; i >= 0; i--) {
    const t = file.turns[i]!;
    if (t.direction === 'inbound' && t.partyId === turn.partyId) {
      previous = i;
      break;
    }
  }
  return file.ledger
    .filter((l) => l.askedAt && !l.answeredAt && turnIndex(file, l.askedTurnId) >= Math.max(previous, 0))
    .map((l) => l.subject);
}

export function everAsked(file: CaseFile, subject: AskSubject): boolean {
  return !!ledgerEntry(file, subject)?.askedAt;
}

/** Writes the ledger: asked, at the newest turn on the file. Refuses a subject already asked and unanswered. */
export function ask(file: CaseFile, subject: AskSubject, deps: CaseFileDeps = {}): Outcome<LedgerEntry> {
  const now = deps.now ?? (() => new Date());
  if (askedUnanswered(file, subject)) return refuse(`${subject} is already asked and unanswered`);
  let l = ledgerEntry(file, subject);
  if (!l) {
    l = { subject, askedAt: null, answeredAt: null, thankedAt: null, askCount: 0 };
    file.ledger.push(l);
  }
  l.askedAt = now().toISOString();
  l.askedTurnId = lastTurn(file)?.id ?? null;
  l.answeredAt = null;
  l.answeredTurnId = null;
  l.askCount += 1;
  return accept(l);
}

export function answered(file: CaseFile, subject: AskSubject, deps: CaseFileDeps = {}): Outcome<LedgerEntry> {
  const now = deps.now ?? (() => new Date());
  let l = ledgerEntry(file, subject);
  if (!l) {
    l = { subject, askedAt: null, answeredAt: null, thankedAt: null, askCount: 0 };
    file.ledger.push(l);
  }
  l.answeredAt = now().toISOString();
  l.answeredTurnId = lastTurn(file)?.id ?? null;
  return accept(l);
}

/** Writes the ledger: thanked. Refuses a subject already thanked. */
export function thanked(file: CaseFile, subject: AskSubject, deps: CaseFileDeps = {}): Outcome<LedgerEntry> {
  const now = deps.now ?? (() => new Date());
  let l = ledgerEntry(file, subject);
  if (l?.thankedAt) return refuse(`${subject} is already thanked`);
  if (!l) {
    l = { subject, askedAt: null, answeredAt: null, thankedAt: null, askCount: 0 };
    file.ledger.push(l);
  }
  l.thankedAt = now().toISOString();
  l.thankedTurnId = lastTurn(file)?.id ?? null;
  return accept(l);
}

// ---------------------------------------------------------------- held items and the flag record

export function approverLabel(slot: ApproverSlot): string {
  return slot.kind === 'human' ? slot.id : `rules:${slot.id}`;
}

export function sameApprover(a: ApproverSlot, b: ApproverSlot): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** The open held items, oldest first. */
export function openItems(file: CaseFile): HeldItem[] {
  return file.held;
}

/** Whether any part of the conversation is held. */
export function isHeld(file: CaseFile): boolean {
  return file.held.length > 0;
}

/** An open held item by id. */
export function heldItem(file: CaseFile, itemId: string): HeldItem | null {
  return file.held.find((i) => i.id === itemId) ?? null;
}

/** The oldest open item, whose age a chase is measured from; null when nothing is held. */
export function oldestItem(file: CaseFile): HeldItem | null {
  return file.held[0] ?? null;
}

/** The newest open item; null when nothing is held. */
export function newestItem(file: CaseFile): HeldItem | null {
  return file.held[file.held.length - 1] ?? null;
}

/** Every open item's reason in one line, oldest first, for a summary that shows the items together. */
export function heldReasons(file: CaseFile): string {
  return file.held.map((i) => i.reason).join('; ');
}

/** The held item a possible change to quoted work waits under: `scope_changed:<turn id>: ...`. */
export const SCOPE_CHANGED_HOLD = 'scope_changed:';

/** The opening of the hold the desk raises when a customer asks us to stop, and the words `optOutItem` reads back (desk.ts `optOutOnTurn`). */
export const OPT_OUT_HOLD = 'customer may have asked to stop';

/**
 * The item held because the customer asked us to stop, if one is open. Its reason is the record
 * of it (`holdItem`), so the opt-out is read back from the open items.
 */
export function optOutItem(file: CaseFile): HeldItem | null {
  return file.held.find((i) => i.reason.includes(OPT_OUT_HOLD)) ?? null;
}

/** Whether the conversation is held because the customer asked us to stop. */
export function optOutHeld(file: CaseFile): boolean {
  return !!optOutItem(file);
}

/**
 * What the send-time opt-out reads need of a file (sender.ts `knownAddressesOf`): its parties, its
 * flags and the turns a flag names. A persisted row read for them carries these alone
 * (database-store.ts `addressRecordsFromRows`), so the read never loads a whole file.
 */
export type AddressRecord = Pick<CaseFile, 'id' | 'parties' | 'flags'> & {
  turns: ReadonlyArray<Pick<Turn, 'id' | 'partyId' | 'channel'>>;
};

/**
 * The addresses this person's own stops on this file arrived on: read from the flag record, which a
 * release keeps, through each opt-out flag's turn to the party's address on that turn's channel.
 */
export function optOutArrivedOn(file: AddressRecord, personId: string): string[] {
  const party = file.parties.find((p) => p.personId === personId);
  if (!party) return [];
  const out: string[] = [];
  for (const f of file.flags) {
    if (!f.turnId || !f.reason.includes(OPT_OUT_HOLD)) continue;
    const turn = file.turns.find((t) => t.id === f.turnId);
    if (!turn || turn.partyId !== personId) continue;
    const address = party.channels.find((c) => c.kind === turn.channel)?.address;
    if (address) out.push(address);
  }
  return out;
}

/**
 * Holds one item (Contract 2; answer 155) and flags it (answer 165). The conversation carries on:
 * a second item beside the first is a second item, never a refusal. The same part raised again
 * while it is still open (the same exception and the same reason) is that item, returned as it
 * stands, so its fixed line and its flag come once per item and never per turn (answer 90).
 * Refuses an item with no reason, nothing asked, or nothing named as missing.
 */
export function holdItem(file: CaseFile, input: HoldItemInput, deps: CaseFileDeps = {}): Outcome<HeldItem> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? defaultNewId;
  const reason = input.reason.trim();
  const asked = input.asked.trim();
  if (!reason) return refuse('a held item needs a reason');
  if (!asked) return refuse('a held item records what was asked');
  if (!input.missing?.name?.trim() || !MISSING_KINDS.includes(input.missing.kind))
    return refuse('a held item names the tool, row or lane that would have answered it');
  const exception = input.exception ?? null;
  // One request may be held on several cards (a lane's hold and the price review): an item is the
  // same request's when it is also the same card, the reason's leading name.
  const card = (why: string) => why.split(':', 1)[0];
  const same = file.held.find((i) =>
    input.requestId
      ? i.requestId === input.requestId && i.exception === exception && card(i.reason) === card(reason)
      : !i.requestId && i.exception === exception && i.reason === reason,
  );
  if (same) {
    if (input.flag === 'refused_reply')
      flagRefusedReply(
        file,
        { asked, reason, missing: same.missing, turnId: input.turnId ?? null, itemId: same.id },
        deps,
      );
    return accept(same);
  }
  const at = now().toISOString();
  const item: HeldItem = {
    id: newId('held'),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    asked,
    reason,
    approver: input.approver,
    since: at,
    missing: { kind: input.missing.kind, name: input.missing.name.trim() },
    exception,
    turnId: input.turnId ?? null,
    notes: [],
    failures: input.failures ?? [],
    ...(input.onTop ? { onTop: true } : {}),
    ...(input.proposal ? { proposal: input.proposal } : {}),
    ...(input.modelFailure
      ? {
          modelFailure: {
            status: input.modelFailure.status,
            ...(input.modelFailure.asksNothing ? { asksNothing: true as const } : {}),
          },
        }
      : {}),
  };
  file.held.push(item);
  file.flags.push({
    id: newId('flag'),
    at,
    kind: input.flag ?? 'held',
    itemId: item.id,
    asked,
    reason,
    missing: item.missing,
    turnId: item.turnId,
  });
  noteHold(item);
  return accept(item);
}

/**
 * Flags a reply the guards refused (answers 165, 185): what was asked and why it was refused, for
 * later debugging. The flag holds nothing and carries no reply to send.
 */
export function flagRefusedReply(
  file: CaseFile,
  input: { asked: string; reason: string; missing: Missing; turnId?: string | null; itemId?: string | null },
  deps: CaseFileDeps = {},
): Outcome<Flag> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? defaultNewId;
  if (!input.reason.trim()) return refuse('a flag needs a reason');
  if (!input.asked.trim()) return refuse('a flag records what was asked');
  const flag: Flag = {
    id: newId('flag'),
    at: now().toISOString(),
    kind: 'refused_reply',
    itemId: input.itemId ?? null,
    asked: input.asked.trim(),
    reason: input.reason.trim(),
    missing: input.missing,
    turnId: input.turnId ?? null,
  };
  file.flags.push(flag);
  return accept(flag);
}

/**
 * Raise an open item's priority, so its card goes above every other on Ben's desk (`onTop`): what
 * the re-chase does the next working morning when neither the chase to Ben nor the escalation to
 * the owner was acted on (`§escalation` "Chasing the human"; `§case study` I; answer 177). Raising
 * it twice changes nothing, and nothing lowers it again: the item leaves the desk by being
 * released.
 */
export function raisePriority(file: CaseFile, itemId: string): Outcome<HeldItem> {
  const item = heldItem(file, itemId);
  if (!item) return refuse('no such open item');
  item.onTop = true;
  return accept(item);
}

/**
 * The customer raising an open item again in new words (answer 247): the item stands for them too,
 * so the reply stays silent on that part and the held-part guard reads it, with no second item and
 * no second fixed line for the one matter. Words the item already stands for change nothing.
 */
export function askedAgain(file: CaseFile, itemId: string, words: string): Outcome<HeldItem> {
  const item = heldItem(file, itemId);
  if (!item) return refuse('no such open item');
  const again = words.trim();
  if (again && !partHeldBy(again, item.asked)) item.asked = `${item.asked} / ${again}`;
  return accept(item);
}

/**
 * The desk's own words about an open item since it was raised: a later turn it answered with
 * nothing, what stopped a reply. `replace` restates the item's reason instead, for an item the
 * desk raised on its own step and now says again with what is true now. A customer's new question
 * is never a note: it is an item of its own (`holdItem`).
 */
export function noteOnItem(
  file: CaseFile,
  itemId: string,
  input: { note?: string; replace?: string; failures?: string[] },
): Outcome<HeldItem> {
  const item = heldItem(file, itemId);
  if (!item) return refuse('no such open item');
  const replace = input.replace?.trim();
  if (replace) item.reason = replace;
  const note = input.note?.trim();
  if (note && !item.notes.includes(note) && !item.reason.includes(note)) item.notes.push(note);
  if (input.failures?.length) item.failures = Array.from(new Set([...item.failures, ...input.failures]));
  return accept(item);
}

/**
 * Ben's "keep this" on a money card, or its undoing (answer 216). A marked card stays on his desk
 * when a live quote line would otherwise clear it (`§nets` R2), until he answers or releases it; the
 * mark changes nothing else about the item. Only a money card carries it, since no other card is one
 * the desk clears itself, and only the item's own approver sets or lifts it. Marking a marked card,
 * or lifting an unmarked one, changes nothing.
 */
export function keepItem(
  file: CaseFile,
  itemId: string,
  approver: ApproverSlot,
  keep: boolean,
  deps: CaseFileDeps = {},
): Outcome<HeldItem> {
  const now = deps.now ?? (() => new Date());
  const item = heldItem(file, itemId);
  if (!item) return refuse('that item is not open on this file');
  if (item.exception !== 'money')
    return refuse(
      'only a money card can be kept: the desk clears no other card itself, so every other item already stays until it is released',
    );
  if (!sameApprover(item.approver, approver))
    return refuse(`only ${approverLabel(item.approver)} may keep this item`);
  if (keep && !item.kept) item.kept = { approver, at: now().toISOString() };
  if (!keep) delete item.kept;
  return accept(item);
}

/**
 * Releases one held item with the approver's words (the page's "Release"): the other items stay
 * open, and the conversation was never held. Refuses no words, an item not open, and anyone other
 * than the approver the item names.
 */
export function releaseItem(
  file: CaseFile,
  itemId: string,
  approver: ApproverSlot,
  words: string,
  deps: CaseFileDeps = {},
): Outcome<HoldRelease> {
  const now = deps.now ?? (() => new Date());
  const item = heldItem(file, itemId);
  if (!item) return refuse(isHeld(file) ? 'that item is not open on this file' : 'the file is not held');
  if (!words.trim()) return refuse("release needs the approver's words");
  if (!sameApprover(item.approver, approver))
    return refuse(`only ${approverLabel(item.approver)} may release this item`);
  const rel: HoldRelease = {
    itemId: item.id,
    approver,
    words: words.trim(),
    at: now().toISOString(),
    reason: item.reason,
    asked: item.asked,
    turnsBefore: file.turns.length,
    asksBefore: Object.fromEntries(file.ledger.map((l) => [l.subject, l.askCount])),
  };
  file.releases.push(rel);
  file.held = file.held.filter((i) => i.id !== item.id);
  return accept(rel);
}

/**
 * The open items a person's words answer: the ones they name, or, naming none, the one item open
 * when only one is. Ben's reply releases only the item he answered, never every open item (answer
 * 247, 28 Sep 2026, which replaces checklist 7.4's "any reply releases the thread"): with more than
 * one open and none named, his words answer none of them, and each stays held, and chased, until he
 * answers or releases it by name. A person in control releases nothing whatever the reply names
 * (human-reply.ts, `§control`).
 */
export function itemsAnsweredBy(file: CaseFile, itemIds?: readonly string[] | null): HeldItem[] {
  if (itemIds?.length) return file.held.filter((i) => itemIds.includes(i.id));
  return file.held.length === 1 ? [...file.held] : [];
}

/**
 * Releases the items a person's words answer (`itemsAnsweredBy`) with those words, each on its own.
 * Refuses when any named item is not open or not theirs to release, releasing none, and when more
 * than one item is open and none is named (answer 247: a release names the item it answers);
 * nothing held releases nothing.
 */
export function releaseItems(
  file: CaseFile,
  approver: ApproverSlot,
  words: string,
  itemIds?: readonly string[] | null,
  deps: CaseFileDeps = {},
): Outcome<HoldRelease[]> {
  const items = itemsAnsweredBy(file, itemIds);
  const unknown = (itemIds ?? []).filter((id) => !heldItem(file, id));
  if (unknown.length) return refuse(`not open on this file: ${unknown.join(', ')}`);
  if (!itemIds?.length && file.held.length > 1)
    return refuse(`${file.held.length} items are open; name the one these words release`);
  if (!words.trim()) return refuse("release needs the approver's words");
  const other = items.find((i) => !sameApprover(i.approver, approver));
  if (other) return refuse(`only ${approverLabel(other.approver)} may release this item`);
  const out: HoldRelease[] = [];
  for (const i of items) {
    const r = releaseItem(file, i.id, approver, words, deps);
    if (!r.ok) return r;
    out.push(r.value);
  }
  return accept(out);
}

// ---------------------------------------------------------------- sends

/** Records an outbound reply after the sender confirms it. Refuses no run id or approver, and facts not on the file. */
export function recordSend(file: CaseFile, send: SendRecord): Outcome<SendRecord> {
  if (!send.runId?.trim()) return refuse('a send needs a run id');
  if (!send.approver?.trim()) return refuse('a send needs an approver');
  if (!partyOf(file, send.partyId)) return refuse('the party is not on the file');
  const known = new Set(file.facts.map((f) => f.id));
  const missing = send.factIds.filter((id) => !known.has(id));
  if (missing.length) return refuse(`facts named that are not on the file: ${missing.join(', ')}`);
  if (file.sentRunIds.includes(send.runId)) return refuse(`run ${send.runId} has already sent`);
  if (!send.measure) send.measure = measureSend(send.bubbles);
  file.sends.push(send);
  file.sentRunIds.push(send.runId);
  return accept(send);
}

/** A sentence ends at a full stop, a question mark or an exclamation mark, or at a line break; a bubble with words is at least one. */
const RE_SENTENCE_BREAK = /(?<=[.?!])\s+|\n+/;

/**
 * What a send measured as it went (`§voice`: "Every send records its characters, bubbles and
 * sentences beside its cost"). Bubbles are those that went, as the customer received them. The
 * writing, characters and sentences together, is measured over what the writer wrote
 * (`writtenWords`): the renderer's greeting and sign-off lines count in neither, so the characters a
 * sentence the page compares with Ben's are not tipped either way. Breaks between bubbles are not
 * counted; a bubble with any written words is at least one sentence.
 */
export function measureSend(bubbles: readonly RenderedBubble[]): SendMeasure {
  let characters = 0;
  let sentences = 0;
  for (const b of bubbles) {
    const words = writtenWords(b.text);
    if (!words) continue;
    characters += words.length;
    sentences += Math.max(1, words.split(RE_SENTENCE_BREAK).filter((x) => x.trim()).length);
  }
  return { characters, bubbles: bubbles.length, sentences };
}

// ---------------------------------------------------------------- runs and cost

/** The runs a file carries, empty on a file stored before runs were kept. */
export function runsOf(file: CaseFile): RunRecord[] {
  return file.runs ?? [];
}

/** A run as `recordRun` takes it: the time, the cost and the latency are the file's to write. */
export interface RunInput {
  runId: string;
  turnId: string | null;
  kind: RunRecord['kind'];
  decision: RunRecord['decision'];
  calls: ModelCallRecord[];
  tools?: string[];
  /** The desk's one line about the run (`RunRecord.summary`); absent keeps nothing. */
  summary?: string | null;
  /** The run's unusable and unreachable model calls (`RunRecord.failures`); absent keeps an empty list. */
  failures?: readonly RunFailure[];
}

/**
 * Keeps one desk run on the conversation, sent or not, so a held turn's cost is counted with the
 * rest (`§boxes` "Observability, cost tracker"). Every call is stamped with this conversation, the
 * turn and the run where it reached the file without them, so every model call on a turn carries
 * the conversation id (`§drift` rows 23, 24, 69; answer 30). Refuses a run already kept, a turn not
 * on the file, and a call stamped with another conversation's id.
 */
export function recordRun(file: CaseFile, input: RunInput, deps: CaseFileDeps = {}): Outcome<RunRecord> {
  const now = deps.now ?? (() => new Date());
  if (!input.runId?.trim()) return refuse('a run needs a run id');
  const runs = (file.runs ??= []);
  if (runs.some((r) => r.runId === input.runId)) return refuse(`run ${input.runId} is already kept`);
  if (input.turnId !== null && turnIndex(file, input.turnId) < 0)
    return refuse('the turn is not on the file');
  const foreign = input.calls.find((c) => c.caseId && c.caseId !== file.id);
  if (foreign) return refuse(`a ${foreign.role} call carries conversation ${foreign.caseId}, not this one`);
  const calls = input.calls.map((c) => ({
    ...c,
    caseId: file.id,
    turnId: c.turnId === undefined ? input.turnId : c.turnId,
    runId: c.runId ?? input.runId,
  }));
  const record: RunRecord = {
    runId: input.runId,
    turnId: input.turnId,
    at: now().toISOString(),
    kind: input.kind,
    decision: input.decision,
    calls,
    costPence: pencePriced(calls),
    unpricedCalls: calls.filter((c) => c.costPence == null).length,
    durationMs: calls.reduce((sum, c) => sum + (c.durationMs || 0), 0),
    tools: [...(input.tools ?? [])],
    summary: input.summary ?? null,
    failures: [...(input.failures ?? [])],
  };
  runs.push(record);
  return accept(record);
}

/**
 * Whole pence for a set of calls: their unrounded costs summed, then rounded once, so a held turn of
 * three calls at a fraction of a penny each is not read as free; null when no call carries a price.
 * The run, the conversation and the week each round their own total here, never a sum of rounded ones.
 */
export function pencePriced(calls: readonly ModelCallRecord[]): number | null {
  const priced = calls.filter((c) => c.costPence != null);
  return priced.length ? Math.round(priced.reduce((sum, c) => sum + (c.costPence ?? 0), 0)) : null;
}

/** A conversation's cost so far, and what it is made of. */
export interface ConversationCost {
  /** Whole pence over every run, held turns included; null while no priced call has been made. */
  costPence: number | null;
  /** Every model call counted. */
  calls: number;
  /** Calls that carry no price, so the figure is a floor while this is above zero. */
  unpricedCalls: number;
  /** How many runs were counted, and how many of them sent nothing. */
  runs: number;
  heldOrSilent: number;
}

/**
 * Cost per conversation including held turns (answer 30, "Cost per thread measured from day one"):
 * every run's calls, and, for a file whose sends predate runs, the calls on those sends too, each
 * run id counted once.
 */
export function conversationCost(file: CaseFile): ConversationCost {
  const runs = runsOf(file);
  const seen = new Set(runs.map((r) => r.runId));
  const counted: ModelCallRecord[][] = runs.map((r) => r.calls);
  for (const s of file.sends)
    if (!seen.has(s.runId)) {
      seen.add(s.runId);
      counted.push(s.calls);
    }
  const calls = counted.flat();
  return {
    costPence: pencePriced(calls),
    calls: calls.length,
    unpricedCalls: calls.filter((c) => c.costPence == null).length,
    runs: seen.size,
    heldOrSilent: runs.filter((r) => r.decision === 'hold' || r.decision === 'none').length,
  };
}

// ---------------------------------------------------------------- readiness

/**
 * Whether a fact stands on the conversation rather than on a call alone (the page's `§nets` R11;
 * answer 186): recorded from a customer turn that is not a call transcript, from a photo they sent
 * on the conversation, or from a seed. The V1 handoff's `callConfirmed` evidence also qualifies;
 * an unconfirmed transcript or a fact carried from an earlier conversation does not.
 */
function factOnConversation(file: CaseFile, fact: Fact): boolean {
  if (fact.source.kind === 'thread') {
    const id = fact.source.turnId;
    const turn = file.turns.find((t) => t.id === id);
    return (
      !!turn &&
      turn.direction === 'inbound' &&
      (turn.kind !== 'call_transcript' || fact.source.callConfirmed === true)
    );
  }
  return fact.source.kind === 'media_description' || fact.source.kind === 'seed';
}

/**
 * The version a conversation is shown. A tenant's repair a landlord pays for keeps the version its
 * party was placed in, so that party's later jobs stay in it, but it is always shown the tailored one.
 */
export function shownVersion(file: CaseFile): TailoringVersion | undefined {
  const placed = file.tailoring;
  return placed ? (placed.excluded ? 'tailored' : placed.version) : undefined;
}

export const inStandardVersion = (file: CaseFile): boolean => shownVersion(file) === 'standard';

/**
 * The conversation has confirmed the job (`§nets` R11; answer 186, "the desk prepares the quote
 * once the conversation has confirmed the job ... never straight from a call alone"): the job type
 * standing on the file was recorded from a customer turn on the conversation. A job type read from a
 * call transcript confirmed for the V1 handoff needs no repeated question. An unconfirmed transcript
 * waits until Scoping records a job_type fact from the customer's own message or a
 * photo on the conversation, or their yes to the one confirmation question the desk asks them
 * (scoping-tools.ts `nextQuestion`; answer 201, "Ask the customer, once").
 */
export function jobConfirmedOnConversation(file: CaseFile): boolean {
  let job: Fact | null = null;
  for (let i = file.facts.length - 1; i >= 0; i--)
    if (file.facts[i]!.key === 'job_type') {
      job = file.facts[i]!;
      break;
    }
  return !!job && factOnConversation(file, job);
}

/**
 * Basic intake eligibility means the job type and a full postcode both on the file, and the job confirmed by the
 * conversation (`§nets` R11; X18; answers 3, 167, 175, 186). Photos are optional, per the captain.
 * "OFFICE", "UNKNOWN" or half a postcode is not a location here, so none of them starts a draft
 * (the page's `§case study` J); unconfirmed call facts never make a file ready (answer 186).
 * `scopedReady` adds the current task/category/time assessment required before any automatic draft.
 */
export function isReady(file: CaseFile): boolean {
  return !!file.job.type && !!fullPostcodeIn(file.job.location) && jobConfirmedOnConversation(file);
}

// ---------------------------------------------------------------- invariants a test can check

/** Every invariant the contract names, as one check. Empty means the file holds. */
export function invariantViolations(file: CaseFile): string[] {
  const out: string[] = [];
  const factIds = new Set(file.facts.map((f) => f.id));
  for (const s of file.sends)
    for (const id of s.factIds)
      if (!factIds.has(id)) out.push(`send ${s.runId} cites fact ${id} which is not on the file`);
  for (const f of file.facts) if (!f.source || !f.source.kind) out.push(`fact ${f.id} has no source`);
  for (const l of file.ledger) {
    const asks = file.ledger.filter((x) => x.subject === l.subject);
    if (asks.length > 1) out.push(`subject ${l.subject} has ${asks.length} ledger rows`);
  }
  let prev: Stage | null = null;
  let before: StageChange | null = null;
  for (const c of file.stageHistory) {
    if (c.from !== prev) out.push(`stage history breaks at ${c.to}: from ${c.from}, expected ${prev}`);
    if (prev !== null && !stageMoveAllowed(prev, c.to) && !isStaleQuoteReopen(before, c))
      out.push(`stage move ${prev} -> ${c.to} is not allowed`);
    prev = c.to;
    before = c;
  }
  for (const i of file.held) {
    if (!i.approver?.id) out.push(`held item ${i.id} has no named approver`);
    if (!i.asked?.trim()) out.push(`held item ${i.id} does not record what was asked`);
    if (!i.missing?.name) out.push(`held item ${i.id} names no tool, row or lane`);
    if (!file.flags.some((f) => f.itemId === i.id)) out.push(`held item ${i.id} is not in the flag record`);
  }
  const itemIds = file.held.map((i) => i.id);
  if (new Set(itemIds).size !== itemIds.length) out.push('a held item is open twice');
  const turnIds = new Set(file.turns.map((t) => t.id));
  for (const a of file.amendments ?? [])
    if (!turnIds.has(a.turnId))
      out.push(`amendment ${a.id} is linked to turn ${a.turnId}, which is not on the file`);
  for (const c of file.intentHistory ?? [])
    if (!turnIds.has(c.turnId))
      out.push(`intent change to ${c.to} names turn ${c.turnId}, which is not on the file`);
  const addresses = new Map<string, string>();
  for (const p of file.parties)
    for (const c of p.channels) {
      const k = `${c.kind}:${c.address}`;
      const owner = addresses.get(k);
      if (owner && owner !== p.personId) out.push(`two parties share ${k}`);
      addresses.set(k, p.personId);
    }
  for (const s of file.sends) if (!s.approver) out.push(`send ${s.runId} has no approver`);
  const runs = file.sends.map((s) => s.runId);
  if (new Set(runs).size !== runs.length) out.push('a run id sent twice');
  for (const r of runsOf(file)) {
    if (r.turnId !== null && !turnIds.has(r.turnId))
      out.push(`run ${r.runId} names turn ${r.turnId}, which is not on the file`);
    for (const c of r.calls)
      if (c.caseId !== file.id || c.runId !== r.runId)
        out.push(`a ${c.role} call on run ${r.runId} does not carry this conversation and run`);
  }
  const runIds = runsOf(file).map((r) => r.runId);
  if (new Set(runIds).size !== runIds.length) out.push('a run is kept twice');
  return out;
}

/** A file stored before held items: the one field it carried then. */
interface LegacyHold {
  approver: ApproverSlot;
  reason: string;
  exception?: HoldException | null;
  since: string;
  draft?: string | null;
  failures?: string[];
}

/**
 * A stored file as this contract reads it. A file written before held items carries a single
 * `hold`, which becomes one held item with the same approver, reason, exception and time, flagged
 * like any other; the fields added since (the flag record, intent, routes, amendments) start empty.
 * Stored rows are read, never rewritten: the next put writes the new shape. Changes the file in
 * place and returns it.
 */
export function upgradeCaseFile(file: CaseFile): CaseFile {
  const raw = file as CaseFile & { hold?: LegacyHold | null };
  if (!Array.isArray(raw.held)) raw.held = [];
  if (!Array.isArray(raw.flags)) raw.flags = [];
  if (!Array.isArray(raw.releases)) raw.releases = [];
  if (!Array.isArray(raw.intentHistory)) raw.intentHistory = [];
  if (!Array.isArray(raw.routes)) raw.routes = [];
  if (!Array.isArray(raw.amendments)) raw.amendments = [];
  if (!Array.isArray(raw.runs)) raw.runs = [];
  if (raw.intent === undefined) raw.intent = null;
  // A party stored under `homeowner`, the role before the page's names, is read into them (firstmate ruling f2-scope Q2).
  for (const party of raw.parties ?? [])
    party.role = upgradeRole(
      party.role,
      raw.turns?.find((t) => t.partyId === party.personId && t.customerId)?.customerId ?? null,
    );
  const legacy = raw.hold;
  if (legacy && legacy.reason) {
    const id = `held_${raw.id}_legacy`;
    if (!raw.held.some((i) => i.id === id)) {
      const exception = legacy.exception ?? null;
      const missing: Missing = {
        kind: 'rule',
        name: exception ? `held before held items: ${exception}` : 'held before held items',
      };
      raw.held.push({
        id,
        asked: legacy.reason,
        reason: legacy.reason,
        approver: legacy.approver,
        since: legacy.since,
        missing,
        exception,
        turnId: null,
        notes: [],
        failures: legacy.failures ?? [],
      });
      raw.flags.push({
        id: `flag_${raw.id}_legacy`,
        at: legacy.since,
        kind: 'held',
        itemId: id,
        asked: legacy.reason,
        reason: legacy.reason,
        missing,
        turnId: null,
      });
    }
  }
  delete raw.hold;
  return raw;
}

/** A deep copy for a report or a door response. */
export function snapshot(file: CaseFile): CaseFile {
  return JSON.parse(JSON.stringify(file)) as CaseFile;
}

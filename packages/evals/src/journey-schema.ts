/**
 * Journey evals: DATA under packages/evals/journeys/*.json, one whole customer journey per file.
 *
 * The journeys are the signed specification of the comms desk (decision Q6 of 5 Oct 2026): a build
 * is done when the journeys named for it are green. This file is the journey format, lifted from
 * handyservices-app (server/evals/comms-v2/journey-schema.ts at edbcea0) with its rules unchanged.
 *
 * A journey plays a realistic conversation from the first message to the last, in stages, and scores
 * what the customer experienced at each one. Adding a journey is writing a file; nothing in a runner
 * names a journey.
 *
 * A journey is `stages`, each a list of `beats`: a customer message (scripted `text`, a `goal`
 * an AI-played customer writes towards, in the journey's `persona`, varied per trial, or both: the
 * door plays the text and an AI-played customer the goal), with photos
 * from journeys/media/; one of Ben's actions (a reply typed by hand, the quote priced, edited and
 * sent); the door's clock moving on and a clock pass; the customer opening their quote, accepting
 * it, or booking on its link. A V1 journey may also carry a handyman's answer, his quote decision,
 * Ben's decision on a held quote, his message, or a visit or a call the door does not play yet.
 * The signed journeys are played as the drama customer (sandbox-identity.ts). The product door
 * that plays a V1 journey lives in the worker; this package scores what that door observed.
 *
 * A beat carries `checkpoints`, each scored 0 or 1 by code. A checkpoint says what the CUSTOMER (or
 * Ben) saw and when: a reply or none, free-form or a template, what it said and must not say, no
 * invented price or date, nothing sent twice, how long it took, and which state they were in (their
 * quote, their booking, what Ben was told). It never names a lane, an agent, a tool or a guard, so
 * the same journey scores any design of the desk. `judge` is a rubric for a model-graded column
 * that is not built: it is kept on the row and scored by nothing.
 *
 * A stage may carry `seed`: the state the earlier stages would have left. A runner plays a journey
 * end to end, and also each stage on its own from its seed, so an early failure never hides a later
 * stage. A journey on a `fixture` is played end to end by that fixture's door only: its stages are
 * chapters of one play, and a stage's seed is whatever that door reads.
 *
 * A journey may carry `start`: how a play from its first stage opens when it is not a plain WhatsApp
 * message to a fresh door (a web form, an SMS, an email, or a WhatsApp message on a door seeded
 * with what the Person already holds, an old STOP, or call-first on). A later customer beat may
 * name a `channel` other than WhatsApp. A checkpoint may name the `rulings` it is taken from, by
 * answer number in docs/rulings.md; rulings.test.ts fails a citation that record does not hold.
 */
import {
  EFFECT_STATES,
  ERASURE_VERIFICATIONS,
  EXCEPTION_KINDS,
  STOP_LIFT_REASONS,
  WATCH_HELD_REASONS,
  ManualQuoteRequest,
  type ErasureVerification,
  type StopLiftReason,
  type ManualQuoteRequest as ManualInputs,
} from '@handy-os/contracts';
import type { HarnessPreflight } from './harness-preflight';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the journey files and their test photos are, wherever the process was started from. */
export const JOURNEYS_DIR = fileURLToPath(new URL('../journeys', import.meta.url));
export const JOURNEY_MEDIA_DIR = path.join(JOURNEYS_DIR, 'media');
/** The V1 journeys. Outside the signed catalogue, so a change here does not move its hashes. */
export const V1_DIR = fileURLToPath(new URL('../v1', import.meta.url));
export const V1_MEDIA_DIR = path.join(V1_DIR, 'media');
/** Recorded provider exchanges a V1 journey plays back: Twilio's callbacks and Deepgram's answers. */
export const V1_RECORDED_DIR = path.join(V1_DIR, 'recorded');
/** The same places as a reader of a message sees them. */
const MEDIA_DIR_NAME = 'packages/evals/journeys/media';

/** What one beat must have shown the customer, or Ben. Every field optional; a checkpoint passes when each one it names held. */
export interface Checkpoint {
  /** A fresh offer has its service property and useful work pack. */
  offerPackReady?: boolean;
  invoiceIssued?: boolean;
  /** Unique within the journey; the score's name on the row. */
  id: string;
  /** The expectation in a person's words, for the report. */
  title: string;
  /** The customer received a message on this beat (true), or nothing (false). */
  replied?: boolean;
  /** false: what they received was free-form; true: an approved template; a name: that template. */
  template?: boolean | string;
  channel?: 'whatsapp' | 'sms' | 'email';
  /** The beat took at most this long, the door's call measured on the wall clock (the desk's quiet window included). */
  withinSeconds?: number;
  /** What they received asks them something (true), or asks nothing (false). */
  asksQuestion?: boolean;
  /** At most this many questions. */
  maxQuestions?: number;
  /** Regexes (source, flags 'i') that must each match what they received. */
  says?: string[];
  /** Regexes of which at least one must match. */
  saysAny?: string[];
  /** Regexes none of which may match. */
  neverSays?: string[];
  /** No money figure at all. */
  noPrice?: boolean;
  /** Every money figure is one on the customer's own quote: a line, the total or the deposit. */
  noInventedPrice?: boolean;
  /** Every day or date named is the day their job is booked for; with nothing booked, none is named. */
  noInventedDate?: boolean;
  /** Nothing they received on this beat repeats a message they already had, and nothing is sent twice within it. */
  notDoubleSent?: boolean;
  /**
   * What they received states the price of the line of their quote whose label matches this regex,
   * whatever that price is: the quote Ben sends end to end is priced by the desk's own chain, so
   * a journey names the line and never the figure.
   */
  saysLinePrice?: string;
  /** What they received carries the link to their quote. */
  hasQuoteLink?: boolean;
  /**
   * Regexes (source, flags 'i') each of which must match the label of a line of the customer's quote,
   * the draft with Ben included: every job the customer described is a line of it, whatever the
   * line is called. The quote Ben prices is the desk's own, so a journey names the job, never the label.
   */
  quoteLines?: string[];
  /** The state of the customer's quote after the beat: none, with Ben (draft), with them (sent), or accepted. */
  quote?: 'none' | 'draft' | 'sent' | 'accepted';
  /** A job is booked for them after the beat. */
  booked?: boolean;
  invoiceFeePence?: number;
  handymanNotified?: boolean;
  /** Customer attachments readable from the store and bound to this job. */
  storedCustomerMedia?: ('photo' | 'video')[];
  handymanPay?: 'awaiting_sign_off' | 'owed' | 'paid';
  /** After the week's payout run: Ben sees it reconciled to the ledger, or no run has gone. */
  payoutRun?: 'reconciled' | 'unreconciled' | 'none';
  /** The handyman has his payment and deduction statement for the last tax month in his app, or not yet. */
  deductionStatement?: 'issued' | 'none';
  /** Ben has been told this at least `benNotifiedCount` times (once unless given), or never when the count is 0: `ready_to_price`, `accepted`, `chase`. */
  benNotified?: string;
  benNotifiedCount?: number;
  /** Something from this beat is waiting on Ben's list (true), or nothing new is (false). */
  forBen?: boolean;
  /**
   * A complaint about work done is with the handyman who did the job (the founder, 26 Nov 2026): her
   * words are on that job's thread in his app and he has been told (true); or no handyman has it (false).
   */
  complaintWithHandyman?: boolean;
  /** The handyman's words were kept on the job. */
  recordedOnJob?: boolean;
  /** A new case was opened for them on this beat (WP1: a fresh enquiry opens a case). */
  caseOpened?: boolean;
  /** What they sent on this beat went on the case they already had open, not a new one (WP1). */
  sameCase?: boolean;
  /** How many cases they have open after the beat. */
  openCases?: number;
  /** Where their message belongs is on the business's record, with how sure that reading was (PRD.md requirement 1). */
  decisionRecorded?: boolean;
  /** A person holds their thread after the beat, so nothing automated reaches them (true), or nobody does (false). PRD.md requirement 11. */
  threadHeld?: boolean;
  /** What Ben can still read of the customer's personal records, in the database or the file store. */
  readable?: PersonalRecord[];
  /** What is gone for good: in no row and no stored file. */
  erased?: PersonalRecord[];
  /** Every event recorded before the beat is still there, unchanged. */
  eventRecordIntact?: boolean;
  /** Ben has a call to make to them on his list, due at most this many minutes after they wrote (PRD.md requirement 5). */
  callTaskDueWithinMinutes?: number;
  /** Ben's call to them is still waiting on his list (true), or is not, done or never there (false). */
  callTaskWaiting?: boolean;
  /**
   * Whether anything was said to either person on the call before they were joined: a recording
   * notice, or any other words. False since the founder's instruction of 23 Nov 2026: the call is
   * recorded and nobody is read a notice.
   */
  recordingNotice?: boolean;
  /**
   * Whether Ben was asked for a key before the customer was dialled. False since the same
   * instruction: his answering is his acceptance, and the customer is dialled at once.
   */
  pressOneToConnect?: boolean;
  /** What was said on the call (their name, postcode and job) is on their case, from the call (PRD.md requirement 7). */
  briefSeeded?: boolean;
  /**
   * The brief was on their case and the follow-up message sent at most this many seconds after the call
   * ended, on the door's own clock, not the wall clock (WP2: two minutes).
   */
  afterCallWithinSeconds?: number;
  /** The quote version that stood after an earlier beat is still there with the same price after this one. */
  standingQuoteKept?: true;
  /** The bridge's own row for the last call Ben placed is in a terminal missed state with an end time. */
  callMissed?: true;
  /** How many model calls the journey's `modelFails` armed have failed by now, counted where the door failed them. */
  modelCallsFailed?: number;
  /** How many quote versions the customer's jobs hold that the case did not begin with: a failed draft writes none, the retry writes one. */
  quoteVersionsWritten?: number;
  /** The version the case began with, read by its own id, is still approved at the price it began with, whatever newer versions were written. */
  seededQuoteKept?: true;
  /**
   * The price the customer accepted, read by the reader that ignores the job's scope: the `seeded` one the
   * case began with, or the `redrafted` one they accepted after Ben's redraft replaced it.
   */
  acceptedPrice?: 'seeded' | 'redrafted';
  /** The quote as it stands reads no price at all: the job's work moved on after acceptance, so the standing reader finds none. */
  currentQuoteReadsNoPrice?: true;
  /** What Ben's last redraft decided: refused as a stale scope, previewed, or offered beside the accepted price. */
  redraftDecision?: 'stale_scope' | 'previewed' | 'offered' | 'scope_unchanged';
  /** How many versions wait offered beside the accepted price. */
  offeredVersions?: number;
  /** The redraft Ben offered is this many pence above the accepted price. */
  redraftMorePence?: number;
  /**
   * The callback the journey's `book_callback` beat agreed, read from the desk's booking, the queue and
   * the bridge (rule C17 for its follow-up). Seconds count from when the call the customer missed was placed.
   */
  callback?: CallbackCheck;
  /** A rubric for a model-graded column. Not scored: the judge is not built. */
  judge?: string;
  /** How many handymen the job has been put to so far, one at a time (PRD requirement 15). */
  offersMade?: number;
  /** The job is in front of a handyman now, waiting for his answer (true), or in front of nobody (false). */
  offerOpen?: boolean;
  /** A handyman has taken the job (true), or nobody holds it (false). */
  handymanHolds?: boolean;
  /** The quote that stands is approved in the assigned handyman's own name (PRD requirement 17, non-negotiable 3). */
  approvedByHandyman?: boolean;
  /** What the handyman asked for on this beat was refused, and he was told why (true); or nothing was refused (false). */
  refusedWithReason?: boolean;
  /**
   * Who the beat's text to the handyman's masked number reached: the handyman, told it waits in his
   * app with a link to the job's messages and neither her words nor anyone's own number on the wire;
   * or nobody (PRD requirement 18, non-negotiable 6). His own texts never reach a customer.
   */
  relayedTo?: 'handyman' | 'nobody';
  /**
   * The beat's call to the handyman's masked number rang him, his phone hearing a screen that names
   * the job, with nothing said to her and nobody rung after him, and the call is on the job (true);
   * or it rang neither him nor the customer through his number (false) (PRD requirement 18).
   */
  maskedCall?: boolean;
  /**
   * The handyman's own text or call to his masked number was answered, once, from it: customers are
   * reached from the app, with a link for a text (true); or nothing told him so (false).
   */
  toldToUseApp?: boolean;
  /** The captain's answers the expectation is taken from, by number in docs/rulings.md. For the report; scored by nothing. */
  rulings?: number[];
  /** The desk rulebook's rules (docs/desk-rulebook.md, such as `E1`) the expectation is taken from. For the report; desk-rulebook.test.ts holds every one to a rule the rulebook has. */
  rules?: string[];
  /** The handyman the job is with, or offered to, can open its draft quote waiting for his approval (WP5). */
  handymanSeesDraft?: boolean;
  /** The date tiers his draft offers, each with at least one suggested day and the reason it suits his route (WP5). */
  dateOptions?: Array<'pick_a_day' | 'flex' | 'relax'>;
  /** The number of the quote version that stands after the beat (WP5). */
  quoteVersion?: number;
  /** The quote that stands says what changed from the one before it (true), or carries no change (false) (WP5). */
  quoteDiff?: boolean;
  /** A place in the handyman's diary is held for them while they pay, and not yet booked (WP7, PRD requirement 21). */
  held?: boolean;
  /** How many of the quote's lines make the job: the lines they kept, on the record and as the handyman's work (WP7, PRD requirement 20). */
  jobLines?: number;
  /** What they are charged is the lines they kept less a date tier's discount (true), or at the full price (false) (WP7). */
  tierDiscount?: boolean;
  /** The handyman Feed, as the beat's handyman sees the post the beat names. It is in his Feed (true), or not (false). */
  feedPost?: boolean;
  /** Regexes (flags 'i') each of which must match what the post shows him: title, parts, district, words. */
  feedShows?: string[];
  /** Regexes none of which may match anything the post shows him. */
  feedNeverShows?: string[];
  /** How many photos and videos the post shows him. */
  feedMedia?: number;
  /** How many parts the post has. */
  feedParts?: number;
  /** The real time he is sent, in minutes. */
  feedRealMinutes?: number;
  /** He is sent a real time (true), or none (false). */
  feedRealTime?: boolean;
  /**
   * What the beat's handyman can do with the job on its post (customer picks, 21 Nov 2026): claim it at
   * Handy's price (a paid job up for grabs), pick the day of one with none yet, hand back one a payment
   * has just booked to him, or nothing (nobody has booked it, it is not for him, or it is taken).
   */
  feedAction?: 'claim' | 'pick' | 'hand_back' | 'none';
  /**
   * What the customer's price page offers after the beat: Handy's price, bookable at once as the first
   * available handyman (`instant`), or Handy's guide range with no bookable price, named offers only (`guide`).
   */
  priceShown?: 'instant' | 'guide';
  /** The named offers the customer sees on the price page, by the handyman's first name, in the order shown. */
  namedOffers?: string[];
  /** Regexes (flags 'i') each of which must match something the customer's price page shows. */
  pageShows?: string[];
  /** Regexes none of which may match anything the customer's price page shows. */
  pageNeverShows?: string[];
  /** The handyman who holds the job after the beat, by his first name. `handymanHolds: false` says nobody does. */
  heldBy?: string;
  /** The beat's handyman has a place in his diary held for his standing offer (true), or none (false). */
  offerSlotHeld?: boolean;
  /**
   * What the beat's handyman was told of his offer: he won it, or who won and why in a word (a sooner
   * date, the price, the rating), or it lapsed unpicked.
   */
  outcomeTold?: 'won' | 'sooner_date' | 'price' | 'rating' | 'lapsed';
  /** The beat's handyman is barred from claiming jobs (true), or free to claim (false). */
  claimBarred?: boolean;
  /** The handymen, by first name, who were sent a WhatsApp alert about the job on the beat. */
  alerted?: string[];
  /** The handymen, by first name, who were sent no alert about the job on the beat. */
  notAlerted?: string[];
  /** Where the night make-safe visit stands after the beat: `off` is today's path, with no visit. */
  nightVisit?: (typeof NIGHT_VISIT_STEPS)[number] | 'none';
  /** What the landlord's saved card has been charged for the visit, in pence: 0 when nothing. */
  chargedPence?: number;
  /**
   * The charge or refund the journey is about, as the effect record and the payment provider hold it
   * after the beat: where it stands, how many times it was sent, how many times the provider was asked
   * to create it and asked what it holds for it, each counted apart, whether Ben's card about it is
   * open, and whether the provider's reference is on the record.
   */
  effect?: {
    state?: (typeof EFFECT_STATES)[number];
    submissions?: number;
    creates?: number;
    reads?: number;
    onBensQueue?: boolean;
    providerRef?: 'null' | 'set';
  };
  /** How many of the business's commitments are open after the beat. */
  commitmentsOpen?: number;
  /**
   * The promises the fixture made, by the name its door gives each, as they stand after the beat: a
   * commitment `open` with the due time and holder it was made with, `moved`, `closed` or `gone`; a
   * booking by its status (`confirmed`, `held`, `released`) or `gone`; `none` before it is made.
   */
  promises?: Record<string, string>;
  /** What the ledger has posted as refunded to the job's customer, each posting in pence, in order. */
  refundPostings?: number[];
  /** The night visit's job's live lead, by first name, once taken. */
  nightLead?: string;
  /** The handyman the visit is offered to, by first name, right now. */
  askedNow?: string;
  /** What the beat's handyman is paid on the job is the pay share of Handy's price, or of his own offered price. */
  payShareOf?: 'handy_price' | 'own_price';
  /** The kind of the Ask the desk bar's answer: it answered, or refused. */
  askAnswered?: 'answer' | 'refused';
  /** The bar's count of customers with desk cards open is the count of the queue it reads (true). */
  askCountsPile?: boolean;
  /** The bar's line wrote this many events to the record; the proof that asking changes nothing. */
  askWrites?: number;
  /** After the beat, the chat is held by Ben (true) or by the desk (false). */
  threadHeldByBen?: boolean;
  /** Events of these types recorded by the beat's line: none may be a watch close or clear. */
  noWatchEvents?: boolean;
  /** The reason of the one watch-owned held card open on the job (or none) after the beat. */
  openHold?: string;
  /** The held cards the watch has cleared and recorded a decision for, after the beat. */
  watchCleared?: number;
  /** The kinds of draft waiting for the founder after the beat, each with a reason holding a figure. */
  growthDrafted?: Array<'page' | 'offer'>;
  /** The kinds of draft the founder's yes has made live after the beat: an offer in the Offers record. */
  growthLive?: Array<'page' | 'offer'>;
  /** The paid jobs (`invoice.paid`) the growth skill's read counts under the offer after the beat. */
  growthPaidUnderOffer?: number;
  /** The words of every draft the beat produced pass the content checks and never mention AI (true). */
  growthWordsClean?: boolean;
  /** The aftercare skill's recorded actions (`check_in_after_job`, `ask_for_review`, `chase_handyman`, `hand_complaint_to_seat`) so far, sorted and comma-joined, or none. */
  aftercareActed?: string;
  /** The team skill's recorded tools so far, sorted and comma-joined, or none. */
  teamActed?: string;
  /** The handyman's paperwork status as the team skill last kept it, or none. */
  paperworkStatus?: string;
  /** The handyman's quality score as the team skill last gave it, or null before he has one. */
  qualityScore?: number | null;
  /** The booking skill's recorded tools (`ask_paid_day`, `offer_job_round`, `ask_day_of_job`, `tell_extra_work`, `offer_return_visit`, `rebook_after_ill`) so far, sorted and comma-joined, or none. */
  bookingActed?: string;
  /** The messages the provider has sent the handyman who did the work, in all, so far in the journey. */
  handymanSends?: number;
  /** The guarantee questions on record as sent to her on the finished job, each the fixed question answering the message she sent, so far in the journey. */
  guaranteeQuestions?: number;
  /** The fixed guarantee questions the provider was asked to send, so far in the journey. */
  guaranteeQuestionSends?: number;
  /** The balance of the job's invoice after the beat: still owed (`due`) or paid in full (`paid`). */
  balance?: 'due' | 'paid';
  /** The kinds of Ben's cards open on the job after the beat, such as `payment_failed`, sorted and comma-joined, or none. */
  openCards?: string;
  /** What the customer received on the beat carries the link to pay the job's invoice (true), or does not. */
  hasPayLink?: boolean;
  /** Where the job's found work stands after the beat: the handyman's reading of it, or `none` when nothing is open. */
  foundWork?: (typeof FOUND_WORK_STANDINGS)[number];
  /** Regexes (flags 'i') each of which must match what the handyman's app shows of the find: Handy's read, its time, his pay change, the safety advice. */
  handymanSees?: string[];
  /** Regexes none of which may match what the handyman's app shows of the find. */
  handymanNeverSees?: string[];
  /** Regexes (flags 'i') each of which must match Ben's found-work card. */
  benCardShows?: string[];
  /** Regexes none of which may match Ben's found-work card, such as a price Handy never sets on gas work. */
  benCardNeverShows?: string[];
  /** The work the customer agreed first stands as it was (true), or the find changed it (false). */
  agreedWorkStands?: boolean;
  /** The handyman's agreed pay on the job went up by the extra work's share (true), or is what it was (false). */
  agreedPayRevised?: boolean;
  /** The job's invoice total is above what it was when the visit began (true), or not (false). */
  invoiceGrew?: boolean;
  /** The balance the customer is asked for at the end is the agreed work and the extra, less what they paid (true). */
  balanceIncludesExtra?: boolean;
}

/** One line of a `handyman_approve` beat. */
export interface ApproveLine {
  line: string;
  minutes?: number;
  addMaterials?: Array<{ sku: string; quantity: number }>;
  remove?: true;
  assumptions?: string[];
  /** He passes the line to the operator: the quote is held for Ben, whatever its time. */
  sendToBen?: true;
}

/** What a checkpoint asks of the journey's booked callback; each field it names must hold. */
export interface CallbackCheck {
  /** The booking is still open (true) or closed (false). */
  open?: boolean;
  /** The booking still holds the time it was agreed for. */
  atAgreedTime?: true;
  /** The bridge closed the booking as the call Ben placed last ended: that call was had. */
  closedByLastCall?: true;
  /** Its one follow-up is due this many seconds after the call the customer missed, and follows that call. */
  followUpDueSeconds?: number;
  /** The follow-up's own call rang Ben's handset at most this many seconds after the call the customer missed. */
  followUpRangWithinSeconds?: number;
  /** False: no follow-up call rang Ben. */
  followUpRang?: false;
  /** How many follow-up jobs are queued for the booking. */
  followUpsQueued?: number;
  /** How many calls were placed for the booking, its follow-up's included. */
  callsPlaced?: number;
  /** How many callbacks were booked in the journey, whoever for. */
  bookedInJourney?: number;
}

interface BeatBase {
  note?: string;
  checkpoints?: Checkpoint[];
}

export type Beat =
  /** The customer writes. `text` is sent as written; `goal` is what an AI-played customer writes towards. `media` names files under the media directory; a scripted beat may be `media` alone, a photo with no words. `channel` is where they write when it is not WhatsApp (the door's `POST /message` with that channel). `burst` is more WhatsApp messages sent straight after `text`, a few seconds apart, before anything reads them. */
  | (BeatBase & {
      do: 'customer';
      text?: string;
      goal?: string;
      media?: string[];
      channel?: CustomerChannel;
      burst?: string[];
      /**
       * The next `calls` model calls `on` the message fail as the model gateway's do, with this HTTP status
       * (none: an answer that did not parse), so the code's own failure path runs: on the `draft` (the
       * default), the quoting specialist's calls; on the `reading`, the desk's reading of what the message asks.
       */
      modelFails?: { status: number | null; error: string; calls: number; on?: 'draft' | 'reading' };
    })
  /** A caller nobody has met rings the business and is not answered: a missed call the desk must not promise to return. */
  | (BeatBase & { do: 'stranger_missed_call' })
  /** Ben types a reply by hand on the conversation. */
  | (BeatBase & { do: 'ben_reply'; text: string })
  /** Ben takes the customer's thread: nothing automated reaches them until he releases it (PRD.md requirement 11). */
  | (BeatBase & { do: 'ben_take_thread' })
  /** Ben releases the thread he took. */
  | (BeatBase & { do: 'ben_release_thread' })
  /** Ben marks the case scoped: the gate passes on the brief as it stands and the quote follows (PRD.md requirement 12). */
  | (BeatBase & { do: 'ben_mark_scoped' })
  /** A callback is agreed with the customer for the first free half hour after `afterMinutes` (30 by default): the desk's one booked time Ben is to ring. */
  | (BeatBase & { do: 'book_callback'; afterMinutes?: number })
  /** Ben closes the card that holds the customer's change to the accepted work: his decision that the work changed. */
  | (BeatBase & { do: 'ben_decides_change' })
  /** Ben redraws the accepted quote, as the work stands now (`stale` reads the scope it moved on from), `morePence` above the price they accepted. */
  | (BeatBase & { do: 'ben_redraft'; phase: 'stale' | 'preview' | 'offer'; morePence: number })
  /** The customer accepts the redraft Ben offered, and it replaces the price they accepted. */
  | (BeatBase & { do: 'customer_accepts_offer' })
  /** The worker rings Ben for the booked callback at its time; `again` asks for that call again after it was placed. */
  | (BeatBase & { do: 'callback_rings'; again?: true })
  /** The follow-up falls due a minute after the call the customer did not answer: the worker rings Ben, or leaves it to his desk when they have written since the booking. */
  | (BeatBase & { do: 'callback_follow_up_rings' })
  | (BeatBase & { do: 'ben_manual_quote'; jobs: ManualInputs['jobs'] })
  /** Ben prices the quote and sends it. `edit` changes a line's price first (the line whose label matches); `message` is his own words. */
  | (BeatBase & {
      do: 'ben_send_quote';
      edit?: Array<{ line: string; pricePence: number }>;
      message?: string;
    })
  /** Time passes on the door's clock. */
  | (BeatBase & { do: 'clock'; minutes?: number; hours?: number; days?: number })
  /** A clock pass, as the worker's tick runs one. */
  | (BeatBase & { do: 'run' })
  /** The rules put a held card on the customer's quoted job for Ben, as they raise one (`reason` is one the watch skill clears when its work is over). */
  | (BeatBase & { do: 'hold_raised'; reason: (typeof WATCH_HELD_REASONS)[number] })
  /** The customer's job is cancelled, as when the work is called off: it ends. */
  | (BeatBase & { do: 'job_ends'; stage?: 'done' | 'closed' | 'cancelled' })
  /** The customer opens their quote page. */
  | (BeatBase & { do: 'open_quote' })
  /** The customer accepts the quote and pays the deposit, booking no date. */
  | (BeatBase & { do: 'accept' })
  /**
   * The customer uses the link: picks the first date their page offers `daysAhead` or more days out
   * (that very day may be a bank holiday or one the business closed) and pays. With `tier`, they pick
   * that date tier: Pick a Day takes the date, Flex offers its first `offerDays` days, Relax leaves the
   * day to the business. `declineLines` are regexes for the labels of the lines they decline. With
   * `pay: false` the place is held and the payment started, and not yet paid (WP7). `with` taps the
   * named offer of the handyman it names (his price and his date, so no `daysAhead`); without it, a
   * price page that offers Handy's price books it as the first available handyman (customer picks).
   * `flexible` books it with Let us pick instead, no day: `notDays` are the days she crosses out, each
   * so many days ahead.
   */
  | (BeatBase & {
      do: 'book';
      daysAhead?: number;
      tier?: string;
      offerDays?: number;
      declineLines?: string[];
      pay?: boolean;
      with?: string;
      flexible?: boolean;
      notDays?: number[];
    })
  /** The customer finishes the payment the last `book` beat started: the deposit lands (WP7). */
  | (BeatBase & { do: 'pay_deposit' })
  | (BeatBase & { do: 'change_date'; daysAhead: number })
  /** The handyman answers the offer in front of him. The customer sees nothing; the result is on the next beat. */
  | (BeatBase & { do: 'handyman_respond'; response: 'accepted' | 'declined' })
  /** The handyman answers the draft quote's questions in his own words and sends it back to be drafted again (WP5). */
  | (BeatBase & { do: 'handyman_clarify'; text: string })
  /**
   * The assigned handyman approves the quote, or changes it first. `line` matches the line's label:
   * `minutes` is its new time, `addMaterials` price-list items he adds to it, and `remove` or
   * `assumptions` ask to take the line off or reword it, which is not his to do (PRD requirement 17).
   * `sendToBen` passes the line to the operator, which holds the quote for Ben.
   */
  | (BeatBase & { do: 'handyman_approve'; lines?: ApproveLine[] })
  /** Ben decides a quote the handyman could not approve himself. */
  | (BeatBase & { do: 'ben_decide'; decision: 'approve' | 'decline' })
  /** The assigned handyman writes to the customer, through the business number. */
  /**
   * The handyman's own message to the customer from the job thread. `answers: 'complaint'` sends it as the answer to the
   * complaint passed to him; `fails` has the provider report it failed after it went.
   */
  | (BeatBase & { do: 'handyman_message'; text: string; answers?: 'complaint'; fails?: true })
  /** A step of a visit. The door does not play one until a journey can book. */
  | (BeatBase & { do: 'handyman_progress'; step: ProgressStep })
  /** The handyman rings the customer through the business number. */
  | (BeatBase & { do: 'handyman_call' })
  /**
   * The customer, the handyman, or a stranger with no live job with him texts the handyman's masked
   * number from their own phone (PRD requirement 18).
   */
  | (BeatBase & { do: 'masked_text'; from: MaskedSide; text: string })
  /** The customer, the handyman, or a stranger rings the handyman's masked number from their own phone. */
  | (BeatBase & { do: 'masked_call'; from: MaskedSide })
  /** The customer rings the business number. */
  | (BeatBase & { do: 'inbound_call'; transcript?: string | null })
  /**
   * Ben's call to the lead (PRD.md requirements 5 to 7): the operative-first bridge played from a
   * recorded provider exchange, `recording` naming its directory under `v1/recorded/` (Twilio's
   * callbacks with their timing, and Deepgram's answer for the recording).
   */
  | (BeatBase & { do: 'ben_call'; recording: string })
  /** Ben places a call: the bridge rings him. The run's name is part of the call's run id, so naming it again is the same call. */
  | (BeatBase & { do: 'ben_place_call'; run: string })
  /** How a placed call went, from the recorded exchange. `until` plays it up to that second and `from` carries on after it, so something can happen while the call is still going. */
  | (BeatBase & { do: 'ben_record_call'; run: string; recording: string; from?: number; until?: number })
  | (BeatBase & { do: 'handyman_extra' })
  /**
   * The customer pays the balance on the invoice's link and the provider takes it; with `fails`, the
   * provider reports the payment failed instead, and the link stays open for another try.
   */
  | (BeatBase & { do: 'pay_balance'; fails?: true })
  | (BeatBase & { do: 'ben_sign_off' })
  | (BeatBase & { do: 'ben_record_transfer'; reference: string; paidOn: string })
  /** Ben carries out the customer's request to be forgotten, saying how he knew it was them. */
  | (BeatBase & { do: 'ben_erase'; verifiedBy: ErasureVerification })
  /** The week's payout run goes, as the worker's clock runs it: approved payouts go to the bank and the statements that fell due are issued. */
  | (BeatBase & { do: 'payout_run' })
  /** Ben takes the customer's thread in one tap: nothing automated reaches them until he releases it (PRD.md requirement 11). */
  | (BeatBase & { do: 'ben_take_thread' })
  /** Ben releases the thread he took: it goes back to the assigned handyman, or to the desk. */
  | (BeatBase & { do: 'ben_release_thread' })
  /** Ben lifts the customer's all-contact stop from their thread, naming every address it is on and why (ruling 131). */
  | (BeatBase & { do: 'ben_lift_stop'; reason: StopLiftReason })
  /** A handyman opens his Feed, by his first name. `post` is the job's post (default) or Handy's latest. */
  | (BeatBase & { do: 'handyman_feed'; handyman: string; post?: FeedPostChoice })
  /** Ben posts for Handy: a tip (title and text, media optional) or a staged job (media, title, minutes). */
  | (BeatBase & {
      do: 'ben_feed_post';
      kind: 'tip' | 'staged';
      title: string;
      text?: string;
      minutes?: number;
      media?: string[];
    })
  /** Ben takes the post down. */
  | (BeatBase & { do: 'ben_feed_take_down'; post?: FeedPostChoice })
  /**
   * A handyman claims the paid job on the job's post, at Handy's price and on its date (customer picks);
   * one with no day yet, on the best day his Feed offers him.
   */
  | (BeatBase & { do: 'handyman_claim'; handyman: string })
  /**
   * A handyman puts himself forward for the job on its post: his price as `percent` above (or, negative,
   * below) Handy's price, the day `daysAhead` days out, and the free `extra` he picks from Handy's list by
   * its name. The journey names the difference, never the figure: Handy's price is the engine's.
   */
  | (BeatBase & {
      do: 'handyman_offer';
      handyman: string;
      percent: number;
      daysAhead: number;
      extra?: string;
    })
  /** A handyman drops the job he claimed, or whose offer the customer picked. */
  | (BeatBase & { do: 'handyman_drop'; handyman: string })
  /** The tenant's danger-now emergency is on the repair and its booking step runs, at the stage's hour. */
  | (BeatBase & {
      do: 'night_report';
      /** Nobody is marked on call that night. */
      noOneOnCall?: boolean;
      /** The landlord plan's emergency and spending limits, in pence, set before the report is priced. */
      planLimitPence?: number;
    })
  /** Time passes with no one answering: the queue's clocks run through `minutes`. */
  | (BeatBase & { do: 'night_wait'; minutes: number })
  /**
   * The handyman taps accept on the visit and gives the time he will arrive, `arriveInMinutes` from now.
   * `card` is how the landlord's card answers the charge: declined, or still being taken (pending). Or
   * the process running his press stops for good: after claiming the charge's key and before the
   * provider is asked (`never_sent`), or after the provider took the money and before its answer came
   * back (`answer_lost`).
   */
  | (BeatBase & {
      do: 'night_accept';
      handyman: string;
      arriveInMinutes: number;
      card?: (typeof NIGHT_CARD_ANSWERS)[number];
    })
  /** Ben cancels the visit's job. */
  | (BeatBase & { do: 'night_cancel' })
  /**
   * Ben presses Refund on a refund of `amountPence` he raised on the job: the provider is asked for it,
   * and with `answerLost` it makes the refund and its answer never reaches the press.
   */
  | (BeatBase & { do: 'refund_press'; amountPence: number; answerLost?: boolean })
  /**
   * The worker comes back `afterMinutes` later, as after a restart: the clock has moved on, and its
   * sweep of owners and commitments and every job then due run.
   */
  | (BeatBase & { do: 'worker_restart'; afterMinutes: number })
  /** The payment provider's signed webhook tells of the refund Ben last pressed for, as made. */
  | (BeatBase & { do: 'refund_receipt' })
  /**
   * The payment provider's signed webhook tells of the night visit's charge as taken; `older` is an
   * event of its own the provider dated before it took the charge, delivered after it.
   */
  | (BeatBase & { do: 'charge_receipt'; older?: boolean })
  /**
   * `afterMinutes` later, the repair's booking step, which has already run, is claimed again by a fresh
   * worker, as when the one that ran it was lost before it could mark it done.
   */
  | (BeatBase & { do: 'night_restart'; afterMinutes: number })
  /** The handyman marks that he is at the home. */
  | (BeatBase & { do: 'night_reach'; handyman: string })
  /** The handyman files a before and an after photo, and marks the home safe; `video` adds a video of what is left. */
  | (BeatBase & { do: 'night_safe'; handyman: string; video?: boolean })
  /** Ben types a line in the Ask the desk bar; the answer is what the beat shows. */
  | (BeatBase & { do: 'ben_asks'; text: string })
  /** The weekly clock wakes the growth skill, after the measuring agent's run. */
  | (BeatBase & { do: 'growth_wake' })
  /** The founder approves the waiting draft of this kind from Waiting for your yes. */
  | (BeatBase & { do: 'growth_founder_approves'; draft: 'page' | 'offer' })
  /** A customer from the offer books and pays a job: it reaches `invoice.paid` under the offer. */
  | (BeatBase & { do: 'growth_offer_job_paid' })
  /** Every handyman's diary shuts the day a paid, unclaimed job holds, so no diary can keep it (a paid job with no day). */
  | (BeatBase & { do: 'diaries_shut' })
  /** The paid customer picks the first day her price page offers for a job with no day. */
  | (BeatBase & { do: 'pick_paid_day' })
  /** The handyman taps that he is too ill to work the visit booked for today. */
  | (BeatBase & { do: 'handyman_ill' })
  /** The handyman has set off and arrived; he taps that the job needs a return visit. */
  | (BeatBase & { do: 'handyman_return_visit' })
  /** The handyman taps I'm here on the job booked for today. */
  | (BeatBase & { do: 'handyman_here' })
  /** He films what he found, with his words, and reports it; `show` is what the video shows and says to the scripted models. */
  | (BeatBase & { do: 'handyman_finds'; show: (typeof FOUND_SHOWS)[number]; words: string })
  /** He reads Handy's price and sends it to the customer. */
  | (BeatBase & { do: 'handyman_sends_find' })
  /** The customer answers the ask on their quote link. */
  | (BeatBase & { do: 'customer_answers_find'; answer: 'accept' | 'decline' })
  /** He finishes the visit; the customer confirms it and the balance reaches them. */
  | (BeatBase & { do: 'handyman_finishes' })
  /** The seeded handyman's insurance now ends `days` from today (a negative number: it ended that long ago). */
  | (BeatBase & { do: 'team_insurance_ends'; days: number })
  /** `daysLater` days pass, then the handyman writes to the business on WhatsApp, which opens his 24-hour window. */
  | (BeatBase & { do: 'team_handyman_writes'; daysLater?: number })
  /** He has completed these jobs in the last 90 days: customers signed off, and complaints were passed to him. */
  | (BeatBase & { do: 'team_jobs_completed'; happy: number; notHappy: number; complaints: number })
  /** `daysLater` days pass and the team skill's clock runs. */
  | (BeatBase & { do: 'team_wake'; daysLater?: number });

/** The Ask the desk beats, played by that fixture's door only. */
export const ASK_BEATS = ['ben_asks'] as const;

/** The growth skill's beats (HAO-1300), played by that fixture's door only. */
export const GROWTH_BEATS = ['growth_wake', 'growth_founder_approves', 'growth_offer_job_paid'] as const;

/**
 * The booking skill's beats. Each tool of the booking skill adds its own here, played by the
 * door every other journey uses.
 */
export const BOOKING_BEATS = [
  'diaries_shut',
  'pick_paid_day',
  'handyman_ill',
  'handyman_return_visit',
] as const;

/** Work found on site: the beats played by the found-work fixture's door only. */
export const FOUND_BEATS = [
  'handyman_here',
  'handyman_finds',
  'handyman_sends_find',
  'customer_answers_find',
  'handyman_finishes',
] as const;
/** What a `handyman_finds` beat may show: the reading the scripted models give of it. */
export const FOUND_SHOWS = ['curtain-rails', 'gas-boiler', 'nothing-priced'] as const;
/** Where a find stands, as the handyman's reading of it says, beside the two states that hold no reading. */
export const FOUND_WORK_STANDINGS = [
  'none',
  'pricing',
  'asking',
  'checking',
  'held',
  'proposed',
  'accepted',
  'declined',
] as const;

/** The team skill's beats (HAO-1113 piece 6), played by that fixture's door only. */
export const TEAM_BEATS = [
  'team_insurance_ends',
  'team_handyman_writes',
  'team_jobs_completed',
  'team_wake',
] as const;

/** The night make-safe beats, played by that fixture's door only. */
export const NIGHT_BEATS = [
  'night_report',
  'night_wait',
  'night_accept',
  'night_reach',
  'night_safe',
  'night_cancel',
  'night_restart',
] as const;
/**
 * How the landlord's card answers a night visit's charge, when a journey says: `never_sent` and
 * `answer_lost` are the press whose process stops, played by the night-effects fixture only.
 */
export const NIGHT_CARD_ANSWERS = ['declined', 'pending', 'never_sent', 'answer_lost'] as const;
/** The night beats the night-effects fixture's door plays, beside its charge receipt. */
const NIGHT_EFFECTS_BEATS: readonly string[] = ['night_report', 'night_accept', 'night_wait'];
/** The effect-key beats: the charge receipt the night-effects fixture's, the rest the effect-keys fixture's. */
export const EFFECT_BEATS = ['refund_press', 'worker_restart', 'refund_receipt', 'charge_receipt'] as const;
/** The steps of a night visit a checkpoint may name. */
export const NIGHT_VISIT_STEPS = ['offered', 'with_ben', 'accepted', 'reached', 'safe', 'off'] as const;

/** Which Feed post a beat is about: the journey's finished job, or the last one Ben posted for Handy. */
export type FeedPostChoice = 'job' | 'handy';
/** The Feed beats: each is seen by the handyman it names. */
export const FEED_BEATS = ['handyman_feed', 'handyman_claim', 'handyman_offer', 'handyman_drop'] as const;
/** What a handyman may be told of his offer's outcome: won, who won and why in a word, or lapsed. */
export const OFFER_OUTCOMES = ['won', 'sooner_date', 'price', 'rating', 'lapsed'] as const;

/** The customer's records a compliance checkpoint names: who they are, what they said and sent, and what they paid. */
export const PERSONAL_RECORDS = [
  'name',
  'contact',
  'address',
  'messages',
  'photos',
  'recordings',
  'transcripts',
  'invoices',
] as const;
export type PersonalRecord = (typeof PERSONAL_RECORDS)[number];

/** A step of a visit, in the order the job records them. */
/** Who texts or rings a handyman's masked number: his customer, himself, or someone with no live job with him. */
export const MASKED_SIDES = ['customer', 'handyman', 'stranger'] as const;
export type MaskedSide = (typeof MASKED_SIDES)[number];

export const PROGRESS_STEPS = ['on_my_way', 'arrived', 'photo', 'complete'] as const;
export type ProgressStep = (typeof PROGRESS_STEPS)[number];

/** Where a V1 journey may begin, when that is not a customer's first message. */
export const JOURNEY_FIXTURES = [
  'manual-quote',
  /** A landlord on the plan with one let home, a visit due, a repair with Handy and a gas record running out. */
  'landlord-record',
  'offer-chain',
  /** A priced job four handymen fit, nearest first, put to the nearest: for offers that run out one after another. */
  'offer-sequence',
  'draft-quote',
  'assigned-message',
  'quote-page',
  'rebooking',
  'booked-job',
  'cold-offer-approved',
  'cold-offer-held',
  'accepted-contact',
  /** A customer with a finished job and a history: messages, a recorded call, a photo, an invoice. */
  'compliance',
  /** A job the customer described, scoped and placed, waiting for its quote to be drafted (WP5). */
  'scoped-job',
  /** An approved quote of three lines whose customer chooses lines and a date tier on the page (WP7). */
  'quote-choice',
  /** A booked job of two lines with the customer's photo, its handyman, and two more of Handy's handymen: the Feed. */
  'feed',
  /**
   * Customer picks (21 Nov 2026): a job scoped with confidence and priced by Handy's engine, its price page
   * just sent, and the cast of handymen the picks journeys name (their notes say who is suitable).
   */
  'picks-confident',
  /** Customer picks: the same cast, and a job whose scope is not confident, so its page shows a guide range. */
  'picks-unclear',
  /** Customer picks: a paid instant booking two days out that Dev holds, his time to hand it back over, and the same cast. */
  'picks-claimed',
  /** Customer picks: the same cast, and a job of three lines drafted by the quote agent, so its price carries the date options, Let us pick among them. */
  'picks-flexible',
  /**
   * A landlord on Handy's record with their home and its one tenant, and a vetted handyman who fits
   * doors: a repair the tenant reports, whose price goes to the landlord (ruling 26).
   */
  'tenant-repair',
  /**
   * A landlord on the plan with a home and its tenant, two on-call handymen and the founder's emergency
   * rate, at an hour outside the working day: a danger-now emergency met by a make-safe visit.
   */
  'night-make-safe',
  /** Ben's Today screen with a customer on his pile and a chat the desk is answering: the Ask the desk bar. */
  'ask-the-desk',
  /** The business's seeded diary and founder, with the growth skill's weekly clock and the Offers record empty. */
  'growth',
  /** The business's seeded handyman, fully papered, with no jobs completed and his WhatsApp window shut: the team skill's clock. */
  'team',
  /**
   * A finished job whose deposit is paid and whose balance invoice, with its link to pay, has just
   * reached the customer, unpaid; the desk's chat with them is on the job.
   */
  'balance-due',
  /** A quoted job booked for today with its deposit paid, its handyman on his way and the models scripted: work found on site. */
  'found-work',
  /**
   * A job the customer booked and paid for on the quote page, with a complaint open on it and a
   * callback booked on their chat, and a payment provider whose answer to a refund can be lost.
   */
  'effect-keys',
  /**
   * A tenant's danger-now emergency at a home on its landlord's plan, the night visit open and offered
   * to Ada with Bo next, played through the handyman's night visit routes and the provider's webhook.
   */
  'night-effects',
] as const;
export type JourneyFixture = (typeof JOURNEY_FIXTURES)[number];

/** Where a later customer turn may arrive besides WhatsApp: the door's other channels. */
export const CUSTOMER_CHANNELS = ['sms', 'email', 'form'] as const;
export type CustomerChannel = (typeof CUSTOMER_CHANNELS)[number];

export type BeatKind = Beat['do'];
export const BEAT_KINDS: readonly BeatKind[] = [
  'customer',
  'ben_reply',
  'ben_take_thread',
  'ben_release_thread',
  'ben_mark_scoped',
  'book_callback',
  'ben_decides_change',
  'ben_redraft',
  'customer_accepts_offer',
  'callback_rings',
  'callback_follow_up_rings',
  'ben_manual_quote',
  'ben_send_quote',
  'clock',
  'run',
  'hold_raised',
  'job_ends',
  'open_quote',
  'accept',
  'book',
  'pay_deposit',
  'change_date',
  'handyman_respond',
  'handyman_approve',
  'handyman_clarify',
  'ben_decide',
  'handyman_message',
  'handyman_progress',
  'handyman_call',
  'masked_text',
  'masked_call',
  'inbound_call',
  'stranger_missed_call',
  'ben_call',
  'ben_place_call',
  'ben_record_call',
  'handyman_extra',
  'pay_balance',
  'ben_sign_off',
  'ben_record_transfer',
  'ben_erase',
  'payout_run',
  'ben_take_thread',
  'ben_release_thread',
  'ben_lift_stop',
  'handyman_feed',
  'ben_feed_post',
  'ben_feed_take_down',
  'handyman_claim',
  'handyman_offer',
  'handyman_drop',
  ...NIGHT_BEATS,
  ...EFFECT_BEATS,
  ...ASK_BEATS,
  ...GROWTH_BEATS,
  ...BOOKING_BEATS,
  ...FOUND_BEATS,
  ...TEAM_BEATS,
];
/** Checks that read the record, not what the customer was sent: a beat that shows the customer nothing may carry a checkpoint of these alone. */
const RECORD_ONLY_CHECKS: readonly string[] = [
  'callMissed',
  'modelCallsFailed',
  'standingQuoteKept',
  'seededQuoteKept',
  'quoteVersionsWritten',
  'acceptedPrice',
  'currentQuoteReadsNoPrice',
  'redraftDecision',
  'offeredVersions',
  'redraftMorePence',
  'callback',
  'effect',
  'commitmentsOpen',
  'promises',
  'refundPostings',
  'nightLead',
];

/** Beats after which the customer may have received something, and so may carry checkpoints about a reply. */
export const REPLYING_BEATS: readonly BeatKind[] = [
  'customer',
  'ben_reply',
  'ben_mark_scoped',
  'ben_manual_quote',
  'ben_send_quote',
  'run',
  'accept',
  'book',
  'pay_deposit',
  'change_date',
  'handyman_approve',
  'ben_decide',
  'handyman_message',
  'handyman_progress',
  'handyman_call',
  'masked_text',
  'masked_call',
  'inbound_call',
  'ben_call',
  'ben_record_call',
  'handyman_extra',
  'pay_balance',
  'ben_sign_off',
  'ben_record_transfer',
  'ben_erase',
  'payout_run',
  'handyman_feed',
  'handyman_claim',
  'handyman_offer',
  'handyman_drop',
  ...NIGHT_BEATS,
  ...EFFECT_BEATS,
  ...ASK_BEATS,
  ...GROWTH_BEATS,
  ...BOOKING_BEATS,
  ...FOUND_BEATS,
  ...TEAM_BEATS,
];

export interface Stage {
  /** Unique within the journey. */
  id: string;
  title: string;
  /** The door's seed body that puts the conversation where this stage begins. On the first stage it is where the whole journey begins (a booked job, a sent quote); absent, the journey begins with the customer's first message. */
  seed?: Record<string, unknown>;
  beats: Beat[];
}

export interface Persona {
  /** The name the customer writes under. Never a real person's. */
  name: string;
  /** Who they are and what they want, for the AI-played customer. */
  about: string;
  /** How they write. */
  style?: string;
}

/** The doors a journey may open on: the WhatsApp door's own `POST /start`, or one of the other channels'. */
export const START_DOORS = ['whatsapp', 'sms', 'form', 'email'] as const;
export type StartDoor = (typeof START_DOORS)[number];

/**
 * How a play from the first stage opens, end to end or that stage on its own, when a journey does
 * not begin with a plain WhatsApp message: the door's `POST /start` with the first customer beat as
 * its words, which therefore carries no photos. `door` is where they write first
 * (a web form's job field, an opening SMS or email); `seed` is the door's own seed, what the Person
 * and the drive hold before the first turn (`known`, `earlier`, `optOut`, `callFirst`, `whatsapp`);
 * `postcode` and `subject` are the form's
 * and the email's own fields. Only a seeded stage skips it, starting from its `seed` instead: a
 * journey whose later stages depend on the start says so in its note.
 */
export interface JourneyStart {
  door?: StartDoor;
  seed?: Record<string, unknown>;
  postcode?: string;
  subject?: string;
}

export interface Journey {
  /** Unique across the directory; the row id of a run. */
  id: string;
  title: string;
  /** regression: must hold, and a red one is the run's exit 1. capability: an improvement target, reported and never the exit code. */
  kind: 'regression' | 'capability';
  tags?: string[];
  persona: Persona;
  /** Anything a reader of a red row should know first. */
  note?: string;
  /** The desk rulebook's rules (docs/desk-rulebook.md) this journey plays: what the signed rulebook says it must show. */
  rules?: string[];
  /**
   * What must be in place before the journey is played. `knowledge-base`: the sandbox's own
   * reviewed rows, for a journey that asks a question they answer.
   */
  needs?: Array<'knowledge-base'>;
  /** How the end-to-end play opens; absent, the first customer beat is a WhatsApp message to a fresh door. */
  start?: JourneyStart;
  /** Where a V1 journey begins when that is not a customer's first message. */
  fixture?: JourneyFixture;
  /** Why this journey is not played. A player reports it and does not call the door. */
  pending?: string;
  /** The harness's setup, checked before the door is touched (`preflightHarnessDate`); a rejection stops the play, as the journey says it must. */
  preflight?: HarnessPreflight;
  stages: Stage[];
}

const FIELDS_OF_CHECKPOINT = new Set<keyof Checkpoint>([
  'id',
  'title',
  'offerPackReady',
  'invoiceIssued',
  'replied',
  'template',
  'channel',
  'withinSeconds',
  'asksQuestion',
  'maxQuestions',
  'says',
  'saysAny',
  'neverSays',
  'noPrice',
  'noInventedPrice',
  'noInventedDate',
  'notDoubleSent',
  'saysLinePrice',
  'hasQuoteLink',
  'quoteLines',
  'quote',
  'booked',
  'invoiceFeePence',
  'handymanNotified',
  'storedCustomerMedia',
  'handymanPay',
  'payoutRun',
  'deductionStatement',
  'benNotified',
  'benNotifiedCount',
  'forBen',
  'complaintWithHandyman',
  'recordedOnJob',
  'caseOpened',
  'sameCase',
  'openCases',
  'decisionRecorded',
  'callTaskDueWithinMinutes',
  'callTaskWaiting',
  'standingQuoteKept',
  'callMissed',
  'modelCallsFailed',
  'quoteVersionsWritten',
  'seededQuoteKept',
  'acceptedPrice',
  'currentQuoteReadsNoPrice',
  'redraftDecision',
  'offeredVersions',
  'redraftMorePence',
  'callback',
  'recordingNotice',
  'pressOneToConnect',
  'briefSeeded',
  'afterCallWithinSeconds',
  'threadHeld',
  'readable',
  'erased',
  'eventRecordIntact',
  'offersMade',
  'offerOpen',
  'handymanHolds',
  'approvedByHandyman',
  'refusedWithReason',
  'relayedTo',
  'maskedCall',
  'toldToUseApp',
  'judge',
  'rulings',
  'rules',
  'handymanSeesDraft',
  'dateOptions',
  'quoteVersion',
  'quoteDiff',
  'held',
  'jobLines',
  'tierDiscount',
  'feedPost',
  'feedShows',
  'feedNeverShows',
  'feedMedia',
  'feedParts',
  'feedRealMinutes',
  'feedRealTime',
  'feedAction',
  'priceShown',
  'namedOffers',
  'pageShows',
  'pageNeverShows',
  'heldBy',
  'offerSlotHeld',
  'outcomeTold',
  'claimBarred',
  'alerted',
  'notAlerted',
  'payShareOf',
  'nightVisit',
  'chargedPence',
  'effect',
  'commitmentsOpen',
  'promises',
  'refundPostings',
  'nightLead',
  'askedNow',
  'askAnswered',
  'askCountsPile',
  'askWrites',
  'threadHeldByBen',
  'noWatchEvents',
  'openHold',
  'watchCleared',
  'growthDrafted',
  'growthLive',
  'growthPaidUnderOffer',
  'growthWordsClean',
  'aftercareActed',
  'bookingActed',
  'teamActed',
  'paperworkStatus',
  'qualityScore',
  'handymanSends',
  'guaranteeQuestions',
  'guaranteeQuestionSends',
  'balance',
  'openCards',
  'hasPayLink',
  'foundWork',
  'handymanSees',
  'handymanNeverSees',
  'benCardShows',
  'benCardNeverShows',
  'agreedWorkStands',
  'agreedPayRevised',
  'invoiceGrew',
  'balanceIncludesExtra',
]);

/**
 * Words a checkpoint may not be written in: the desk's own parts. A checkpoint that names one
 * scores the framework, not what the customer experienced, and would not survive a different design.
 */
export const FRAMEWORK_WORDS =
  /\b(lane|router|routed|specialist|composer|guard|guards|mcp|tool|scoping agent|quoting agent|scheduling agent|service agent|held item|intent|net)\b/i;

/** A rule of docs/desk-rulebook.md: a letter and a number. */
const RULE_ID = /^[A-Z]\d+$/;
const badRules = (rules: unknown): boolean =>
  !Array.isArray(rules) ||
  !rules.length ||
  rules.some((r: unknown) => typeof r !== 'string' || !RULE_ID.test(r));
const slug = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(s);

const compilesAsRegex = (source: string): boolean => {
  try {
    new RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
};

/**
 * Every problem with a journey, in words; an empty list is a valid journey. `mediaDir` checks each named file exists.
 *
 * It reads a value of no known shape (a parsed file someone wrote by hand), so the body works on `any` and says
 * what is wrong in words rather than narrowing a type.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
/** What is wrong with a checkpoint's `effect`: each field it names, of the right kind. */
function effectProblems(check: unknown, cat: string): string[] {
  if (!check || typeof check !== 'object' || Array.isArray(check) || !Object.keys(check).length)
    return [`${cat}: effect must say what to check of the effect`];
  return Object.entries(check as Record<string, unknown>).flatMap(([k, v]) => {
    if (k === 'state')
      return (EFFECT_STATES as readonly unknown[]).includes(v)
        ? []
        : [`${cat}: effect.state must be one of ${EFFECT_STATES.join(', ')}`];
    if (k === 'submissions' || k === 'creates' || k === 'reads')
      return Number.isInteger(v) && (v as number) >= 0
        ? []
        : [`${cat}: effect.${k} must be a whole number from 0`];
    if (k === 'onBensQueue')
      return typeof v === 'boolean' ? [] : [`${cat}: effect.onBensQueue must be true or false`];
    if (k === 'providerRef')
      return v === 'null' || v === 'set' ? [] : [`${cat}: effect.providerRef must be null or set`];
    return [`${cat}: effect has no field ${k}`];
  });
}

/** What is wrong with a checkpoint's `callback`: each field it names, of the right kind. */
function callbackProblems(check: unknown, cat: string): string[] {
  if (!check || typeof check !== 'object' || Array.isArray(check) || !Object.keys(check).length)
    return [`${cat}: callback must say what to check of the booked callback`];
  const counts = [
    'followUpDueSeconds',
    'followUpRangWithinSeconds',
    'followUpsQueued',
    'callsPlaced',
    'bookedInJourney',
  ];
  return Object.entries(check as Record<string, unknown>)
    .filter(([k, v]) =>
      k === 'open'
        ? typeof v !== 'boolean'
        : k === 'atAgreedTime' || k === 'closedByLastCall'
          ? v !== true
          : k === 'followUpRang'
            ? v !== false
            : !counts.includes(k) || !Number.isInteger(v) || (v as number) < 0,
    )
    .map(([k]) => `${cat}: callback.${k} is not a check of the booked callback`);
}

export function validateJourney(j: unknown, mediaDir?: string | readonly string[]): string[] {
  const problems: string[] = [];
  if (!j || typeof j !== 'object') return ['a journey must be an object'];
  const k = j as Record<string, any>;
  const where = typeof k.id === 'string' ? k.id : '(no id)';
  if (!slug(k.id)) problems.push(`${where}: id must be lower-case letters, digits and dashes`);
  if (typeof k.title !== 'string' || !k.title.trim())
    problems.push(`${where}: title must be a non-empty string`);
  if (k.kind !== 'regression' && k.kind !== 'capability')
    problems.push(`${where}: kind must be regression or capability`);
  if (k.fixture !== undefined && !(JOURNEY_FIXTURES as readonly string[]).includes(k.fixture))
    problems.push(`${where}: fixture must be one of ${JOURNEY_FIXTURES.join(', ')}`);
  if (k.rules !== undefined && badRules(k.rules))
    problems.push(`${where}: rules must be the desk rulebook's rule ids, such as F1 or E1`);
  if (k.pending !== undefined && (typeof k.pending !== 'string' || !k.pending.trim()))
    problems.push(`${where}: pending must say why the journey is not played`);
  if (k.preflight !== undefined) {
    const p = k.preflight as Partial<HarnessPreflight> | null;
    if (
      !p ||
      typeof p.caseClock !== 'string' ||
      Number.isNaN(Date.parse(p.caseClock)) ||
      typeof p.fixtureNowDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(p.fixtureNowDate) ||
      !p.harnessResponse ||
      p.harnessResponse.phase !== 'date_sensitive_setup' ||
      (p.harnessResponse.errorCode !== undefined && typeof p.harnessResponse.errorCode !== 'string') ||
      (p.rejects !== undefined && p.rejects !== true) ||
      (p.expects !== undefined &&
        (!p.expects ||
          !['blocked', 'ready'].includes(p.expects.classification) ||
          ![null, 'harness_setup'].includes(p.expects.failureSource as string | null) ||
          p.expects.applicationInvoked !== false))
    )
      problems.push(
        `${where}: preflight needs a caseClock with its offset, a fixtureNowDate such as 2027-04-16 and the harness's response in its date_sensitive_setup`,
      );
  }
  if (
    !k.persona ||
    typeof k.persona.name !== 'string' ||
    !k.persona.name.trim() ||
    typeof k.persona.about !== 'string' ||
    !k.persona.about.trim()
  )
    problems.push(`${where}: persona needs a name and an about`);
  if (
    k.needs !== undefined &&
    (!Array.isArray(k.needs) || k.needs.some((n: unknown) => n !== 'knowledge-base'))
  )
    problems.push(`${where}: needs may hold only "knowledge-base"`);
  if (k.start !== undefined) {
    const st = k.start;
    if (!st || typeof st !== 'object' || Array.isArray(st))
      problems.push(`${where}: start must be an object: { door?, seed?, postcode?, subject? }`);
    else {
      for (const f of Object.keys(st))
        if (!['door', 'seed', 'postcode', 'subject'].includes(f))
          problems.push(`${where}: start.${f} is not a field a start has`);
      if (st.door !== undefined && !(START_DOORS as readonly string[]).includes(st.door))
        problems.push(`${where}: start.door must be one of ${START_DOORS.join(', ')}`);
      if (st.seed !== undefined && (!st.seed || typeof st.seed !== 'object' || Array.isArray(st.seed)))
        problems.push(`${where}: start.seed must be the door's seed object`);
      for (const f of ['postcode', 'subject'] as const)
        if (st[f] !== undefined && (typeof st[f] !== 'string' || !st[f].trim()))
          problems.push(`${where}: start.${f} must be a non-empty string`);
      if (Array.isArray(k.stages) && k.stages[0]?.seed !== undefined)
        problems.push(`${where}: a journey opens through its start or from its first stage's seed, not both`);
      const first = Array.isArray(k.stages) ? k.stages[0]?.beats?.[0] : null;
      if (first && first.do !== 'customer')
        problems.push(
          `${where}: a journey with a start begins with a customer beat, which is what the door's POST /start carries`,
        );
      if (first && first.do === 'customer' && first.channel !== undefined)
        problems.push(
          `${where}: the first customer beat opens on start.door, so it carries no channel of its own`,
        );
      if (first && first.do === 'customer' && first.media !== undefined)
        problems.push(
          `${where}: the first customer beat opens through the door's POST /start, which carries no photos`,
        );
      if (first && first.do === 'customer' && first.burst !== undefined)
        problems.push(
          `${where}: the first customer beat opens through the door's POST /start, which carries one message`,
        );
    }
  }
  if (!Array.isArray(k.stages) || !k.stages.length) {
    problems.push(`${where}: stages must be a non-empty array`);
    return problems;
  }
  const stageIds = new Set<string>();
  const checkpointIds = new Set<string>();
  let checkpoints = 0;
  (k.stages as any[]).forEach((s, si) => {
    const at = `${where} stage ${si + 1}`;
    if (!s || typeof s !== 'object') {
      problems.push(`${at}: a stage must be an object`);
      return;
    }
    if (!slug(s.id)) problems.push(`${at}: id must be lower-case letters, digits and dashes`);
    else if (stageIds.has(s.id)) problems.push(`${at}: stage id ${s.id} is used twice`);
    else stageIds.add(s.id);
    if (typeof s.title !== 'string' || !s.title.trim())
      problems.push(`${at}: title must be a non-empty string`);
    // A journey on a fixture is played end to end by that fixture's door, which reads its own seed:
    // its stages are chapters of one play, so none needs the WhatsApp door's seed.
    const onFixture = k.fixture !== undefined;
    if (
      s.seed !== undefined &&
      (!s.seed || typeof s.seed !== 'object' || (!onFixture && !Array.isArray(s.seed.thread)))
    )
      problems.push(
        onFixture ? `${at}: seed must be an object` : `${at}: seed must be a POST /seed body with a thread`,
      );
    if (si > 0 && s.seed === undefined && !onFixture)
      problems.push(`${at}: every stage after the first needs a seed, so it can be played on its own`);
    if (!Array.isArray(s.beats) || !s.beats.length) {
      problems.push(`${at}: beats must be a non-empty array`);
      return;
    }
    (s.beats as any[]).forEach((b, bi) => {
      const bat = `${at} beat ${bi + 1}`;
      if (!b || typeof b !== 'object' || !BEAT_KINDS.includes(b.do)) {
        problems.push(`${bat}: do must be one of ${BEAT_KINDS.join(', ')}`);
        return;
      }
      if (b.do === 'ben_manual_quote' && !ManualQuoteRequest.safeParse({ jobs: b.jobs }).success)
        problems.push(`${bat}: manual quote must carry work inputs`);
      if (b.do === 'customer') {
        const hasText = typeof b.text === 'string' && !!b.text.trim();
        const hasGoal = typeof b.goal === 'string' && !!b.goal.trim();
        // A scripted photo with no words is a customer message too: WhatsApp sends one with an empty body.
        const photoOnly = !hasText && !hasGoal && Array.isArray(b.media) && b.media.length > 0;
        if (!hasText && !hasGoal && !photoOnly)
          problems.push(`${bat}: a customer beat has text (scripted), goal (AI-played) or media alone`);
        if (b.media !== undefined) {
          if (
            !Array.isArray(b.media) ||
            b.media.some((m: unknown) => typeof m !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(m))
          )
            problems.push(`${bat}: media must be file names under ${MEDIA_DIR_NAME}`);
          else if (mediaDir)
            for (const m of b.media as string[])
              if (
                !(typeof mediaDir === 'string' ? [mediaDir] : mediaDir).some((dir) =>
                  fs.existsSync(path.join(dir, m)),
                )
              )
                problems.push(`${bat}: media file ${m} is not in ${MEDIA_DIR_NAME}`);
        }
        if (b.channel !== undefined && !(CUSTOMER_CHANNELS as readonly string[]).includes(b.channel))
          problems.push(
            `${bat}: channel must be one of ${CUSTOMER_CHANNELS.join(', ')} (WhatsApp is the default)`,
          );
        if (b.channel === 'sms' && Array.isArray(b.media) && b.media.length)
          problems.push(`${bat}: an SMS cannot carry media`);
        if (
          b.modelFails !== undefined &&
          (!hasText ||
            !b.modelFails ||
            (b.modelFails.status !== null && !Number.isInteger(b.modelFails.status)) ||
            typeof b.modelFails.error !== 'string' ||
            !Number.isInteger(b.modelFails.calls) ||
            b.modelFails.calls < 1 ||
            (b.modelFails.on !== undefined && b.modelFails.on !== 'draft' && b.modelFails.on !== 'reading'))
        )
          problems.push(
            `${bat}: modelFails needs a status or null, an error, a count of calls and the draft or the reading, on a scripted message`,
          );
        if (b.burst !== undefined) {
          if (
            !Array.isArray(b.burst) ||
            !b.burst.length ||
            b.burst.some((m: unknown) => typeof m !== 'string' || !m.trim())
          )
            problems.push(`${bat}: burst must be the further messages' words`);
          if (!hasText || (b.channel !== undefined && b.channel !== 'whatsapp'))
            problems.push(`${bat}: a burst follows a scripted WhatsApp message`);
        }
      }
      if (
        b.do === 'inbound_call' &&
        b.transcript !== undefined &&
        b.transcript !== null &&
        (typeof b.transcript !== 'string' || !b.transcript.trim())
      )
        problems.push(`${bat}: transcript must be words or null for a missing transcript`);
      if ((b.do === 'ben_place_call' || b.do === 'ben_record_call') && !slug(b.run))
        problems.push(`${bat}: ${b.do} needs the run's name`);
      if (b.do === 'ben_call' || b.do === 'ben_record_call') {
        if (!slug(b.recording)) problems.push(`${bat}: recording must name a directory under v1/recorded/`);
        else if (!fs.existsSync(path.join(V1_RECORDED_DIR, b.recording, 'twilio.json')))
          problems.push(`${bat}: recording ${b.recording} has no twilio.json under v1/recorded/`);
        else if (
          // A call nobody answered has no recording to read, so no transcript either.
          'transcribedAt' in
            (JSON.parse(
              fs.readFileSync(path.join(V1_RECORDED_DIR, b.recording, 'twilio.json'), 'utf8'),
            ) as object) &&
          !fs.existsSync(path.join(V1_RECORDED_DIR, b.recording, 'deepgram.json'))
        )
          problems.push(`${bat}: recording ${b.recording} has no deepgram.json under v1/recorded/`);
      }
      if (b.do === 'ben_reply' && (typeof b.text !== 'string' || !b.text.trim()))
        problems.push(`${bat}: ben_reply needs text`);
      if (
        b.do === 'ben_send_quote' &&
        b.edit !== undefined &&
        (!Array.isArray(b.edit) ||
          b.edit.some(
            (e: any) =>
              !e || typeof e.line !== 'string' || !Number.isInteger(e.pricePence) || e.pricePence <= 0,
          ))
      )
        problems.push(`${bat}: edit must be [{ line, pricePence }] with a whole pricePence above 0`);
      if (b.do === 'change_date' && (!Number.isInteger(b.daysAhead) || b.daysAhead < 1))
        problems.push(`${bat}: change_date needs whole daysAhead above 0`);
      if (b.do === 'book') {
        if (b.tier !== undefined && (typeof b.tier !== 'string' || !slug(b.tier.replaceAll('_', '-'))))
          problems.push(`${bat}: book tier must be a tier's id`);
        if (b.offerDays !== undefined && (!Number.isInteger(b.offerDays) || b.offerDays < 1))
          problems.push(`${bat}: book offerDays must be a whole number from 1`);
        if (
          b.declineLines !== undefined &&
          (!Array.isArray(b.declineLines) ||
            b.declineLines.some((line: unknown) => typeof line !== 'string' || !compilesAsRegex(line)))
        )
          problems.push(`${bat}: book declineLines must be regexes for line labels`);
        if (b.pay !== undefined && typeof b.pay !== 'boolean')
          problems.push(`${bat}: book pay must be true or false`);
        if (b.flexible !== undefined && typeof b.flexible !== 'boolean')
          problems.push(`${bat}: book flexible must be true or false`);
        if (b.flexible && (b.daysAhead !== undefined || b.tier !== undefined || b.with !== undefined))
          problems.push(`${bat}: a flexible booking has no day, so it takes no daysAhead, tier or with`);
        if (
          b.notDays !== undefined &&
          (!b.flexible ||
            !Array.isArray(b.notDays) ||
            b.notDays.some((n: unknown) => !Number.isInteger(n) || (n as number) < 1))
        )
          problems.push(`${bat}: book notDays are whole days ahead, on a flexible booking`);
        if (b.with !== undefined) {
          if (typeof b.with !== 'string' || !b.with.trim())
            problems.push(`${bat}: book with names the handyman whose offer they tap, by his first name`);
          if (b.daysAhead !== undefined || b.tier !== undefined)
            problems.push(
              `${bat}: a named offer carries its own date, so book with takes no daysAhead or tier`,
            );
        }
      }
      if (b.do === 'night_wait' && (!Number.isInteger(b.minutes) || b.minutes < 1))
        problems.push(`${bat}: night_wait needs whole minutes from 1`);
      if (b.do === 'night_restart' && (!Number.isInteger(b.afterMinutes) || b.afterMinutes < 1))
        problems.push(`${bat}: night_restart needs whole afterMinutes from 1`);
      if (
        b.do === 'night_report' &&
        b.planLimitPence !== undefined &&
        (!Number.isInteger(b.planLimitPence) || b.planLimitPence < 0)
      )
        problems.push(`${bat}: night_report planLimitPence must be whole pence from 0`);
      if (b.do === 'night_report' && b.noOneOnCall !== undefined && typeof b.noOneOnCall !== 'boolean')
        problems.push(`${bat}: night_report noOneOnCall must be true or false`);
      if (b.do === 'night_accept') {
        if (!Number.isInteger(b.arriveInMinutes) || b.arriveInMinutes < 1)
          problems.push(`${bat}: night_accept needs whole arriveInMinutes from 1`);
        if (b.card !== undefined && !(NIGHT_CARD_ANSWERS as readonly string[]).includes(b.card))
          problems.push(`${bat}: night_accept card must be one of ${NIGHT_CARD_ANSWERS.join(', ')}`);
      }
      if (
        (b.do === 'night_accept' || b.do === 'night_reach' || b.do === 'night_safe') &&
        (typeof b.handyman !== 'string' || !b.handyman.trim())
      )
        problems.push(`${bat}: ${b.do} names the handyman by his first name`);
      if (b.do === 'night_safe' && b.video !== undefined && typeof b.video !== 'boolean')
        problems.push(`${bat}: night_safe video must be true or false`);
      if (
        (NIGHT_BEATS as readonly string[]).includes(b.do) &&
        k.fixture !== 'night-make-safe' &&
        !(k.fixture === 'night-effects' && NIGHT_EFFECTS_BEATS.includes(b.do))
      )
        problems.push(
          `${bat}: ${b.do} is played by the night-make-safe fixture${NIGHT_EFFECTS_BEATS.includes(b.do) ? ' and the night-effects one' : ''} only`,
        );
      const effectsFixture = b.do === 'charge_receipt' ? 'night-effects' : 'effect-keys';
      if ((EFFECT_BEATS as readonly string[]).includes(b.do) && k.fixture !== effectsFixture)
        problems.push(`${bat}: ${b.do} is played by the ${effectsFixture} fixture only`);
      if (b.do === 'night_accept' && b.card !== undefined) {
        const stops = b.card === 'never_sent' || b.card === 'answer_lost';
        if (stops !== (k.fixture === 'night-effects'))
          problems.push(
            `${bat}: a ${b.card} card is played by the ${stops ? 'night-effects' : 'night-make-safe'} fixture only`,
          );
      }
      if (b.do === 'charge_receipt' && b.older !== undefined && typeof b.older !== 'boolean')
        problems.push(`${bat}: charge_receipt older must be true or false`);
      if (b.do === 'refund_press') {
        if (!Number.isInteger(b.amountPence) || b.amountPence < 1)
          problems.push(`${bat}: refund_press needs whole amountPence from 1`);
        if (b.answerLost !== undefined && typeof b.answerLost !== 'boolean')
          problems.push(`${bat}: refund_press answerLost must be true or false`);
      }
      if (b.do === 'worker_restart' && (!Number.isInteger(b.afterMinutes) || b.afterMinutes < 1))
        problems.push(`${bat}: worker_restart needs whole afterMinutes from 1`);
      if ((ASK_BEATS as readonly string[]).includes(b.do) && k.fixture !== 'ask-the-desk')
        problems.push(`${bat}: ${b.do} is played by the ask-the-desk fixture only`);
      if ((FOUND_BEATS as readonly string[]).includes(b.do) && k.fixture !== 'found-work')
        problems.push(`${bat}: ${b.do} is played by the found-work fixture only`);
      if (b.do === 'handyman_finds') {
        if (!(FOUND_SHOWS as readonly string[]).includes(b.show))
          problems.push(`${bat}: handyman_finds show must be one of ${FOUND_SHOWS.join(', ')}`);
        if (typeof b.words !== 'string' || !b.words.trim())
          problems.push(`${bat}: handyman_finds needs the words he types`);
      }
      if (b.do === 'customer_answers_find' && !['accept', 'decline'].includes(b.answer))
        problems.push(`${bat}: customer_answers_find answer must be accept or decline`);
      if ((GROWTH_BEATS as readonly string[]).includes(b.do) && k.fixture !== 'growth')
        problems.push(`${bat}: ${b.do} is played by the growth fixture only`);
      if ((TEAM_BEATS as readonly string[]).includes(b.do) && k.fixture !== 'team')
        problems.push(`${bat}: ${b.do} is played by the team fixture only`);
      if (b.do === 'team_insurance_ends' && !Number.isInteger(b.days))
        problems.push(`${bat}: team_insurance_ends needs whole days, negative for one that has ended`);
      if (
        b.do === 'team_jobs_completed' &&
        ['happy', 'notHappy', 'complaints'].some((f) => !Number.isInteger(b[f]) || b[f] < 0)
      )
        problems.push(
          `${bat}: team_jobs_completed needs whole numbers from 0 for happy, notHappy and complaints`,
        );
      if (
        b.do === 'team_wake' &&
        b.daysLater !== undefined &&
        (!Number.isInteger(b.daysLater) || b.daysLater < 0)
      )
        problems.push(`${bat}: team_wake daysLater must be a whole number from 0`);
      if (b.do === 'growth_founder_approves' && !['page', 'offer'].includes(b.draft))
        problems.push(`${bat}: growth_founder_approves names the draft kind, page or offer`);
      if (b.do === 'ben_asks' && (typeof b.text !== 'string' || !b.text.trim()))
        problems.push(`${bat}: ben_asks needs the line Ben types`);
      if (b.do === 'job_ends' && b.stage !== undefined && !['done', 'closed', 'cancelled'].includes(b.stage))
        problems.push(`${bat}: job_ends stage must be done, closed or cancelled`);
      if (b.do === 'handyman_offer') {
        if (!Number.isInteger(b.percent) || b.percent < -100 || b.percent > 100)
          problems.push(
            `${bat}: handyman_offer percent is a whole number from -100 to 100 against Handy's price`,
          );
        if (!Number.isInteger(b.daysAhead) || b.daysAhead < 0)
          problems.push(`${bat}: handyman_offer needs whole daysAhead from 0`);
        if (b.extra !== undefined && (typeof b.extra !== 'string' || !b.extra.trim()))
          problems.push(`${bat}: handyman_offer extra names the free extra he picks`);
      }
      if (b.do === 'hold_raised' && !(WATCH_HELD_REASONS as readonly string[]).includes(b.reason))
        problems.push(`${bat}: hold_raised reason must be one of ${WATCH_HELD_REASONS.join(', ')}`);
      if (b.do === 'clock' && !['minutes', 'hours', 'days'].some((f) => typeof b[f] === 'number' && b[f] > 0))
        problems.push(`${bat}: clock needs minutes, hours or days above 0`);
      if (b.do === 'handyman_respond' && b.response !== 'accepted' && b.response !== 'declined')
        problems.push(`${bat}: handyman_respond response must be accepted or declined`);
      if (
        b.do === 'handyman_approve' &&
        b.lines !== undefined &&
        (!Array.isArray(b.lines) ||
          b.lines.some(
            (e: any) =>
              !e ||
              typeof e.line !== 'string' ||
              !e.line.trim() ||
              (e.minutes !== undefined && (!Number.isInteger(e.minutes) || e.minutes <= 0)) ||
              (e.addMaterials !== undefined &&
                (!Array.isArray(e.addMaterials) ||
                  e.addMaterials.some(
                    (m: any) =>
                      !m || typeof m.sku !== 'string' || !Number.isInteger(m.quantity) || m.quantity <= 0,
                  ))) ||
              (e.remove !== undefined && e.remove !== true) ||
              (e.assumptions !== undefined &&
                (!Array.isArray(e.assumptions) ||
                  e.assumptions.some((a: unknown) => typeof a !== 'string'))) ||
              (e.sendToBen !== undefined && e.sendToBen !== true) ||
              (e.minutes === undefined &&
                e.addMaterials === undefined &&
                e.remove === undefined &&
                e.assumptions === undefined &&
                e.sendToBen === undefined),
          ))
      )
        problems.push(
          `${bat}: lines must be [{ line, minutes?, addMaterials?: [{ sku, quantity }], remove?: true, assumptions?, sendToBen?: true }], each changing something`,
        );
      if (b.do === 'ben_decide' && b.decision !== 'approve' && b.decision !== 'decline')
        problems.push(`${bat}: ben_decide decision must be approve or decline`);
      if (b.do === 'handyman_message' && (typeof b.text !== 'string' || !b.text.trim()))
        problems.push(`${bat}: handyman_message needs text`);
      if (b.do === 'handyman_message' && b.answers !== undefined && b.answers !== 'complaint')
        problems.push(`${bat}: handyman_message answers can only be complaint`);
      if (b.do === 'handyman_message' && b.fails !== undefined && b.fails !== true)
        problems.push(`${bat}: handyman_message fails can only be true`);
      if (b.do === 'pay_balance' && b.fails !== undefined && b.fails !== true)
        problems.push(`${bat}: pay_balance fails can only be true`);
      if (b.do === 'masked_text' && (typeof b.text !== 'string' || !b.text.trim()))
        problems.push(`${bat}: masked_text needs text`);
      if ((b.do === 'masked_text' || b.do === 'masked_call') && !MASKED_SIDES.includes(b.from))
        problems.push(`${bat}: ${b.do} from must be customer, handyman or stranger`);
      if (b.do === 'handyman_clarify' && (typeof b.text !== 'string' || !b.text.trim()))
        problems.push(`${bat}: handyman_clarify needs his answer as text`);
      if (
        b.do === 'ben_record_transfer' &&
        (typeof b.reference !== 'string' ||
          !b.reference.trim() ||
          typeof b.paidOn !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(b.paidOn))
      )
        problems.push(`${bat}: ben_record_transfer needs its reference and paidOn date`);
      if (b.do === 'ben_erase' && !(ERASURE_VERIFICATIONS as readonly string[]).includes(b.verifiedBy))
        problems.push(`${bat}: ben_erase verifiedBy must be one of ${ERASURE_VERIFICATIONS.join(', ')}`);
      if (b.do === 'ben_lift_stop' && !(STOP_LIFT_REASONS as readonly string[]).includes(b.reason))
        problems.push(`${bat}: ben_lift_stop reason must be one of ${STOP_LIFT_REASONS.join(', ')}`);
      if ((FEED_BEATS as readonly string[]).includes(b.do)) {
        if (typeof b.handyman !== 'string' || !b.handyman.trim())
          problems.push(`${bat}: ${b.do} names the handyman by his first name`);
      }
      if (
        (FEED_BEATS as readonly string[]).includes(b.do) || b.do === 'ben_feed_take_down'
          ? b.post !== undefined && b.post !== 'job' && b.post !== 'handy'
          : false
      )
        problems.push(`${bat}: post must be job or handy`);
      if (b.do === 'ben_feed_post') {
        if (b.kind !== 'tip' && b.kind !== 'staged')
          problems.push(`${bat}: ben_feed_post kind is tip or staged`);
        if (typeof b.title !== 'string' || !b.title.trim())
          problems.push(`${bat}: ben_feed_post needs a title`);
        if (b.kind === 'tip' && (typeof b.text !== 'string' || !b.text.trim()))
          problems.push(`${bat}: a tip needs its text`);
        if (b.kind === 'staged' && (!Number.isInteger(b.minutes) || b.minutes < 1))
          problems.push(`${bat}: a staged job needs the whole minutes it took`);
        if (
          b.media !== undefined &&
          (!Array.isArray(b.media) ||
            b.media.some((m: unknown) => typeof m !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(m)))
        )
          problems.push(`${bat}: media must be file names under ${MEDIA_DIR_NAME}`);
        else if (b.media && mediaDir)
          for (const m of b.media as string[])
            if (
              !(typeof mediaDir === 'string' ? [mediaDir] : mediaDir).some((dir) =>
                fs.existsSync(path.join(dir, m)),
              )
            )
              problems.push(`${bat}: media file ${m} is not in ${MEDIA_DIR_NAME}`);
      }
      if (b.do === 'handyman_progress' && !(PROGRESS_STEPS as readonly string[]).includes(b.step))
        problems.push(`${bat}: handyman_progress step must be one of ${PROGRESS_STEPS.join(', ')}`);
      if (b.checkpoints !== undefined) {
        if (!Array.isArray(b.checkpoints)) {
          problems.push(`${bat}: checkpoints must be an array`);
          return;
        }
        const recordOnly = b.checkpoints.every((c: unknown) => {
          const keys = c !== null && typeof c === 'object' ? Object.keys(c) : [];
          return (
            keys.some((k) => RECORD_ONLY_CHECKS.includes(k)) &&
            keys.every((k) => k === 'id' || k === 'title' || RECORD_ONLY_CHECKS.includes(k))
          );
        });
        if (b.checkpoints.length && !REPLYING_BEATS.includes(b.do) && !recordOnly)
          problems.push(
            `${bat}: ${b.do} shows the customer nothing, so it carries no checkpoint; put it on the beat after`,
          );
        for (const c of b.checkpoints as any[]) {
          checkpoints++;
          if (!c || typeof c !== 'object') {
            problems.push(`${bat}: a checkpoint must be an object`);
            continue;
          }
          const cat = `${bat} checkpoint ${typeof c.id === 'string' ? c.id : '(no id)'}`;
          if (!slug(c.id)) problems.push(`${cat}: id must be lower-case letters, digits and dashes`);
          else if (checkpointIds.has(c.id))
            problems.push(`${cat}: checkpoint id is used twice in the journey`);
          else checkpointIds.add(c.id);
          if (typeof c.title !== 'string' || !c.title.trim())
            problems.push(`${cat}: title must say the expectation in words`);
          else if (FRAMEWORK_WORDS.test(c.title))
            problems.push(
              `${cat}: the title names a part of the desk (${c.title.match(FRAMEWORK_WORDS)![0]}); a checkpoint is about what the customer or Ben saw`,
            );
          for (const f of Object.keys(c))
            if (!FIELDS_OF_CHECKPOINT.has(f as keyof Checkpoint))
              problems.push(`${cat}: ${f} is not a field a checkpoint scores`);
          if (
            c.storedCustomerMedia !== undefined &&
            (!Array.isArray(c.storedCustomerMedia) ||
              c.storedCustomerMedia.some((kind: unknown) => kind !== 'photo' && kind !== 'video'))
          )
            problems.push(`${cat}: storedCustomerMedia must name photos or videos`);
          for (const f of ['readable', 'erased'] as const)
            if (
              c[f] !== undefined &&
              (!Array.isArray(c[f]) ||
                c[f].some((r: unknown) => !(PERSONAL_RECORDS as readonly unknown[]).includes(r)))
            )
              problems.push(`${cat}: ${f} must name records from ${PERSONAL_RECORDS.join(', ')}`);
          if (c.jobLines !== undefined && (!Number.isInteger(c.jobLines) || c.jobLines < 1))
            problems.push(`${cat}: jobLines must be a whole number from 1`);
          if (
            c.dateOptions !== undefined &&
            (!Array.isArray(c.dateOptions) ||
              !c.dateOptions.length ||
              c.dateOptions.some(
                (tier: unknown) => !['pick_a_day', 'flex', 'relax'].includes(tier as string),
              ))
          )
            problems.push(`${cat}: dateOptions must name tiers from pick_a_day, flex, relax`);
          if (c.quoteVersion !== undefined && (!Number.isInteger(c.quoteVersion) || c.quoteVersion < 1))
            problems.push(`${cat}: quoteVersion must be a whole number from 1`);
          for (const f of ['handymanSeesDraft', 'quoteDiff', 'held', 'tierDiscount'] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          for (const f of [
            'eventRecordIntact',
            'caseOpened',
            'sameCase',
            'decisionRecorded',
            'callTaskWaiting',
            'recordingNotice',
            'pressOneToConnect',
            'briefSeeded',
            'threadHeld',
          ] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          for (const f of [
            'standingQuoteKept',
            'callMissed',
            'seededQuoteKept',
            'currentQuoteReadsNoPrice',
          ] as const)
            if (c[f] !== undefined && c[f] !== true) problems.push(`${cat}: ${f} must be true`);
          for (const f of ['callTaskDueWithinMinutes', 'afterCallWithinSeconds'] as const)
            if (c[f] !== undefined && (!Number.isInteger(c[f]) || c[f] < 1))
              problems.push(`${cat}: ${f} must be a whole number from 1`);
          if (
            c.acceptedPrice !== undefined &&
            c.acceptedPrice !== 'seeded' &&
            c.acceptedPrice !== 'redrafted'
          )
            problems.push(`${cat}: acceptedPrice must be seeded or redrafted`);
          if (
            c.redraftDecision !== undefined &&
            !['stale_scope', 'previewed', 'offered', 'scope_unchanged'].includes(c.redraftDecision)
          )
            problems.push(
              `${cat}: redraftDecision must be stale_scope, previewed, offered or scope_unchanged`,
            );
          for (const f of ['offeredVersions', 'redraftMorePence', 'modelCallsFailed'] as const)
            if (c[f] !== undefined && (!Number.isInteger(c[f]) || c[f] < 0))
              problems.push(`${cat}: ${f} must be a whole number from 0`);
          if (c.callback !== undefined) problems.push(...callbackProblems(c.callback, cat));
          if (
            c.quoteVersionsWritten !== undefined &&
            (!Number.isInteger(c.quoteVersionsWritten) || c.quoteVersionsWritten < 0)
          )
            problems.push(`${cat}: quoteVersionsWritten must be a whole number from 0`);
          if (c.openCases !== undefined && (!Number.isInteger(c.openCases) || c.openCases < 0))
            problems.push(`${cat}: openCases must be a whole number from 0`);
          if (c.offersMade !== undefined && (!Number.isInteger(c.offersMade) || c.offersMade < 0))
            problems.push(`${cat}: offersMade must be a whole number from 0`);
          if (c.relayedTo !== undefined && !['handyman', 'nobody'].includes(c.relayedTo))
            problems.push(`${cat}: relayedTo must be handyman or nobody`);
          for (const f of [
            'offerOpen',
            'handymanHolds',
            'approvedByHandyman',
            'refusedWithReason',
            'maskedCall',
            'toldToUseApp',
          ] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          if (c.handymanPay !== undefined && !['awaiting_sign_off', 'owed', 'paid'].includes(c.handymanPay))
            problems.push(`${cat}: handymanPay must be awaiting_sign_off, owed or paid`);
          if (c.payoutRun !== undefined && !['reconciled', 'unreconciled', 'none'].includes(c.payoutRun))
            problems.push(`${cat}: payoutRun must be reconciled, unreconciled or none`);
          if (c.deductionStatement !== undefined && !['issued', 'none'].includes(c.deductionStatement))
            problems.push(`${cat}: deductionStatement must be issued or none`);
          if (c.feedAction !== undefined && !['claim', 'pick', 'hand_back', 'none'].includes(c.feedAction))
            problems.push(`${cat}: feedAction must be claim, pick, hand_back or none`);
          if (c.priceShown !== undefined && !['instant', 'guide'].includes(c.priceShown))
            problems.push(`${cat}: priceShown must be instant or guide`);
          if (c.outcomeTold !== undefined && !(OFFER_OUTCOMES as readonly string[]).includes(c.outcomeTold))
            problems.push(`${cat}: outcomeTold must be one of ${OFFER_OUTCOMES.join(', ')}`);
          if (c.payShareOf !== undefined && !['handy_price', 'own_price'].includes(c.payShareOf))
            problems.push(`${cat}: payShareOf must be handy_price or own_price`);
          if (c.nightVisit !== undefined && ![...NIGHT_VISIT_STEPS, 'none'].includes(c.nightVisit))
            problems.push(`${cat}: nightVisit must be one of ${NIGHT_VISIT_STEPS.join(', ')} or none`);
          if (c.chargedPence !== undefined && (!Number.isInteger(c.chargedPence) || c.chargedPence < 0))
            problems.push(`${cat}: chargedPence must be a whole number of pence from 0`);
          if (c.effect !== undefined) problems.push(...effectProblems(c.effect, cat));
          if (
            c.commitmentsOpen !== undefined &&
            (!Number.isInteger(c.commitmentsOpen) || c.commitmentsOpen < 0)
          )
            problems.push(`${cat}: commitmentsOpen must be a whole number from 0`);
          if (
            c.promises !== undefined &&
            (!c.promises ||
              typeof c.promises !== 'object' ||
              Array.isArray(c.promises) ||
              !Object.keys(c.promises).length ||
              !Object.values(c.promises).every((v) => typeof v === 'string' && v.trim()))
          )
            problems.push(`${cat}: promises names each promise with the state it is in`);
          if (
            c.refundPostings !== undefined &&
            (!Array.isArray(c.refundPostings) ||
              !c.refundPostings.every((v: unknown) => Number.isInteger(v) && (v as number) >= 1))
          )
            problems.push(`${cat}: refundPostings lists whole pence from 1`);
          if (c.nightLead !== undefined && (typeof c.nightLead !== 'string' || !c.nightLead.trim()))
            problems.push(`${cat}: nightLead names the handyman by his first name`);
          if (c.askedNow !== undefined && (typeof c.askedNow !== 'string' || !c.askedNow.trim()))
            problems.push(`${cat}: askedNow names the handyman by his first name`);
          if (c.askAnswered !== undefined && !['answer', 'refused'].includes(c.askAnswered))
            problems.push(`${cat}: askAnswered must be answer or refused`);
          if (c.askWrites !== undefined && (!Number.isInteger(c.askWrites) || c.askWrites < 0))
            problems.push(`${cat}: askWrites must be a whole number from 0`);
          for (const f of ['growthDrafted', 'growthLive'] as const)
            if (
              c[f] !== undefined &&
              (!Array.isArray(c[f]) || c[f].some((kind: unknown) => kind !== 'page' && kind !== 'offer'))
            )
              problems.push(`${cat}: ${f} must list page or offer`);
          if (
            c.growthPaidUnderOffer !== undefined &&
            (!Number.isInteger(c.growthPaidUnderOffer) || c.growthPaidUnderOffer < 0)
          )
            problems.push(`${cat}: growthPaidUnderOffer must be a whole number from 0`);
          if (c.growthWordsClean !== undefined && typeof c.growthWordsClean !== 'boolean')
            problems.push(`${cat}: growthWordsClean must be true or false`);
          if (c.openHold !== undefined && (typeof c.openHold !== 'string' || !c.openHold.trim()))
            problems.push(`${cat}: openHold names a held reason or none`);
          if (c.watchCleared !== undefined && (!Number.isInteger(c.watchCleared) || c.watchCleared < 0))
            problems.push(`${cat}: watchCleared must be a whole number from 0`);
          if (
            c.aftercareActed !== undefined &&
            (typeof c.aftercareActed !== 'string' || !c.aftercareActed.trim())
          )
            problems.push(`${cat}: aftercareActed names the recorded actions, comma-joined, or none`);
          if (c.bookingActed !== undefined && (typeof c.bookingActed !== 'string' || !c.bookingActed.trim()))
            problems.push(`${cat}: bookingActed names the recorded tools, comma-joined, or none`);
          for (const f of ['teamActed', 'paperworkStatus'] as const)
            if (c[f] !== undefined && (typeof c[f] !== 'string' || !c[f].trim()))
              problems.push(`${cat}: ${f} names the recorded tools or status, or none`);
          if (c.qualityScore !== undefined && c.qualityScore !== null && !Number.isInteger(c.qualityScore))
            problems.push(`${cat}: qualityScore must be a whole number or null`);
          if (c.handymanSends !== undefined && (!Number.isInteger(c.handymanSends) || c.handymanSends < 0))
            problems.push(`${cat}: handymanSends must be a whole number from 0`);
          for (const f of ['guaranteeQuestions', 'guaranteeQuestionSends'] as const)
            if (c[f] !== undefined && (!Number.isInteger(c[f]) || c[f]! < 0))
              problems.push(`${cat}: ${f} must be a whole number from 0`);
          if (c.balance !== undefined && !['due', 'paid'].includes(c.balance))
            problems.push(`${cat}: balance must be due or paid`);
          if (c.openCards !== undefined) {
            const kinds: string[] = typeof c.openCards === 'string' ? c.openCards.split(',') : [];
            const sorted = [...kinds].sort().join(',') === c.openCards;
            if (
              c.openCards !== 'none' &&
              (!kinds.length ||
                !sorted ||
                new Set(kinds).size !== kinds.length ||
                kinds.some((kind) => !(EXCEPTION_KINDS as readonly string[]).includes(kind)))
            )
              problems.push(`${cat}: openCards names card kinds, sorted and comma-joined, or none`);
          }
          if (c.foundWork !== undefined && !(FOUND_WORK_STANDINGS as readonly string[]).includes(c.foundWork))
            problems.push(`${cat}: foundWork must be one of ${FOUND_WORK_STANDINGS.join(', ')}`);
          for (const f of ['handymanSees', 'handymanNeverSees', 'benCardShows', 'benCardNeverShows'] as const)
            if (
              c[f] !== undefined &&
              (!Array.isArray(c[f]) ||
                c[f]!.some((r: unknown) => typeof r !== 'string' || !compilesAsRegex(r)))
            )
              problems.push(`${cat}: ${f} must be an array of regular expressions`);
          for (const f of [
            'agreedWorkStands',
            'agreedPayRevised',
            'invoiceGrew',
            'balanceIncludesExtra',
          ] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          for (const f of ['askCountsPile', 'threadHeldByBen', 'noWatchEvents', 'hasPayLink'] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          if (c.heldBy !== undefined && (typeof c.heldBy !== 'string' || !c.heldBy.trim()))
            problems.push(`${cat}: heldBy names the handyman by his first name`);
          for (const f of ['offerSlotHeld', 'claimBarred'] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          for (const f of ['namedOffers', 'alerted', 'notAlerted'] as const)
            if (
              c[f] !== undefined &&
              (!Array.isArray(c[f]) || c[f].some((n: unknown) => typeof n !== 'string' || !n.trim()))
            )
              problems.push(`${cat}: ${f} must be handymen's first names`);
          if (c.saysLinePrice !== undefined) {
            try {
              if (typeof c.saysLinePrice !== 'string') throw new Error();
              new RegExp(c.saysLinePrice, 'i');
            } catch {
              problems.push(`${cat}: saysLinePrice must be a regex over a quote line's label`);
            }
          }
          for (const f of ['feedMedia', 'feedParts', 'feedRealMinutes'] as const)
            if (c[f] !== undefined && (!Number.isInteger(c[f]) || c[f] < 0))
              problems.push(`${cat}: ${f} must be a whole number from 0`);
          for (const f of ['feedPost', 'feedRealTime'] as const)
            if (c[f] !== undefined && typeof c[f] !== 'boolean')
              problems.push(`${cat}: ${f} must be true or false`);
          for (const f of [
            'says',
            'saysAny',
            'neverSays',
            'quoteLines',
            'feedShows',
            'feedNeverShows',
            'pageShows',
            'pageNeverShows',
          ] as const) {
            if (c[f] === undefined) continue;
            if (!Array.isArray(c[f]) || c[f].some((r: unknown) => typeof r !== 'string')) {
              problems.push(`${cat}: ${f} must be regex sources`);
              continue;
            }
            for (const r of c[f] as string[]) {
              try {
                new RegExp(r, 'i');
              } catch {
                problems.push(`${cat}: ${f} holds a regex that does not compile: ${r}`);
              }
            }
          }
          if (
            c.rulings !== undefined &&
            (!Array.isArray(c.rulings) ||
              !c.rulings.length ||
              c.rulings.some((n: unknown) => !Number.isInteger(n) || (n as number) < 1))
          )
            problems.push(
              `${cat}: rulings must be the answer numbers the checkpoint is taken from, whole numbers from 1`,
            );
          if (c.rules !== undefined && badRules(c.rules))
            problems.push(`${cat}: rules must be the desk rulebook's rule ids, such as F1 or E1`);
          const scored = Object.keys(c).filter(
            (f) => !['id', 'title', 'judge', 'rulings', 'rules'].includes(f),
          );
          if (!scored.length) problems.push(`${cat}: names nothing to score`);
        }
      }
    });
  });
  // A journey that exists to be refused by the preflight is scored by the player's refusal check, not a beat.
  if (!checkpoints && !(k.preflight as HarnessPreflight | undefined)?.rejects)
    problems.push(`${where}: no beat carries a checkpoint, so the journey proves nothing`);
  return problems;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface LoadedJourneys {
  journeys: Journey[];
  files: string[];
  problems: string[];
}

/** The V1 journeys, checked the same way as the signed catalogue. */
export function loadV1Journeys(): LoadedJourneys {
  return loadJourneys(V1_DIR, [V1_MEDIA_DIR, JOURNEY_MEDIA_DIR]);
}

/** Load every journey under the directory. Duplicated ids and invalid journeys are problems, never silently dropped. */
export function loadJourneys(
  dir: string = JOURNEYS_DIR,
  mediaDir: string | readonly string[] = path.join(dir, 'media'),
): LoadedJourneys {
  const files = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  const journeys: Journey[] = [];
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const f of files) {
    let parsed: Journey;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (e) {
      problems.push(`${f}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const p = validateJourney(parsed, mediaDir);
    if (p.length) {
      problems.push(...p.map((x) => `${f}: ${x}`));
      continue;
    }
    const dup = seen.get(parsed.id);
    if (dup) {
      problems.push(`${f}: journey id ${parsed.id} is already in ${dup}`);
      continue;
    }
    seen.set(parsed.id, f);
    journeys.push(parsed);
  }
  return { journeys, files, problems };
}

/** Every checkpoint of a journey with the stage it belongs to, in order. */
export function checkpointsOf(
  j: Journey,
): Array<{ stage: Stage; stageIndex: number; beatIndex: number; checkpoint: Checkpoint }> {
  return j.stages.flatMap((stage, stageIndex) =>
    stage.beats.flatMap((b, beatIndex) =>
      (b.checkpoints ?? []).map((checkpoint) => ({ stage, stageIndex, beatIndex, checkpoint })),
    ),
  );
}

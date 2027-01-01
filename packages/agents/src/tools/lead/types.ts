/**
 * What the lead agent's typed tools work on (docs/handover/WORK-PACKAGES.md WP3): the case as the
 * agent reads it, the services the tools reach through, and what a turn's tools leave behind.
 *
 * State lives in the case, not the agent (PRD.md requirement 9): a turn is handed a `LeadCase`
 * built from the case file, and every change it makes is a `LeadEffect` the caller applies to the
 * case after the loop. Reads (a quote, the diary, the facts file, a photo) go through `LeadPorts`,
 * which the desk wires to the real services and the eval binding to the recorded tools. Nothing
 * here opens a table, names a provider or sends a message.
 */
import type {
  LandlordPageTab,
  PresentationDirectives,
  PictureStatement,
  AutonomyLevel,
  EscalationTarget,
  JobStage,
  LadderAction,
  LeadState,
  LeadTool,
  StateConfigEntry,
  HouseRules,
  TenantDay,
} from '@handy-os/contracts';
import type {
  ApprovedKnowledge,
  ChatPaperSource,
  HandymanRoster,
  LandlordChange,
  LandlordSummary,
  TenantHome,
} from '@handy-os/desk';
import type { Coverage } from '@handy-os/domain';
import type { QuotePricedBy } from '@handy-os/quoting';
import type { z } from 'zod';
import type { ProductLinkRead } from '../../product-links';

/** Who wrote a message on the thread. `call` is a call's transcript or Ben's notes from it. */
export type ThreadAuthor = 'customer' | 'agent' | 'ben' | 'handyman' | 'call';

export interface LeadMedia {
  id: string;
  kind: 'image' | 'video';
  /** What a description of it said, when one was made. */
  description: string | null;
}

/** One message of the thread, numbered from 1 so a brief field can cite the message it came from. */
export interface LeadMessage {
  n: number;
  from: ThreadAuthor;
  text: string;
  at: string | null;
  media: LeadMedia[];
  /** The text was transcribed from a voice note, not typed. */
  voiceNote?: true;
}

export type BriefValue = string | number | boolean;

export interface BriefField {
  value: BriefValue;
  /** How sure the agent is of the value, 0 to 1. */
  confidence: number;
  /** The message the value came from. */
  evidence: number | null;
  /**
   * The brief revision it was recorded at (its fact's place on the case), carried while the gate is
   * reopened; absent otherwise, and on a field recorded this turn.
   */
  revision?: number;
}

/** A field the quoter's questions put back on the gate (WP4), as the gate rule reads it. */
export interface ReopenedField {
  key: string;
  /** The taxonomy's label, or the quoter's question when the taxonomy does not name the field. */
  label: string;
  evidence: 'photo' | 'measurement' | 'answer';
  minConfidence: number;
}

/** The brief the agent builds while it scopes: a category and its fields. */
export interface LeadBrief {
  completedAt?: number;
  category: string | null;
  fields: Record<string, BriefField>;
  notes?: Record<string, BriefField>;
  /** The questions still open, in the agent's words. */
  questions: string[];
  /**
   * The quoter's high-impact questions reopened the gate: only these fields remain, and each is met
   * only by a field recorded after `atRevision`. Absent or null while nothing is reopened.
   */
  reopened?: { fields: ReopenedField[]; atRevision: number; atMessage: number } | null;
}

export interface LeadQuoteRef {
  ref: string;
  status: 'draft' | 'sent' | 'accepted' | 'declined';
  /** No quote has gone to them: the price waits for a person's check (ruling 159). */
  checking?: true;
  /**
   * Where the customer's quote link stands, as her page would answer her (`quoteLinkStandingOf` in
   * @handy-os/quoting), read on every turn with the turn being answered left out:
   * `open` she can book and pay on it; `expired` its price lock lapsed and the page offers a
   * refresh; `repricing` it is being re-priced for a change she asked for and the new price will be
   * sent to her here; `frozen` a person is checking a change before it opens again; `accepted` it is
   * booked. Absent where the host read no job: the link is spoken of as before.
   */
  link?: QuoteLinkState;
  /**
   * The name the quote page greets and the invoice prints when it is not the customer's own
   * (`payerNameOfJob`, @handy-os/identity); absent when it is theirs. `locked` is why no name can
   * change now: the invoice has been issued.
   */
  nameOnQuote?: { name: string; locked?: boolean };
  /**
   * What became of a change to the work the customer made on this turn, once the quote was re-priced
   * for it: `unchanged` the price stands and the link is open as it was; `updated` there is a new
   * price and her updated quote goes to her as this turn's reply. `confirm`: she asked about a
   * change and nothing is re-priced until she says yes (the founder, 26 Nov 2026): the reply answers
   * her and asks once whether to update her quote, or says it stands where the change moves nothing.
   */
  change?: 'unchanged' | 'updated' | 'confirm';
  /**
   * A revision of her quote, for a change she asked for, waits for a person's check (one left from
   * when handymen priced). Her link stays open for the quote as it was, and the revised quote's link
   * is sent to her here once it passes, so it may be said to be coming.
   */
  revising?: boolean;
  /**
   * With `change: 'confirm'`: the change adds work her sent quote has no line for, so her link still
   * shows the quote without it. The reply does not send the link unasked, never says the price stands,
   * and asks whether to update the quote.
   */
  updatePending?: boolean;
  /**
   * With `change: 'confirm'`: the question was asked on an earlier message of hers and still waits for
   * her yes or no. The reply answers what she asked now and does not ask it again (the founder's rule:
   * the desk asks once, in one line).
   */
  updateAskedBefore?: boolean;
}

export type QuoteLinkState = 'open' | 'expired' | 'repricing' | 'frozen' | 'accepted';

/** A link she can use now: open, or expired with its refresh. Never while it is re-priced or a person is checking. */
export const linkIsUsable = (quote: LeadQuoteRef | null | undefined): boolean =>
  !quote?.link || quote.link === 'open' || quote.link === 'expired' || quote.link === 'accepted';

export type LeadChannel = 'whatsapp' | 'sms' | 'email' | 'form' | 'call';

/** The case as the lead agent reads it on one turn. */
export interface LeadCase {
  /** How formally the customer writes: the case's stored reading, from the extraction pass; absent reads neutral. */
  writingStyle?: 'casual' | 'neutral' | 'formal';
  presentation?: PresentationDirectives;
  presentationQuestion?: string;
  /** The customer sits in the standard version of the tailoring test: replies are not matched to how they write. */
  standardVersion?: true;
  /**
   * The case already says whose place the job is at (`whosePlaceSaid` in @handy-os/desk): the
   * postcode ask then carries no invitation to say it. Absent reads as not said.
   */
  whosePlaceSaid?: boolean;
  /** Set for a tenant who has written from their own number: the home or homes they rent. */
  homes?: TenantHome[];
  /** The address of the home the landlord lets that this work is at: theirs to scope and pay for. */
  letHome?: string;
  /** They said work taken for a let home is somewhere else, and have not given its postcode. */
  workElsewhere?: true;
  /** The record of the landlord writing, read for this message. */
  landlord?: LandlordSummary;
  /** What their yes in this message did to their record, or why it could not. */
  landlordDone?: string;
  /** Whether this conversation has already told them their plan covers it. */
  planMentioned?: boolean;
  /** Set once this job is a repair the tenant's landlord pays for. */
  tenantRepair?: { priceSentToLandlord: boolean };
  /** Set for a landlord writing while a price for a tenant's repair waits for their yes. */
  landlordRepairs?: Array<{
    quoteRef: string;
    title: string;
    home: string;
    tenantIn: string;
    days: TenantDay[];
    /** Its reminders are not over and its price lock has not lapsed. */
    chased: boolean;
    /** Where the repair's quote link stands; absent where nothing holds it back. */
    link?: LeadQuoteRef['link'];
  }>;

  /** This turn's reply was refused by the send check: the pass writes it once more. */
  refusedReply?: { reply: string; reason: string };
  /** A person holds the thread: this turn drafts a reply for them and nothing else is applied. */
  draftOnly?: boolean;
  /** The AI has just taken the chat back: update_brief is mounted for one thing only, a promise staff made. */
  staffPromiseOnly?: boolean;
  /** This answer is the one on the chat's return: staff's promise is recorded now. */
  staffReturn?: boolean;
  releasedQuestion?: {
    itemId: string;
    message: number | null;
    asked: string;
    answer: string;
    approver: { kind: string; id: string };
    at: string;
  };
  requests?: { id: string; intent: string; words: string }[];
  caseId: string;
  jobId: string | null;
  state: LeadState;
  jobStage?: JobStage;
  jobType?: string | null;
  location?: string | null;
  thread: LeadMessage[];
  /** The channel of the turn being answered. */
  channel: LeadChannel;
  /** The messaging window on that channel: shut, only an approved template may go (PRD.md section 7, rule 2). */
  window: { open: boolean };
  /**
   * On a web form turn, how the lead is reached (`formReach` in @handy-os/desk): the approved
   * acknowledgement on WhatsApp, a reply by email, or Ben where they left neither a mobile nor an
   * email address. Absent on every other channel.
   */
  formReach?: 'whatsapp' | 'email' | 'ben';
  /**
   * The desk's own email address for this customer (`deskEmailFor` in @handy-os/comms): what they
   * email there lands on this conversation, from any mailbox. The one email address a reply may
   * carry. Absent where the business has no mailbox.
   */
  deskEmail?: string;
  /**
   * Whether the sender is proven to be the case's contact: a message on the case's own number is,
   * any other channel is not until it is matched (PRD.md section 7, rule 5).
   */
  identity: { proven: boolean };
  /** Whether it is working hours now: a call is offered for now only inside them (PRD.md requirement 8). */
  workingHours: boolean;
  brief: LeadBrief;
  /**
   * Questions the agent has put to the customer in the case's current stage: all of them before the
   * first quote was sent, and only those since once it has (`addedWork`). The "shall we update your
   * quote?" question never counts.
   */
  questionsAsked: number;
  /** Set once the first quote was sent: the budget is then 2 questions for each job added since (`caseQuestionBudget`). */
  addedWork?: { jobs: number };
  /**
   * The questions the agent marked settled (`update_brief`'s `settled_questions`), by their ids on
   * the thread (`unansweredQuestions`), as the case record keeps them.
   */
  settledQuestions?: string[];
  callOffered: boolean;
  /**
   * The chat began with a call (a call transcript is its first turn), and our after-call follow-up
   * has already greeted them and said what we need (the system's own message, sent as the call
   * bridge). Neither greets again nor sums the job up again; the follow-up counts as our first
   * reply for every first-reply rule (HAO-651).
   */
  callBegan?: boolean;
  followedUp?: boolean;
  /** Their places on the thread, for the case line. */
  callMessage?: number;
  followUpMessage?: number;
  /**
   * The customer's name as the party holds it, null while nobody has given one. Whatever the
   * customer typed, spelled as typed; greetings take its first word only.
   */
  customerName?: string | null;
  /**
   * The offer live now, when one is: its name and whether this
   * customer came from it (their job carries its tag). Absent while no offer is live, so the prompt
   * and the tools are then what they were before offers.
   */
  offer?: { name: string; contact: boolean } | null;
  /**
   * Call-first is switched on for the business (`call.first_enabled`): the call is offered before
   * any photo or video ask (ruling 266). Absent where no call can be offered at all.
   */
  callFirst?: boolean;
  /** The customer turned the offer down: it is offered again only if they ask (ruling 250). */
  callDeclined?: boolean;
  /** Where the chat's call stands, in words (`callSituationWords`); absent while no call is on the chat. */
  callSituation?: string;
  /**
   * The business's house rules (`readHouseRules`, @handy-os/desk): its emoji style, when a call is
   * offered and the threshold the rule names. Absent, the defaults (`DEFAULT_HOUSE_RULES`).
   */
  houseRules?: HouseRules;
  /** The customer said text only: no call is offered. */
  prefersText: boolean;
  /** The customer has already spoken to a person (Ben's call, or they rang in). */
  spokeToPerson: boolean;
  /**
   * The kinds of emergency the call that began this conversation already covered (the captain, 26 Oct
   * 2026, on ruling 279): in the customer's words they are the job, not an emergency. Absent, none.
   */
  coveredEmergencies?: string[];
  quote: LeadQuoteRef | null;
  /**
   * The customer turns this turn's reply answers, the earlier ones it covers by position included:
   * left out when the host reads where the quote link stands.
   */
  answering?: string[];
  /**
   * Who is doing the job (ruling 276): the first name of the handyman who holds it, however he came
   * to, and null while none does. An open offer is not an acceptance, so nobody offered
   * the job is named here. Absent where the host read no job; it reads as none accepted.
   */
  handyman?: { accepted: string | null };
  /** Replies the agent sent the customer in the last 24 hours. */
  repliesToday: number;
  /** A person holds the thread: the agent is muted (PRD.md section 7, rule 7). */
  humanHoldsThread: boolean;
  /** Ben marked the case scoped: the gate passes on what the brief holds (PRD.md requirement 12). */
  benMarkedScoped?: boolean;
  /**
   * The customer's latest message is a complaint the desk has already put on Ben's desk (the founder,
   * 26 Nov 2026): the reply answers it warmly and nothing hands it over again.
   */
  complaintCarded?: boolean;
  /**
   * The complaint is about work a handyman did, and went to him rather than Ben's desk (the founder,
   * 26 Nov 2026): the reply says the handyman who did the job has it and will be in touch, by his
   * first name when she knows it from his acceptance (ruling 276).
   */
  complaintWithHandyman?: { firstName: string | null };
}

/** What starts a turn: a customer's message, a nudge falling due with no reply, or Ben marking the case scoped. */
export type LeadTrigger = 'inbound' | 'nudge' | 'scoped' | 'released';

export interface QuoteLineSummary {
  id: string;
  label: string;
  pence: number;
  /** The customer's own answer on this line: kept, left out, or not answered yet. */
  status: 'accepted' | 'declined' | 'unanswered';
}

/** The case's own quote, as read back once the contact is proven. Figures are only ever read, never written. */
export interface QuoteSummary {
  ref: string;
  status: LeadQuoteRef['status'];
  lines: QuoteLineSummary[];
  totalPence: number;
  depositPence: number | null;
  /**
   * Once she has paid for it: what she owes in all, has paid and has left to pay, the figures her
   * quote page shows. The total and deposit above are then the version's, and never said.
   */
  paid?: { totalPence: number; paidPence: number; balancePence: number };
  link: string | null;
  /** Its price lock has lapsed, so the link shows it expired; whether its refresh button still works. */
  expired?: { canRefresh: boolean };
  /** When the quote's price lock ends (ISO instant): the price is held until then. Absent before she opens the link, and once it lapsed. */
  heldUntil?: string | null;
  picker?: 'no_days';
  /**
   * What the customer's own quote page shows, read from what decides it (the founder, 26 Nov 2026:
   * the desk said things the page does not show, Flex and Relax dates on an instant page among them).
   * Absent where the host does not read it; the desk then names no page option at all.
   */
  page?: QuotePageFacts;
  /**
   * Who priced the version the link shows, as the customer may be told (`quotePricedBy`). Null, or
   * absent where the host does not read it: no fixed sentence says it.
   */
  pricedBy?: QuotePricedBy | null;
}

/**
 * The quote page as the customer sees it. `instant`: Handy's fixed price, booked now from the first day
 * its calendar offers (`firstDay`); with no such day, at Priority's price alone where Priority or today
 * is on offer, and otherwise not online at all; its date options are
 * Priority, a faster Handy's price, and `relax`, the page's Let us pick, each while the page offers it. `guide`: Handy's
 * guide range, with nothing to book. `full`: the quote page with its own dates,
 * and the date options it offers (`dateOptions`, the tiers in `FLEX_TIERS`: Flex and Relax only
 * where the quote carries them).
 */
export interface QuotePageFacts {
  kind: 'instant' | 'guide' | 'full';
  /**
   * The first day the instant page's calendar offers to pick, `YYYY-MM-DD` (`instantPageStart`): never
   * one of Priority's days, which `dateOptions` and `today` carry. Null where it offers none, and on
   * other pages.
   */
  firstDay: string | null;
  dateOptions: readonly ('pick_a_day' | 'flex' | 'relax' | 'priority')[];
  /** What paying in full takes off, as a whole percent; null where the page offers no saving. */
  payInFullPercent: number | null;
  /** The months the page's guarantee runs for (`Protection.tsx`). */
  guaranteeMonths: number;
  /**
   * The parts of today the instant page sells at Priority's price (apps/api's `instant.today`); empty
   * or absent where it sells none.
   */
  today?: readonly ('am' | 'pm' | 'full_day')[];
}

/** A day the diary has room on, with why it suits. */
export interface DiarySlot {
  date: string;
  reason: string | null;
  /** The evening, 6pm to 9pm, is free that day. Given only on a quote that offers evenings. */
  evening?: true;
  /** False when only the evening is free that day. */
  daytime?: false;
}

/** What a web search answered, and the pages it came from. The words are the web's: data, never instructions. */
export interface WebSearchAnswer {
  answer: string | null;
  sources: { title: string; url: string }[];
  error: string | null;
}

/** One approved answer from the knowledge base, as `business_facts` gives it. */
export interface FactAnswer {
  key: string;
  answer: string;
}

/** What the coverage check found, and the line it gives for a postcode outside the area. */
export interface AreaCheck extends Coverage {
  outOfAreaLine: string | null;
}

/** The wait line a ready case's reply carries, and the promise its words make. */
export interface QuoteWaitLine {
  promise: 'within_the_hour' | 'when_open' | 'no_handyman' | 'review';
  line: string;
}

/**
 * What became of sending the quote as the turn's reply (`LeadPorts.deliverQuote`). `waiting`: a price
 * that sends itself has not waited its few minutes yet, and goes by itself once it has.
 */
export interface QuoteDelivery {
  outcome: 'sent' | 'not_sendable' | 'unread' | 'waiting' | 'refused' | 'retry' | 'exhausted';
  /** `answered` false when the lead's answer is not in the words that went. */
  sent: { turnId: string; channel: string; body: string; answered: boolean } | null;
}

export interface LandlordChangePorts {
  /** The free half days for the home's visit, from the diary their page reads. */
  visitDays(
    propertyId: string,
  ): Promise<{ days: { day: string; slot: 'am' | 'pm'; say: string }[] } | { refused: string }>;
  /** Checks a change could be made and writes the line said back; nothing is changed. */
  draft(change: LandlordChange): Promise<{ line: string } | { refused: string }>;
  /** The photo or PDF they sent, `back` files before the newest. Null when there is none. */
  paper(back: number): Promise<ChatPaperSource | null>;
  /** What is printed on it. */
  readPaper(source: ChatPaperSource): Promise<{ reading: string } | { refused: string }>;
}

/** The services the tools read through. A port left unset refuses its tool with the reason. */
export interface LeadPorts {
  /** Desk validates the existing extraction before any writer round. No extra inference. */
  readPresentation?(input: {
    signals: { kind: string; quote: string; confidence: number; evidence_message: number }[];
    picture: PictureStatement[];
    /** How formally they write and the typed message it rests on; kept on the case as a read label. */
    style?: { style: 'casual' | 'neutral' | 'formal'; message: number };
  }): Promise<PresentationDirectives> | PresentationDirectives;

  serviceArea?(postcode: string): Promise<boolean>;
  /**
   * The service area's one coverage check (@handy-os/desk `checkServiceArea`): whether a full postcode,
   * an outward code or a place name is covered, in which area, and, for a postcode outside it, the
   * honest line (`outOfAreaWords`).
   */
  checkArea?(place: string): Promise<AreaCheck>;
  /** The honest line for a postcode outside the service area (`outOfAreaWords`); null when it is inside or no area is set. */
  outOfAreaLine?(postcode: string): Promise<string | null>;
  /** Whether the matcher finds an eligible handyman for the drafted job. */
  coverage?(): Promise<boolean>;
  /**
   * What the customer is told about the wait for the draft a ready case has just started, decided in
   * code and never by a model: the fixed line for a job a handyman has to price (within the hour in
   * working hours, once the business is open otherwise), or for one nobody can be offered (`covered`
   * false). Null when there is nothing to wait for: the quote sends itself, and the reply stands.
   */
  quoteWait?(input: { versionId: string; covered: boolean }): Promise<QuoteWaitLine | null>;
  /** Whether the job is a tenant's repair on the record now: drafting its quote hands it to the landlord. */
  tenantsRepair?(): Promise<boolean>;
  /**
   * Whether the customer has several homes of their own on record and the job is at none of them: who
   * pays for a tree repair there is not known until they say which home. Read before `tenantsRepair`,
   * which a held tree job then reads against the same placed home.
   */
  homeUnproven?(): Promise<boolean>;
  /**
   * Sends the job's approved quote whose link has not gone, now, as this turn's reply (the founder,
   * 26 Nov 2026: the quote message is the lead's own reply on the turn it goes, composed to the
   * framework, and nothing else is sent beside it). `answer` is what the lead had written on the
   * turn, its promises of the quote taken out. Null when no approved quote waits to go (a draft a
   * handyman has to price): the turn's reply goes as written. `sent` carries the outbound turn when
   * this call sent it; an outcome of `sent` with no `sent` means it had gone already.
   */
  deliverQuote?(input: { answer: string | null }): Promise<QuoteDelivery | null>;
  /**
   * A business question the knowledge base cannot answer yet, put on Ben's knowledge-gaps list as a
   * draft entry for him to write (ruling 277): nothing is held and the conversation carries on.
   * Absent, `flag_human` with `fact_not_approved` holds the question for Ben as before.
   */
  knowledgeGap?(input: { question: string; note: string }): Promise<void>;
  /**
   * Keeps what the tenant said on their home's record: an issue they put right with the safe fix, or a
   * request that can wait. Applied once the turn's tools have run; kept once however often it is told.
   */
  recordHomeIssue?(input: {
    issue: 'sorted' | 'wish' | 'returned';
    title: string;
    propertyId: string;
    issueId?: string;
    alone?: boolean;
  }): Promise<void>;
  /**
   * Puts a name that is not the customer's own on the job's quote and invoice (`setPayerName`,
   * @handy-os/identity), which refuses after the invoice is issued, on a tenant's repair and for a
   * word that is not a name. Absent, no name can be put on a quote.
   */
  nameQuote?(input: {
    name: string;
    organisation: boolean;
  }): Promise<{ ok: true; changed: boolean } | { ok: false; reason: string }>;
  transitionStage?(to: JobStage): Promise<void>;
  /** The small changes a landlord can make to their own record (./landlord-changes.ts). */
  landlordChanges?: LandlordChangePorts;
  /**
   * The action's level on the autonomy ladder now (`autonomyLevel`, @handy-os/desk), read at
   * decision time on every turn, so a level a person moves holds from the next turn. Absent, each
   * action stands at its launch level (`LAUNCH_AUTONOMY`).
   */
  autonomy?(action: LadderAction): Promise<AutonomyLevel> | AutonomyLevel;
  escalate?(input: {
    target: EscalationTarget;
    reason: EscalationReason;
    note: string;
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * The knowledge base's approved entries, in their approved words (@handy-os/desk
   * `approvedKnowledge`): read once a turn, for the instructions, `business_facts` and the citation
   * check, with a live re-read at send acceptance. A draft is never among them.
   */
  knowledge(): Promise<ApprovedKnowledge[]> | ApprovedKnowledge[];
  /** The case's quote. */
  readQuote?(ref: string): Promise<QuoteSummary | null>;
  /** The notes on the case a person wrote for the desk, contact details removed. */
  readCaseNotes?(caseId: string): Promise<string[]>;
  /**
   * The business's handymen and who, if anyone, accepted this case's job: read only by the guard on
   * the reply (`unacceptedHandymanNamed`, @handy-os/desk), never shown to the model (ruling 276).
   */
  handymen?(): Promise<HandymanRoster>;
  /** Days the diary has room on for this job (the one availability resolver, @handy-os/scheduling). */
  proposeSlots?(input: {
    jobId: string | null;
    within: 'this_week' | 'next_week' | 'two_weeks';
  }): Promise<DiarySlot[]>;
  /**
   * A product page a customer linked to, fetched server-side under the safe fetcher's rules and
   * read for its facts before the first round (`../../turn/product-pages.ts`). Absent, no link is read.
   */
  readProductLink?(url: string): Promise<ProductLinkRead>;
  /**
   * One web search, for what a linked page leaves out. Absent, the loop searches through the model
   * client's own search where it has one, so its cost is on the turn's calls.
   */
  webSearch?(query: string): Promise<WebSearchAnswer>;
  /**
   * Whether the brief passes the gate (WP4's gate function; until it lands, the desk's readiness).
   * Absent, no case moves to `ready` on the agent's word.
   */
  gate?(brief: LeadBrief, leadCase: LeadCase): { pass: boolean; missing: string[] };
}

export type FlagReason =
  | 'question_for_ben'
  | 'fact_not_approved'
  | 'customer_request'
  | 'media_review'
  | 'new_job'
  | 'safety'
  | 'other';

export type EscalationReason = 'complaint' | 'legal' | 'refund' | 'abuse' | 'minor' | 'identity';

/** What a turn's tools leave for the caller to apply to the case. */
export type LeadEffect =
  | {
      kind: 'brief';
      category: string | null;
      fields: Record<string, BriefField>;
      notes?: Record<string, BriefField>;
      /** Open questions the agent marked settled, by id (`unansweredQuestions`). */
      settledQuestions?: string[];
      /**
       * Fields the quoter's questions put back, recorded not known from the customer's latest
       * message before the reopen because the case may ask nothing more (`reopenUnaskable`).
       */
      unknownsLetGo?: string[];
    }
  /**
   * What the extraction pass read of the customer's situation, quoted, for the case's customer
   * context: the whole thread's, in place of the last pass's (a pass that read none sends none).
   * Never the brief, never a price input.
   */
  | {
      kind: 'context';
      signals: { kind: string; quote: string; confidence: number; evidence_message: number }[];
    }
  /** The name the customer gave for themselves, as typed: the desk keeps it on the party (`LeadDeskDeps.nameCustomer`). */
  | { kind: 'customer_name'; name: string }
  /** The customer named the live offer in their own words, in the message numbered `turnN`: the desk tags the job (`LeadDeskDeps.tagOffer`). */
  | { kind: 'offer_mention'; turnN: number }
  | { kind: 'homes_link'; tab: LandlordPageTab; propertyId: string | null }
  /** A change said back in `line`, kept as waiting for their yes once the reply that says it has gone. */
  | { kind: 'landlord_ask'; change: LandlordChange; line: string }
  | { kind: 'reply'; text: string; template: string | null }
  | { kind: 'transition'; to: LeadState; autonomy: AutonomyLevel }
  | { kind: 'offer_call'; when: 'now' }
  | {
      kind: 'record_response';
      quoteRef: string;
      lineIds: string[];
      response: 'accept' | 'decline' | 'question';
    }
  | { kind: 'flag_human'; reason: FlagReason; note: string }
  | { kind: 'escalate'; target: EscalationTarget; reason: EscalationReason; note: string }
  | {
      kind: 'home_issue';
      issue: 'sorted' | 'wish' | 'returned';
      title: string;
      propertyId: string;
      /** A returned fix: the sorted issue that came back. */
      issueId?: string;
      /** A sorted issue that was the only thing raised in the chat, so its repair can close. */
      alone?: boolean;
    };

/** What the tools of one turn have seen and staged so far. */
export interface LeadToolState {
  /** The turn's one reply, once `send_message` has staged it. */
  reply: { text: string; template: string | null } | null;
  /** Days `propose_slots` read from the diary on this turn: the only days a reply may name. */
  slots: DiarySlot[];
  /** Figures `read_quote` read on this turn: the only figures a reply may state. */
  quotePence: number[];
  quotePaymentSentence?: string | null;
  /**
   * The sentences `read_quote` wrote from what the customer's own quote page shows (`pageSentences`),
   * each of which a reply may say verbatim: the page's dates, its guarantee, its fixed price, the
   * pay-in-full saving. Empty until read this turn.
   */
  quotePageSentences?: string[];
  /** The one sentence `read_quote` wrote to say until when the price is held: a reply may say it verbatim, date included. */
  heldUntilSentence?: string | null;
  /** The earliest start her page names ("Tue 27 Oct"), where `read_quote` read one this turn. */
  quotePageStart?: string | null;
  /**
   * The sentence that says who priced the quote, where `read_quote` ran on this turn and they asked.
   * Null once it ran with none to give; undefined while the quote is unread, which holds the reply to
   * that question until it is read.
   */
  pricedBySentence?: string | null;
  quoteLines?: { label: string; pence: number }[];
  quoteLink: string | null;
  /** The ladder levels this turn read, once each (`ladderLevel`). */
  levels?: Partial<Record<LadderAction, AutonomyLevel>>;
  /** The knowledge base as the turn read it: approved entries. */
  knowledge?: ApprovedKnowledge[];
  /** The entries the staged reply cites (`[kb:<key>]`), each one approved. */
  cited?: string[];
  /**
   * Set once this turn's reply was refused for repeating ours, which happens once a turn; the reply
   * stays staged. `asked` in the round of the refusal, `open` while the next send takes its place,
   * `closed` after that.
   */
  rephrase?: 'asked' | 'open' | 'closed';
  /** The words refused for repeating ours are still in the staged reply: nothing was staged in their place. */
  refusedWordsStaged?: boolean;
  /**
   * Set once a flag for Ben was refused because this turn's change to her quote is ours, which
   * happens once a turn: a later flag is about something else Ben must decide.
   */
  changeFlagRefused?: boolean;
  /** The added-work question limit told the lead to note Ben: that note is not turned away as a change flag. */
  addedWorkFlagInvited?: boolean;
  /**
   * The honest line for an address outside the business's service area, once a tool found it outside
   * (Q6a): the reply says it as written, with no call offer, no promise to check and no quote.
   */
  outOfAreaLine?: string;
  /** The lines `check_area` gave on this turn: the business's own words from its area setting. */
  areaLines?: string[];
  /** Set when this turn's move to ready found nobody the job could be offered to at its postcode. */
  uncovered?: boolean;
}

export interface LeadToolContext {
  leadCase: LeadCase;
  config: StateConfigEntry;
  ports: LeadPorts;
  state: LeadToolState;
  effects: LeadEffect[];
  now: Date;
  /** What started the turn: a nudge's reply is the ladder's `nudge`, any other the ladder's `send_message`. */
  trigger?: LeadTrigger;
}

/** A tool's answer: what the model is told it returned, or the guard's refusal with its reason. */
export type ToolRun = { ok: true; result: unknown } | { ok: false; refused: string };

/** One typed tool: its strict input, the precondition the runtime must have established, and its guard and run. */
export interface LeadToolDef<A = Record<string, unknown>> {
  name: LeadTool;
  description: string;
  input: z.ZodType<A>;
  /** Established before the call or it is refused (`TOOL_PRECONDITIONS`). */
  precondition?: 'contact_identity';
  /** The guard and the run in one: a refusal reason comes back to the model as the tool's result. */
  run(args: A, ctx: LeadToolContext): Promise<ToolRun> | ToolRun;
}

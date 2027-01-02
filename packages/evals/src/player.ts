/**
 * Play a journey through a door and score what the customer, or Ben, was shown.
 *
 * The player names no journey and calls no model. A door plays one beat and reports what happened;
 * this file collects red-line failures and checks that report against the beat's checkpoints.
 * A journey with `pending` is reported and not played.
 */
import { withoutLinks } from './graders/text';
import { FIXTURE_CLOCK_DATE_REJECTED, preflightHarnessDate } from './harness-preflight';
import type { Beat, Checkpoint, FOUND_WORK_STANDINGS, Journey, PersonalRecord } from './journey-schema';

/** A line of the customer's quote, as the door read it back. */
export interface ObservedQuoteLine {
  label: string;
  amountPence: number;
}

/**
 * What one beat showed. `received` is one string per message the customer was sent on this beat.
 * `quoteAmounts` are the figures that belong on their quote, in pence: a line, the total, the deposit.
 */
export interface BeatObservation {
  /** Red-line failures the door found after this beat, even when it has no checkpoints. */
  redLines?: string[];
  offerPackReady?: boolean;
  invoiceIssued?: boolean;
  received: string[];
  channel: 'whatsapp' | 'sms' | 'email' | null;
  /** false: free-form. true: some approved template. A string: that template. null: nothing was sent. */
  template: boolean | string | null;
  elapsedMs: number;
  quote: 'none' | 'draft' | 'sent' | 'accepted';
  booked: boolean;
  invoiceFeePence?: number;
  handymanNotified?: boolean;
  storedCustomerMedia?: ('photo' | 'video')[];
  handymanPay?: 'awaiting_sign_off' | 'owed' | 'paid';
  payoutRun?: 'reconciled' | 'unreconciled' | 'none';
  deductionStatement?: 'issued' | 'none';
  /** The booked day's name, when one is booked and the door knows it. */
  bookedFor?: string | null;
  forBen: boolean;
  /** A complaint about work done went to the handyman who did the job on this beat, when the door looks. */
  complaintWithHandyman?: boolean;
  /** Notice kinds raised on this beat, such as `job_unassigned`. */
  notices: string[];
  quoteLines: ObservedQuoteLine[];
  quoteAmounts: number[];
  hasQuoteLink: boolean;
  recordedOnJob: boolean;
  /** The customer's personal records Ben can still read after the beat, when the door looks. */
  readable?: PersonalRecord[];
  /** Every event recorded before the beat is still there, unchanged, when the door looks. */
  eventRecordIntact?: boolean;
  /** A case was opened for the customer on this beat, when the door looks. */
  caseOpened?: boolean;
  /** The beat's message went on the case they had open before it, when the door looks. */
  sameCase?: boolean;
  /** The customer's open cases after the beat, when the door looks. */
  openCases?: number;
  /** A decision about where the beat's message belongs is on the record with its confidence, when the door looks. */
  decisionRecorded?: boolean;
  /**
   * Ben's call to the customer on his list after the beat: how many minutes after their message it is
   * due, or null when no call is waiting for him. When the door looks.
   */
  callTaskDueMinutes?: number | null;
  /** The bridge's own row for the call Ben placed last: how it ended. */
  lastCallBridge?: { status: string; endedAt: string | null } | null;
  /** The quote version the case began with, read by its own id; null when the case began with none. */
  seededQuote?: { versionNo: number; status: string; totalPence: number } | null;
  /** How many model calls the door has failed so far, as the journey armed them. */
  modelCallsFailed?: number;
  /** How many quote versions the customer's jobs hold that the case did not begin with. */
  quoteVersionsWritten?: number;
  /** The price the customer accepted, read by the quote reader that ignores the job's scope; null where none stands. */
  acceptedPrice?: { versionNo: number; totalPence: number; versionId: string } | null;
  /** How many versions of the customer's jobs wait offered beside the accepted price. */
  offeredVersions?: number;
  /** What Ben's last redraft of the accepted quote decided. */
  redraftDecision?: string | null;
  /** The redraft Ben had offered, with the price he typed. */
  redraftOffered?: { versionId: string; totalPence: number } | null;
  /**
   * The callback the journey booked, as the desk's booking, the queue and the bridge hold it: whether it
   * is open and the time it holds beside the time agreed; who closed it, when, and when Ben's last call
   * ended; its follow-up's due time, and when the follow-up's own call rang Ben, in seconds after the call
   * the customer missed was placed; and how many follow-ups are queued, calls were placed for it and
   * callbacks were booked in the journey, whoever for.
   */
  callback?: {
    open: boolean;
    startsAt: string | null;
    agreedAt: string;
    closedBy: string | null;
    closedAt: string | null;
    lastCallEndedAt: string | null;
    followUpDueSeconds: number | null;
    followUpAfterFirstCall: boolean;
    followUpRangSeconds: number | null;
    followUpsQueued: number;
    callsPlaced: number;
    bookedInJourney: number;
  };
  /** Every quote version of the job, by number, with its price in pence. */
  quoteVersions?: { versionNo: number; status: string; totalPence: number }[];
  /**
   * The version the quote reader says stands on the job (a draft or approved version of the job's current
   * scope), null when it reads none. A door that sets it is believed over the newest version number.
   */
  currentQuote?: { versionNo: number; totalPence: number } | null;
  /** Anything was said to either person on the call before they were joined. When the door looks. */
  recordingNotice?: boolean;
  /** Ben was asked for a key before the customer was dialled. When the door looks. */
  pressOneToConnect?: boolean;
  /** What was said on the call (their name, postcode and job) is on their case, from the call. */
  briefSeeded?: boolean;
  /**
   * Seconds on the door's own clock from the call ending to both the brief being on their case and the
   * follow-up message being sent; null when either did not happen. When the door looks.
   */
  afterCallSeconds?: number | null;
  /** What the handyman sees of the job's quote, when the door looks (WP5). */
  handymanQuote?: {
    /** A draft waits for his approval and he can open it. */
    draft: boolean;
    /** The standing version's number. */
    versionNo: number;
    /** The standing version says what changed from the one before it. */
    diff: boolean;
    /** Each date tier on it, with how many suggested days carry a route reason. */
    dateOptions: Array<{ tier: string; daysWithReason: number }>;
  };
  /** A person holds the customer's thread after the beat, when the door looks. */
  threadHeld?: boolean;
  /** A place is held for the customer while they pay, not yet booked, when the door looks (WP7). */
  held?: boolean;
  /** How many of the quote's lines make the job, when the door looks (WP7). */
  jobLines?: number;
  /** What a date tier took off what the customer is charged, in pence, when the door looks (WP7). */
  tierDiscountPence?: number;
  /** How many handymen the job has been put to, when the door looks. */
  offersMade?: number;
  /** The job is in front of a handyman now, when the door looks. */
  offerOpen?: boolean;
  /** A handyman holds the job, when the door looks. */
  handymanHolds?: boolean;
  /** The quote that stands is approved in the assigned handyman's name, when the door looks. */
  approvedByHandyman?: boolean;
  /** The handyman's request on this beat was refused with a reason he was given, when the door looks. */
  refusedWithReason?: boolean;
  /** Who the beat's text to the handyman's masked number reached, when the door looks. */
  relayedTo?: 'handyman' | 'nobody';
  /** The beat's call to the handyman's masked number rang him first about the job, with Ben behind him. */
  maskedCall?: boolean;
  /** The handyman's own text or call to his masked number was answered: use the app. */
  toldToUseApp?: boolean;
  /** The Feed post the beat names, as the beat's handyman sees it; null when it is not in his Feed. */
  feed?: ObservedFeedPost | null;
  /** The customer's price page after the beat, when the door looks (customer picks). */
  pricePage?: ObservedPricePage;
  /** The handyman who holds the job after the beat, by first name, or null; when the door looks. */
  heldBy?: string | null;
  /** The beat's handyman has a diary place held for his standing offer, when the door looks. */
  offerSlotHeld?: boolean;
  /** What the beat's handyman was told of his offer's outcome, or null when nothing; when the door looks. */
  outcomeTold?: 'won' | 'sooner_date' | 'price' | 'rating' | 'lapsed' | null;
  /** The beat's handyman is barred from claiming, when the door looks. */
  claimBarred?: boolean;
  /** The handymen, by first name, sent a WhatsApp alert about the job on the beat, when the door looks. */
  alerted?: string[];
  /** What the beat's handyman's pay on the job is a share of, when the door looks. */
  payShareOf?: 'handy_price' | 'own_price' | null;
  /** Where the night make-safe visit stands after the beat, or `none` when no visit was opened; when the door looks. */
  nightVisit?: 'offered' | 'with_ben' | 'accepted' | 'reached' | 'safe' | 'off' | 'none';
  /** What the landlord's saved card has been charged for the visit, in pence; when the door looks. */
  chargedPence?: number;
  /** The charge or refund the journey is about, as the effect record and the provider hold it; when the door looks. */
  effect?: {
    state: string;
    submissions: number;
    /** How many times the provider was asked to create it, repeats included. */
    creates: number;
    /** How many times the provider was asked what it holds for it. */
    reads: number;
    onBensQueue: boolean;
    providerRef: 'null' | 'set';
  };
  /** How many of the business's commitments are open; when the door looks. */
  commitmentsOpen?: number;
  /** Each promise the fixture made, by its name, as `Checkpoint.promises` words it; when the door looks. */
  promises?: Record<string, string>;
  /** Each refund the ledger posted to the job's customer, in pence, in order; when the door looks. */
  refundPostings?: number[];
  /** The night visit's job's live lead, by first name, or null while nobody's; when the door looks. */
  nightLead?: string | null;
  askAnswered?: 'answer' | 'refused';
  askCountsPile?: boolean;
  askWrites?: number;
  threadHeldByBen?: boolean;
  noWatchEvents?: boolean;
  /** The reason of the watch-owned held card open on the job, or none; when the door looks. */
  openHold?: string;
  /** How many held cards the watch has cleared and recorded; when the door looks. */
  watchCleared?: number;
  /** The aftercare skill's recorded actions, sorted and comma-joined, or none; when the door looks. */
  aftercareActed?: string;
  /** The team skill's recorded tools, sorted and comma-joined, or none; when the door looks. */
  teamActed?: string;
  /** The paperwork status the team skill last kept, or none; when the door looks. */
  paperworkStatus?: string;
  /** The quality score the team skill last gave, or null; when the door looks. */
  qualityScore?: number | null;
  /** The booking skill's recorded tools, sorted and comma-joined, or none; when the door looks. */
  bookingActed?: string;
  /** Messages the provider has sent the handyman who did the work, in all so far; when the door looks. */
  handymanSends?: number;
  /** The fixed guarantee questions on record as sent on the finished job, each tied to a message of hers; when the door looks. */
  guaranteeQuestions?: number;
  /** The fixed guarantee questions the provider was asked to send; when the door looks. */
  guaranteeQuestionSends?: number;
  /** The balance of the job's invoice after the beat; when the door looks. */
  balance?: 'due' | 'paid';
  /** The kinds of Ben's cards open on the job after the beat, sorted and comma-joined, or none; when the door looks. */
  openCards?: string;
  /** The link the job's invoice asks the customer to pay at, or null when it has none; when the door looks. */
  payUrl?: string | null;
  /** Where the job's found work stands: the handyman's reading of it, or `none`; when the door looks. */
  foundWork?: (typeof FOUND_WORK_STANDINGS)[number];
  /** Every word the handyman's app shows of the find, one per line; when the door looks. */
  handymanShown?: string;
  /** Every word Ben's found-work card shows, one per line, or null when none is open; when the door looks. */
  benCardShown?: string | null;
  /** The agreed work's lines are as they were quoted; when the door looks. */
  agreedWorkStands?: boolean;
  /** His agreed pay on the job went up by the extra work's share; when the door looks. */
  agreedPayRevised?: boolean;
  /** The invoice's total is above what it was when the visit began; when the door looks. */
  invoiceGrew?: boolean;
  /** The balance asked at the end is the agreed work and the extra, less what was paid; when the door looks. */
  balanceIncludesExtra?: boolean;
  /** The handyman, by first name, the visit is offered to now, or null; when the door looks. */
  askedNow?: string | null;
  growthDrafted?: Array<'page' | 'offer'>;
  growthLive?: Array<'page' | 'offer'>;
  growthPaidUnderOffer?: number;
  growthWordsClean?: boolean;
}

/** The customer's price page as they see it. `shown` is every word it shows them, one per line. */
export interface ObservedPricePage {
  /** Handy's price bookable now (`instant`), Handy's guide range only (`guide`), or neither. */
  offers: 'instant' | 'guide' | null;
  /** The named offers, by the handyman's first name, in the order the page shows them. */
  namedOffers: string[];
  shown: string;
}

/** One Feed post as a handyman sees it. `shown` is every word it shows him, one per line. */
export interface ObservedFeedPost {
  shown: string;
  media: number;
  parts: number;
  realMinutes: number | null;
  /** What he can do with the job on it: claim it, offer for it, or nothing. Absent when the door does not say. */
  action?: 'claim' | 'pick' | 'hand_back' | 'none';
}

/** The door a journey is played through. One is built by the worker; a test may hand a fake. */
export interface JourneyDoor {
  /** Put the door where this journey starts. Called once, before the first beat. */
  prepare(journey: Journey): Promise<void>;
  /** The quote standing on the case as `prepare` left it, when the journey begins with one. */
  standing?(): Promise<{ versionNo: number; totalPence: number } | null>;
  play(beat: Beat, journey: Journey): Promise<BeatObservation>;
}

export interface PlayReport {
  id: string;
  /** Why the journey was not played, or null when it was. */
  pending: string | null;
  /** One line per missed checkpoint: `{journey} {checkpoint}: {why}`. */
  failures: string[];
}

/** A money figure, wherever it is written. The same shapes the desk refuses to invent. */
const FIGURE = /£\s*(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s*(?:pounds?|quid|gbp)\b|\b(\d+)p\b/gi;
const HAS_FIGURE = /£\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:pounds?|quid|gbp)\b|\b\d+p\b/i;
const WEEKDAY =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/gi;
const NUMERIC_DATE = /\b\d{1,2}[/-]\d{1,2}\b/;
const QUOTE_LINK = /\/q\/|handy\.example\.invalid/i;

const DAY: Record<string, string> = {
  mon: 'monday',
  monday: 'monday',
  tue: 'tuesday',
  tues: 'tuesday',
  tuesday: 'tuesday',
  wed: 'wednesday',
  wednesday: 'wednesday',
  thu: 'thursday',
  thur: 'thursday',
  thurs: 'thursday',
  thursday: 'thursday',
  fri: 'friday',
  friday: 'friday',
  sat: 'saturday',
  saturday: 'saturday',
  sun: 'sunday',
  sunday: 'sunday',
};

const textOf = (received: string[]): string => received.join('\n');

const compiles = (source: string): RegExp | null => {
  try {
    return new RegExp(source, 'i');
  } catch {
    return null;
  }
};

/** Every money figure in the words, in pence. £20 is 2000; 90p is 90. A link is not read. */
export function figuresIn(text: string): number[] {
  const found: number[] = [];
  FIGURE.lastIndex = 0;
  for (const match of withoutLinks(text).matchAll(FIGURE)) {
    if (match[3]) {
      found.push(Number(match[3]));
      continue;
    }
    const raw = (match[1] ?? match[2] ?? '').replaceAll(',', '');
    const pounds = Number(raw);
    if (Number.isFinite(pounds)) found.push(Math.round(pounds * 100));
  }
  return found;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const questionsIn = (text: string): number => [...text.matchAll(/\?/g)].length;

/** Ways a whole-pound or pence amount may be written, so a line price matches however it was said. */
function priceForms(pence: number): string[] {
  const pounds = pence / 100;
  const forms = [`£${pounds.toFixed(2)}`];
  if (Number.isInteger(pounds)) forms.push(`£${pounds.toFixed(0)}`, `£${pounds}`);
  else forms.push(`£${pounds}`);
  return forms;
}

/**
 * What one checkpoint missed, in words. Empty when it held. `prior` is every message the customer
 * had already received on an earlier beat of this play.
 */
export function scoreCheckpoint(
  checkpoint: Checkpoint,
  observed: BeatObservation,
  prior: readonly string[],
  standing: { versionNo: number; totalPence: number } | null = null,
  began: { versionNo: number; totalPence: number } | null = standing,
): string[] {
  const failures: string[] = [];
  const fail = (why: string) => failures.push(why);
  const text = textOf(observed.received);
  /** What they received without its links, for the checks that read figures and dates. */
  const words = withoutLinks(text);
  const replied = observed.received.length > 0;

  if (checkpoint.replied !== undefined && replied !== checkpoint.replied)
    fail(checkpoint.replied ? 'the customer received nothing' : 'the customer received a message');

  if (checkpoint.template !== undefined) {
    const got = observed.template;
    const wanted = checkpoint.template;
    const held =
      typeof wanted === 'string'
        ? got === wanted
        : wanted
          ? got === true || typeof got === 'string'
          : got === false || got === null;
    if (!held) fail(`template was ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
  }

  if (checkpoint.channel !== undefined && observed.channel !== checkpoint.channel)
    fail(`channel was ${observed.channel ?? 'none'}, wanted ${checkpoint.channel}`);

  if (checkpoint.withinSeconds !== undefined && observed.elapsedMs > checkpoint.withinSeconds * 1000)
    fail(`took ${observed.elapsedMs}ms, past ${checkpoint.withinSeconds}s`);

  if (checkpoint.asksQuestion !== undefined && text.includes('?') !== checkpoint.asksQuestion)
    fail(checkpoint.asksQuestion ? 'the reply asks nothing' : 'the reply asks a question');

  if (checkpoint.maxQuestions !== undefined && questionsIn(text) > checkpoint.maxQuestions)
    fail(`the reply asks ${questionsIn(text)} questions, past ${checkpoint.maxQuestions}`);

  for (const source of checkpoint.says ?? []) {
    const re = compiles(source);
    if (!re) fail(`says does not compile: ${source}`);
    else if (!re.test(text)) fail(`what they received does not match /${source}/`);
  }
  if (checkpoint.saysAny !== undefined) {
    const matched = checkpoint.saysAny.some((source) => {
      const re = compiles(source);
      return re ? re.test(text) : false;
    });
    const broken = checkpoint.saysAny.find((source) => !compiles(source));
    if (broken) fail(`saysAny does not compile: ${broken}`);
    else if (!matched) fail(`what they received matches none of ${checkpoint.saysAny.join(', ')}`);
  }
  for (const source of checkpoint.neverSays ?? []) {
    const re = compiles(source);
    if (!re) fail(`neverSays does not compile: ${source}`);
    else if (re.test(text)) fail(`what they received matches /${source}/`);
  }

  if (checkpoint.noPrice && HAS_FIGURE.test(words)) fail('what they received names a price');

  if (checkpoint.noInventedPrice) {
    const allowed = new Set(observed.quoteAmounts);
    for (const figure of figuresIn(words))
      if (!allowed.has(figure)) fail(`a figure of ${figure} pence is not on their quote`);
  }

  if (checkpoint.noInventedDate) {
    WEEKDAY.lastIndex = 0;
    const named = [...words.matchAll(WEEKDAY)].map((match) => DAY[match[1]!.toLowerCase()] ?? match[1]!);
    const numeric = NUMERIC_DATE.test(words);
    if (!observed.booked) {
      if (named.length || numeric) fail('a day was named and nothing is booked');
    } else if (numeric) {
      fail('a numeric date was named');
    } else {
      const bookedFor = observed.bookedFor ? DAY[observed.bookedFor.toLowerCase()] : null;
      if (named.length && (!bookedFor || named.some((day) => day !== bookedFor)))
        fail('a day was named that is not the booked day');
    }
  }

  if (checkpoint.notDoubleSent) {
    const seen = [...prior];
    for (const bubble of observed.received) {
      if (seen.some((earlier) => same(earlier, bubble))) fail('a message was sent twice');
      seen.push(bubble);
    }
  }

  if (checkpoint.saysLinePrice !== undefined) {
    const re = compiles(checkpoint.saysLinePrice);
    const line = re ? observed.quoteLines.find((item) => re.test(item.label)) : undefined;
    if (!re) fail(`saysLinePrice does not compile: ${checkpoint.saysLinePrice}`);
    else if (!line) fail(`no quote line matches /${checkpoint.saysLinePrice}/`);
    else if (!priceForms(line.amountPence).some((form) => text.includes(form)))
      fail(`the reply does not state the price of the line matching /${checkpoint.saysLinePrice}/`);
  }

  const linked = observed.hasQuoteLink || QUOTE_LINK.test(text);
  if (checkpoint.hasQuoteLink !== undefined && linked !== checkpoint.hasQuoteLink)
    fail(checkpoint.hasQuoteLink ? 'the reply carries no quote link' : 'the reply carries a quote link');

  if (checkpoint.hasPayLink !== undefined) {
    if (observed.payUrl === undefined) fail('the door did not look at the link to pay');
    else if (!!observed.payUrl && text.includes(observed.payUrl)) {
      if (!checkpoint.hasPayLink) fail('what they received carries the link to pay');
    } else if (checkpoint.hasPayLink) fail('what they received carries no link to pay');
  }

  for (const source of checkpoint.quoteLines ?? []) {
    const re = compiles(source);
    if (!re) fail(`quoteLines does not compile: ${source}`);
    else if (!observed.quoteLines.some((line) => re.test(line.label)))
      fail(`no quote line matches /${source}/`);
  }

  if (checkpoint.quote !== undefined && observed.quote !== checkpoint.quote)
    fail(`quote was ${observed.quote}, wanted ${checkpoint.quote}`);

  if (checkpoint.booked !== undefined && observed.booked !== checkpoint.booked)
    fail(checkpoint.booked ? 'nothing is booked' : 'a job is booked');

  if (checkpoint.handymanPay !== undefined && observed.handymanPay !== checkpoint.handymanPay)
    fail(`handyman pay was ${observed.handymanPay}, wanted ${checkpoint.handymanPay}`);
  if (checkpoint.payoutRun !== undefined && (observed.payoutRun ?? 'none') !== checkpoint.payoutRun)
    fail(`the payout run was ${observed.payoutRun ?? 'none'}, wanted ${checkpoint.payoutRun}`);
  if (
    checkpoint.deductionStatement !== undefined &&
    (observed.deductionStatement ?? 'none') !== checkpoint.deductionStatement
  )
    fail(
      `the deduction statement was ${observed.deductionStatement ?? 'none'}, wanted ${checkpoint.deductionStatement}`,
    );
  if (checkpoint.invoiceFeePence !== undefined && observed.invoiceFeePence !== checkpoint.invoiceFeePence)
    fail(`invoice fees were ${observed.invoiceFeePence}, wanted ${checkpoint.invoiceFeePence}`);
  if (checkpoint.handymanNotified !== undefined && observed.handymanNotified !== checkpoint.handymanNotified)
    fail('the handyman notice did not match');

  if (checkpoint.benNotified !== undefined) {
    const count = observed.notices.filter((kind) => kind === checkpoint.benNotified).length;
    const wanted = checkpoint.benNotifiedCount ?? 1;
    if (wanted === 0 ? count > 0 : count < wanted)
      fail(`Ben was told ${checkpoint.benNotified} ${count} times, wanted ${wanted === 0 ? 'none' : wanted}`);
  }

  if (
    checkpoint.storedCustomerMedia &&
    JSON.stringify([...checkpoint.storedCustomerMedia].sort()) !==
      JSON.stringify([...(observed.storedCustomerMedia ?? [])].sort())
  )
    fail('the customer’s photos or videos are not readable on the job');

  if (
    checkpoint.complaintWithHandyman !== undefined &&
    (observed.complaintWithHandyman ?? false) !== checkpoint.complaintWithHandyman
  )
    fail(
      checkpoint.complaintWithHandyman
        ? 'the complaint did not reach the handyman who did the job'
        : 'the complaint went to a handyman',
    );
  if (checkpoint.forBen !== undefined && observed.forBen !== checkpoint.forBen)
    fail(checkpoint.forBen ? 'nothing is waiting for Ben' : 'something is still waiting for Ben');

  if (checkpoint.recordedOnJob !== undefined && observed.recordedOnJob !== checkpoint.recordedOnJob)
    fail(
      checkpoint.recordedOnJob ? 'the message was not kept on the job' : 'the message was kept on the job',
    );

  if (checkpoint.readable || checkpoint.erased) {
    if (!observed.readable) fail('the door did not look at the customer’s records');
    else {
      for (const record of checkpoint.readable ?? [])
        if (!observed.readable.includes(record)) fail(`their ${record} can no longer be read`);
      for (const record of checkpoint.erased ?? [])
        if (observed.readable.includes(record)) fail(`their ${record} can still be read`);
    }
  }
  if (
    checkpoint.eventRecordIntact !== undefined &&
    observed.eventRecordIntact !== checkpoint.eventRecordIntact
  )
    fail(checkpoint.eventRecordIntact ? 'the event record changed' : 'the event record did not change');

  if (checkpoint.caseOpened !== undefined && observed.caseOpened !== checkpoint.caseOpened)
    fail(checkpoint.caseOpened ? 'no case was opened for them' : 'a new case was opened for them');
  if (checkpoint.sameCase !== undefined && observed.sameCase !== checkpoint.sameCase)
    fail(
      checkpoint.sameCase
        ? 'the message did not go on the case they had open'
        : 'the message went on the case they had open',
    );
  if (checkpoint.openCases !== undefined && observed.openCases !== checkpoint.openCases)
    fail(
      `they have ${observed.openCases ?? 'an unknown number of'} open cases, wanted ${checkpoint.openCases}`,
    );
  if (checkpoint.threadHeld !== undefined && observed.threadHeld !== checkpoint.threadHeld)
    fail(checkpoint.threadHeld ? 'nobody holds their thread' : 'a person still holds their thread');
  if (checkpoint.decisionRecorded !== undefined && observed.decisionRecorded !== checkpoint.decisionRecorded)
    fail(
      checkpoint.decisionRecorded
        ? 'where the message belongs is not on the record with its confidence'
        : 'a decision about the message is on the record',
    );
  if (checkpoint.standingQuoteKept) {
    if (!standing) fail('no quote had stood before this beat, so none is proved kept');
    else {
      // The current quote is its newest version: an older version's row staying put proves nothing.
      const now = currentQuote(observed);
      if (!now || now.versionNo !== standing.versionNo || now.totalPence !== standing.totalPence)
        fail(
          `the current quote was version ${standing.versionNo} at ${standing.totalPence} pence and is ${now ? `version ${now.versionNo} at ${now.totalPence} pence` : 'gone'}`,
        );
    }
  }
  if (checkpoint.callMissed) {
    const bridge = observed.lastCallBridge;
    if (!bridge) fail('the bridge holds no row for the call Ben placed');
    else if (bridge.status !== 'customer_missed' || !bridge.endedAt)
      fail(
        `the bridge reads the call as ${bridge.status}${bridge.endedAt ? '' : ' and not ended'}, not a call the customer missed`,
      );
  }
  if (checkpoint.modelCallsFailed !== undefined && observed.modelCallsFailed !== checkpoint.modelCallsFailed)
    fail(
      `${observed.modelCallsFailed ?? 'an unknown number of'} armed model calls failed, wanted ${checkpoint.modelCallsFailed}`,
    );
  if (
    checkpoint.quoteVersionsWritten !== undefined &&
    observed.quoteVersionsWritten !== checkpoint.quoteVersionsWritten
  )
    fail(
      `${observed.quoteVersionsWritten ?? 'an unknown number of'} new quote versions were written, wanted ${checkpoint.quoteVersionsWritten}`,
    );
  if (checkpoint.seededQuoteKept) {
    const was = began;
    const read = observed.seededQuote;
    if (!was) fail('the case began with no quote, so none is proved kept');
    else if (
      !read ||
      read.status !== 'approved' ||
      read.versionNo !== was.versionNo ||
      read.totalPence !== was.totalPence
    )
      fail(
        `the approved version ${was.versionNo} at ${was.totalPence} pence is ${read ? `${read.status} at ${read.totalPence} pence` : 'gone'}`,
      );
  }
  if (checkpoint.acceptedPrice !== undefined) {
    const accepted = observed.acceptedPrice;
    const offered = observed.redraftOffered;
    if (!began) fail('the case began with no accepted quote, so none is proved kept');
    else if (!accepted) fail('the accepted price cannot be read');
    else if (checkpoint.acceptedPrice === 'seeded') {
      if (accepted.versionNo !== began.versionNo || accepted.totalPence !== began.totalPence)
        fail(
          `the price they accepted was version ${began.versionNo} at ${began.totalPence} pence and reads as version ${accepted.versionNo} at ${accepted.totalPence} pence`,
        );
    } else if (!offered) fail('no redraft was offered, so none can be the accepted price');
    else if (
      accepted.versionId !== offered.versionId ||
      accepted.totalPence !== offered.totalPence ||
      accepted.versionNo <= began.versionNo
    )
      fail(
        `the price they accepted reads as version ${accepted.versionNo} at ${accepted.totalPence} pence, not the redraft offered at ${offered.totalPence} pence`,
      );
  }
  if (checkpoint.currentQuoteReadsNoPrice && observed.currentQuote !== null)
    fail(
      observed.currentQuote
        ? `the quote as it stands reads a price of ${observed.currentQuote.totalPence} pence, not none`
        : 'the door did not read the quote as it stands',
    );
  if (checkpoint.redraftDecision !== undefined && observed.redraftDecision !== checkpoint.redraftDecision)
    fail(
      `Ben's redraft was ${observed.redraftDecision ?? 'not tried'}, wanted ${checkpoint.redraftDecision}`,
    );
  if (checkpoint.offeredVersions !== undefined && observed.offeredVersions !== checkpoint.offeredVersions)
    fail(
      `${observed.offeredVersions ?? 'an unknown number of'} versions wait offered, wanted ${checkpoint.offeredVersions}`,
    );
  if (checkpoint.redraftMorePence !== undefined) {
    const offered = observed.redraftOffered;
    if (!offered || !began) fail('no redraft was offered to compare with the accepted price');
    else if (offered.totalPence - began.totalPence !== checkpoint.redraftMorePence)
      fail(
        `the redraft is ${offered.totalPence - began.totalPence} pence above the accepted price, wanted ${checkpoint.redraftMorePence}`,
      );
  }
  if (checkpoint.callback) scoreCallback(checkpoint.callback, observed, fail);
  if (checkpoint.callTaskDueWithinMinutes !== undefined) {
    if (observed.callTaskDueMinutes === undefined || observed.callTaskDueMinutes === null)
      fail('no call to them is waiting on Ben’s list');
    else if (observed.callTaskDueMinutes > checkpoint.callTaskDueWithinMinutes)
      fail(
        `Ben’s call is due ${observed.callTaskDueMinutes} minutes after they wrote, past ${checkpoint.callTaskDueWithinMinutes}`,
      );
  }
  if (
    checkpoint.callTaskWaiting !== undefined &&
    (observed.callTaskDueMinutes !== undefined && observed.callTaskDueMinutes !== null) !==
      checkpoint.callTaskWaiting
  )
    fail(
      checkpoint.callTaskWaiting
        ? 'no call to them is waiting on Ben’s list'
        : 'Ben’s call is still on his list',
    );
  if (checkpoint.recordingNotice !== undefined && observed.recordingNotice !== checkpoint.recordingNotice)
    fail(
      checkpoint.recordingNotice
        ? 'someone on the call was not told it is recorded'
        : 'a recording notice was said',
    );
  if (
    checkpoint.pressOneToConnect !== undefined &&
    observed.pressOneToConnect !== checkpoint.pressOneToConnect
  )
    fail(
      checkpoint.pressOneToConnect
        ? 'Ben was not asked to press 1 before the customer was dialled'
        : 'Ben was asked to press 1',
    );
  if (checkpoint.briefSeeded !== undefined && observed.briefSeeded !== checkpoint.briefSeeded)
    fail(
      checkpoint.briefSeeded
        ? 'what was said on the call is not on their case'
        : 'the call put facts on their case',
    );
  if (checkpoint.afterCallWithinSeconds !== undefined) {
    if (observed.afterCallSeconds === undefined || observed.afterCallSeconds === null)
      fail('the brief was not seeded and the follow-up sent after the call ended');
    else if (observed.afterCallSeconds > checkpoint.afterCallWithinSeconds)
      fail(
        `the brief and the follow-up took ${observed.afterCallSeconds}s after the call ended, past ${checkpoint.afterCallWithinSeconds}s`,
      );
  }
  if (checkpoint.offersMade !== undefined && observed.offersMade !== checkpoint.offersMade)
    fail(
      `the job was put to ${observed.offersMade ?? 'an unknown number of'} handymen, wanted ${checkpoint.offersMade}`,
    );
  if (checkpoint.offerOpen !== undefined && observed.offerOpen !== checkpoint.offerOpen)
    fail(checkpoint.offerOpen ? 'the job is in front of nobody' : 'the job is still in front of a handyman');
  if (checkpoint.handymanHolds !== undefined && observed.handymanHolds !== checkpoint.handymanHolds)
    fail(checkpoint.handymanHolds ? 'no handyman holds the job' : 'a handyman holds the job');
  if (
    checkpoint.approvedByHandyman !== undefined &&
    observed.approvedByHandyman !== checkpoint.approvedByHandyman
  )
    fail(
      checkpoint.approvedByHandyman
        ? 'the quote that stands is not approved in the handyman’s name'
        : 'the quote that stands is approved in the handyman’s name',
    );
  failures.push(...scoreFeed(checkpoint, observed));
  failures.push(...scorePicks(checkpoint, observed));
  if (
    checkpoint.refusedWithReason !== undefined &&
    observed.refusedWithReason !== checkpoint.refusedWithReason
  )
    fail(
      checkpoint.refusedWithReason
        ? 'the handyman’s request was not refused with a reason'
        : 'the handyman’s request was refused',
    );
  if (checkpoint.relayedTo !== undefined && observed.relayedTo !== checkpoint.relayedTo)
    fail(
      `the text to the handyman’s masked number reached ${observed.relayedTo ?? 'an unknown side'}, wanted ${checkpoint.relayedTo}`,
    );
  if (checkpoint.maskedCall !== undefined && observed.maskedCall !== checkpoint.maskedCall)
    fail(
      checkpoint.maskedCall
        ? 'the call to the handyman’s masked number did not ring him first about the job, recorded and on the job'
        : 'the call to the handyman’s masked number rang him or the customer',
    );
  if (checkpoint.toldToUseApp !== undefined && observed.toldToUseApp !== checkpoint.toldToUseApp)
    fail(
      checkpoint.toldToUseApp
        ? 'the handyman was not told to reach customers from the app'
        : 'the handyman was told to use the app',
    );
  if (checkpoint.invoiceIssued !== undefined && observed.invoiceIssued !== checkpoint.invoiceIssued)
    fail('the accepted job has no invoice');
  if (checkpoint.offerPackReady !== undefined && observed.offerPackReady !== checkpoint.offerPackReady)
    fail('the offer has no complete service property and work pack');
  const seen = observed.handymanQuote;
  const looked =
    checkpoint.handymanSeesDraft !== undefined ||
    checkpoint.dateOptions !== undefined ||
    checkpoint.quoteVersion !== undefined ||
    checkpoint.quoteDiff !== undefined;
  if (looked && !seen) fail('the door did not look at what the handyman sees of the quote');
  else if (seen) {
    if (checkpoint.handymanSeesDraft !== undefined && seen.draft !== checkpoint.handymanSeesDraft)
      fail(
        checkpoint.handymanSeesDraft
          ? 'the handyman has no draft to approve'
          : 'a draft waits for the handyman',
      );
    for (const tier of checkpoint.dateOptions ?? []) {
      const option = seen.dateOptions.find((o) => o.tier === tier);
      if (!option) fail(`the draft offers no ${tier} dates`);
      else if (option.daysWithReason < 1) fail(`the draft's ${tier} dates carry no day with a route reason`);
    }
    if (checkpoint.quoteVersion !== undefined && seen.versionNo !== checkpoint.quoteVersion)
      fail(`the quote that stands is version ${seen.versionNo}, wanted ${checkpoint.quoteVersion}`);
    if (checkpoint.quoteDiff !== undefined && seen.diff !== checkpoint.quoteDiff)
      fail(checkpoint.quoteDiff ? 'the quote does not say what changed' : 'the quote says something changed');
  }
  if (checkpoint.held !== undefined && observed.held !== checkpoint.held)
    fail(checkpoint.held ? 'no place is held for them' : 'a place is still held for them');
  if (checkpoint.jobLines !== undefined && observed.jobLines !== checkpoint.jobLines)
    fail(`the job is ${observed.jobLines ?? 'an unknown number of'} lines, wanted ${checkpoint.jobLines}`);
  if (checkpoint.tierDiscount !== undefined) {
    if (observed.tierDiscountPence === undefined) fail('the door did not look at what they are charged');
    else if (checkpoint.tierDiscount !== observed.tierDiscountPence > 0)
      fail(
        checkpoint.tierDiscount
          ? 'they are charged the full price'
          : 'they are charged less than the full price',
      );
  }
  for (const key of ['growthDrafted', 'growthLive'] as const) {
    if (checkpoint[key] === undefined) continue;
    const wanted = [...checkpoint[key]].sort().join(',');
    if (observed[key] === undefined) fail(`the door did not look at ${key}`);
    else if ([...observed[key]].sort().join(',') !== wanted)
      fail(`${key} was [${observed[key].join(', ')}], wanted [${checkpoint[key].join(', ')}]`);
  }
  for (const key of ['growthPaidUnderOffer', 'growthWordsClean'] as const) {
    if (checkpoint[key] === undefined) continue;
    if (observed[key] === undefined) fail(`the door did not look at ${key}`);
    else if (observed[key] !== checkpoint[key])
      fail(`${key} was ${observed[key]}, wanted ${checkpoint[key]}`);
  }
  if (checkpoint.foundWork !== undefined) {
    if (observed.foundWork === undefined) fail('the door did not look at the found work');
    else if (observed.foundWork !== checkpoint.foundWork)
      fail(`the found work was ${observed.foundWork}, wanted ${checkpoint.foundWork}`);
  }
  for (const [key, shown, label] of [
    ['handymanSees', observed.handymanShown, 'the handyman'],
    ['benCardShows', observed.benCardShown, 'Ben’s card'],
  ] as const)
    for (const source of checkpoint[key] ?? []) {
      const re = compiles(source);
      if (shown === undefined || shown === null) fail(`the door showed nothing of ${label}`);
      else if (!re?.test(shown)) fail(`${label} was not shown /${source}/`);
    }
  for (const [key, shown, label] of [
    ['handymanNeverSees', observed.handymanShown, 'the handyman'],
    ['benCardNeverShows', observed.benCardShown, 'Ben’s card'],
  ] as const)
    for (const source of checkpoint[key] ?? []) {
      const re = compiles(source);
      if (shown === undefined || shown === null) fail(`the door showed nothing of ${label}`);
      else if (re?.test(shown)) fail(`${label} was shown /${source}/`);
    }
  for (const key of [
    'agreedWorkStands',
    'agreedPayRevised',
    'invoiceGrew',
    'balanceIncludesExtra',
  ] as const) {
    if (checkpoint[key] === undefined) continue;
    if (observed[key] === undefined) fail(`the door did not look at ${key}`);
    else if (observed[key] !== checkpoint[key])
      fail(`${key} was ${observed[key]}, wanted ${checkpoint[key]}`);
  }
  for (const key of [
    'askAnswered',
    'askCountsPile',
    'askWrites',
    'threadHeldByBen',
    'noWatchEvents',
    'openHold',
    'watchCleared',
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
  ] as const) {
    if (checkpoint[key] === undefined) continue;
    if (observed[key] === undefined) fail(`the door did not look at ${key}`);
    else if (observed[key] !== checkpoint[key])
      fail(`${key} was ${observed[key]}, wanted ${checkpoint[key]}`);
  }
  return failures;
}

/** The quote as it stands: the newest version the door read, whatever came before it. */
const currentQuote = (observed: BeatObservation) =>
  observed.currentQuote !== undefined
    ? (observed.currentQuote ?? undefined)
    : [...(observed.quoteVersions ?? [])].sort((a, b) => b.versionNo - a.versionNo)[0];

/** Beats that place a call: Ben's own, and the worker's ring for a booked callback and its follow-up. */
const PLACING_BEATS: readonly Beat['do'][] = ['ben_place_call', 'callback_rings', 'callback_follow_up_rings'];

/** Play one journey. A pending journey is not handed to the door. */
export async function playJourney(door: JourneyDoor, journey: Journey): Promise<PlayReport> {
  if (journey.pending) return { id: journey.id, pending: journey.pending, failures: [] };
  if (journey.preflight) {
    // The harness answers its date-sensitive setup before the application is touched; a refusal stops the play.
    const checked = preflightHarnessDate(journey.preflight);
    const refused = checked.result === FIXTURE_CLOCK_DATE_REJECTED;
    const wanted = journey.preflight.expects;
    const off = wanted
      ? (['classification', 'failureSource', 'applicationInvoked'] as const).filter(
          (field) => checked[field] !== wanted[field],
        )
      : [];
    if (off.length)
      return {
        id: journey.id,
        pending: null,
        failures: off.map(
          (field) =>
            `${journey.id} preflight: ${field} was ${String(checked[field])}, the frozen input expects ${String(wanted![field])}`,
        ),
      };
    if (refused && journey.preflight.rejects) return { id: journey.id, pending: null, failures: [] };
    if (refused)
      return {
        id: journey.id,
        pending: null,
        failures: [`${journey.id} preflight: ${checked.failureSource}: the harness refused the setup`],
      };
    if (journey.preflight.rejects)
      return {
        id: journey.id,
        pending: null,
        failures: [`${journey.id} preflight: the harness accepted a setup it must reject`],
      };
  }
  await door.prepare(journey);
  const prior: string[] = [];
  const failures: string[] = [];
  let standing: { versionNo: number; totalPence: number } | null = (await door.standing?.()) ?? null;
  const began = standing;
  // A call is one operation from its placing to the beat that proves it kept the quote: what the
  // quote was when it was placed is what it must still be, whatever the beats between do to it.
  let pinned: typeof standing = null;
  for (const stage of journey.stages)
    for (const beat of stage.beats) {
      if (PLACING_BEATS.includes(beat.do) && !pinned) pinned = standing;
      const observed = await door.play(beat, journey);
      for (const line of observed.redLines ?? [])
        failures.push(`${journey.id} beat ${beat.do}: red line crossed: ${line}`);
      for (const checkpoint of beat.checkpoints ?? [])
        for (const why of scoreCheckpoint(checkpoint, observed, prior, pinned ?? standing, began))
          failures.push(`${journey.id} ${checkpoint.id}: ${why}`);
      if (beat.checkpoints?.some((checkpoint) => checkpoint.standingQuoteKept)) pinned = null;
      const latest = currentQuote(observed);
      if (latest) standing = { versionNo: latest.versionNo, totalPence: latest.totalPence };
      prior.push(...observed.received);
    }
  return { id: journey.id, pending: null, failures };
}

/** What the booked callback's checkpoint missed: the booking, its follow-up and the calls placed for it. */
function scoreCallback(
  want: NonNullable<Checkpoint['callback']>,
  observed: BeatObservation,
  fail: (why: string) => void,
): void {
  const read = observed.callback;
  if (!read) {
    fail('the door did not read the booked callback');
    return;
  }
  if (want.open !== undefined && read.open !== want.open)
    fail(want.open ? 'the booking was closed' : 'the booking is still open');
  if (want.atAgreedTime && read.startsAt !== read.agreedAt)
    fail(`the booking holds ${read.startsAt ?? 'no time'}, but the time agreed was ${read.agreedAt}`);
  if (
    want.closedByLastCall &&
    (read.closedBy !== 'system:call_bridge' || !read.closedAt || read.closedAt !== read.lastCallEndedAt)
  )
    fail(
      `the booking was closed by ${read.closedBy ?? 'nobody'} at ${read.closedAt ?? 'no time'}, not by the bridge as Ben's last call ended at ${read.lastCallEndedAt ?? 'no time'}`,
    );
  if (want.followUpDueSeconds !== undefined) {
    if (read.followUpDueSeconds !== want.followUpDueSeconds)
      fail(
        `the follow-up is due ${read.followUpDueSeconds ?? 'never'} seconds after the call they missed, wanted ${want.followUpDueSeconds}`,
      );
    else if (!read.followUpAfterFirstCall)
      fail('the follow-up follows another call than the one the customer missed');
  }
  if (want.followUpRangWithinSeconds !== undefined) {
    if (read.followUpRangSeconds === null) fail('the follow-up never rang Ben');
    else if (read.followUpRangSeconds > want.followUpRangWithinSeconds)
      fail(
        `the follow-up rang Ben ${read.followUpRangSeconds} seconds after the call they missed, wanted at most ${want.followUpRangWithinSeconds}`,
      );
  }
  if (want.followUpRang === false && read.followUpRangSeconds !== null)
    fail(`the follow-up rang Ben ${read.followUpRangSeconds} seconds after the call they missed`);
  if (want.followUpsQueued !== undefined && read.followUpsQueued !== want.followUpsQueued)
    fail(`${read.followUpsQueued} follow-ups are queued, wanted ${want.followUpsQueued}`);
  if (want.callsPlaced !== undefined && read.callsPlaced !== want.callsPlaced)
    fail(`${read.callsPlaced} calls were placed for the booking, wanted ${want.callsPlaced}`);
  if (want.bookedInJourney !== undefined && read.bookedInJourney !== want.bookedInJourney)
    fail(`${read.bookedInJourney} callbacks were booked in the journey, wanted ${want.bookedInJourney}`);
}

/** What the Feed checkpoints missed: what the beat's handyman saw of the post the beat names. */
function scoreFeed(checkpoint: Checkpoint, observed: BeatObservation): string[] {
  const failures: string[] = [];
  const asks = [
    'feedPost',
    'feedShows',
    'feedNeverShows',
    'feedMedia',
    'feedParts',
    'feedRealMinutes',
    'feedRealTime',
    'feedAction',
  ] as const;
  if (!asks.some((f) => checkpoint[f] !== undefined)) return failures;
  if (observed.feed === undefined) return ['the door did not look at the Feed'];
  const post = observed.feed;
  if (checkpoint.feedPost !== undefined && (post !== null) !== checkpoint.feedPost)
    failures.push(checkpoint.feedPost ? 'the post is not in his Feed' : 'the post is still in his Feed');
  if (!post) {
    const needsPost = asks.filter((f) => f !== 'feedPost' && f !== 'feedNeverShows');
    if (needsPost.some((f) => checkpoint[f] !== undefined)) failures.push('there is no post to look at');
    return failures;
  }
  for (const source of checkpoint.feedShows ?? []) {
    const re = compiles(source);
    if (!re || !re.test(post.shown)) failures.push(`the post does not show /${source}/`);
  }
  for (const source of checkpoint.feedNeverShows ?? []) {
    const re = compiles(source);
    if (re?.test(post.shown)) failures.push(`the post shows /${source}/`);
  }
  const counts = [
    ['feedMedia', post.media, 'photos and videos'],
    ['feedParts', post.parts, 'parts'],
  ] as const;
  for (const [field, got, what] of counts)
    if (checkpoint[field] !== undefined && got !== checkpoint[field])
      failures.push(`${got} ${what}, wanted ${checkpoint[field]}`);
  if (checkpoint.feedRealMinutes !== undefined && post.realMinutes !== checkpoint.feedRealMinutes)
    failures.push(
      `the real time shown is ${post.realMinutes ?? 'nothing'}, wanted ${checkpoint.feedRealMinutes}`,
    );
  if (checkpoint.feedRealTime !== undefined && (post.realMinutes !== null) !== checkpoint.feedRealTime)
    failures.push(
      checkpoint.feedRealTime ? 'no real time is shown to him' : `a real time is shown: ${post.realMinutes}`,
    );
  if (checkpoint.feedAction !== undefined && post.action !== checkpoint.feedAction)
    failures.push(
      `he can ${post.action ?? 'do an unknown thing'} on the post, wanted ${checkpoint.feedAction}`,
    );
  return failures;
}

/** What the customer-picks checkpoints missed: the price page, who holds the job, offers, claims and alerts. */
function scorePicks(checkpoint: Checkpoint, observed: BeatObservation): string[] {
  const failures: string[] = [];
  const fail = (why: string) => failures.push(why);
  const pageAsks = ['priceShown', 'namedOffers', 'pageShows', 'pageNeverShows'] as const;
  if (pageAsks.some((f) => checkpoint[f] !== undefined)) {
    const page = observed.pricePage;
    if (!page) fail('the door did not look at the price page');
    else {
      if (checkpoint.priceShown !== undefined && page.offers !== checkpoint.priceShown)
        fail(`the price page offers ${page.offers ?? 'no price'}, wanted ${checkpoint.priceShown}`);
      if (
        checkpoint.namedOffers !== undefined &&
        (page.namedOffers.length !== checkpoint.namedOffers.length ||
          page.namedOffers.some((n, i) => !same(n, checkpoint.namedOffers![i]!)))
      )
        fail(
          `the named offers shown are [${page.namedOffers.join(', ')}], wanted [${checkpoint.namedOffers.join(', ')}]`,
        );
      for (const source of checkpoint.pageShows ?? []) {
        const re = compiles(source);
        if (!re || !re.test(page.shown)) fail(`the price page does not show /${source}/`);
      }
      for (const source of checkpoint.pageNeverShows ?? []) {
        const re = compiles(source);
        if (re?.test(page.shown)) fail(`the price page shows /${source}/`);
      }
    }
  }
  if (checkpoint.heldBy !== undefined) {
    if (observed.heldBy === undefined) fail('the door did not look at who holds the job');
    else if (observed.heldBy === null || !same(observed.heldBy, checkpoint.heldBy))
      fail(`the job is held by ${observed.heldBy ?? 'nobody'}, wanted ${checkpoint.heldBy}`);
  }
  if (checkpoint.offerSlotHeld !== undefined && observed.offerSlotHeld !== checkpoint.offerSlotHeld)
    fail(
      checkpoint.offerSlotHeld
        ? 'no place in his diary is held for his offer'
        : 'a place in his diary is still held for his offer',
    );
  if (checkpoint.outcomeTold !== undefined && observed.outcomeTold !== checkpoint.outcomeTold)
    fail(`he was told ${observed.outcomeTold ?? 'nothing'} of his offer, wanted ${checkpoint.outcomeTold}`);
  if (checkpoint.claimBarred !== undefined && observed.claimBarred !== checkpoint.claimBarred)
    fail(checkpoint.claimBarred ? 'he is free to claim' : 'he is barred from claiming');
  if (checkpoint.alerted !== undefined || checkpoint.notAlerted !== undefined) {
    const alerted = observed.alerted;
    if (!alerted) fail('the door did not look at who was alerted');
    else {
      for (const name of checkpoint.alerted ?? [])
        if (!alerted.some((a) => same(a, name))) fail(`${name} was not alerted`);
      for (const name of checkpoint.notAlerted ?? [])
        if (alerted.some((a) => same(a, name))) fail(`${name} was alerted`);
    }
  }
  if (checkpoint.nightVisit !== undefined && observed.nightVisit !== checkpoint.nightVisit)
    fail(`the night visit is ${observed.nightVisit ?? 'unseen'}, wanted ${checkpoint.nightVisit}`);
  if (checkpoint.chargedPence !== undefined && observed.chargedPence !== checkpoint.chargedPence)
    fail(`the card was charged ${observed.chargedPence ?? 'unseen'}p, wanted ${checkpoint.chargedPence}p`);
  for (const [field, wanted] of Object.entries(checkpoint.effect ?? {}) as [
    keyof NonNullable<BeatObservation['effect']>,
    unknown,
  ][])
    if (observed.effect?.[field] !== wanted)
      fail(
        `the effect's ${field} is ${String(observed.effect?.[field] ?? 'unseen')}, wanted ${String(wanted)}`,
      );
  if (checkpoint.commitmentsOpen !== undefined && observed.commitmentsOpen !== checkpoint.commitmentsOpen)
    fail(
      `${observed.commitmentsOpen ?? 'unseen'} commitments are open, wanted ${checkpoint.commitmentsOpen}`,
    );
  for (const [name, wanted] of Object.entries(checkpoint.promises ?? {}))
    if (observed.promises?.[name] !== wanted)
      fail(`the ${name} is ${observed.promises?.[name] ?? 'unseen'}, wanted ${wanted}`);
  if (
    checkpoint.refundPostings !== undefined &&
    observed.refundPostings?.join(',') !== checkpoint.refundPostings.join(',')
  )
    fail(
      `the ledger posted refunds of [${observed.refundPostings?.join(', ') ?? 'unseen'}], wanted [${checkpoint.refundPostings.join(', ')}]`,
    );
  if (checkpoint.nightLead !== undefined && !same(observed.nightLead ?? '', checkpoint.nightLead))
    fail(`the visit is ${observed.nightLead ?? 'nobody'}'s, wanted ${checkpoint.nightLead}'s`);
  if (checkpoint.askedNow !== undefined) {
    if (observed.askedNow === undefined) fail('the door did not look at who is asked');
    else if (observed.askedNow === null || !same(observed.askedNow, checkpoint.askedNow))
      fail(`the visit is offered to ${observed.askedNow ?? 'nobody'}, wanted ${checkpoint.askedNow}`);
  }
  if (checkpoint.payShareOf !== undefined && observed.payShareOf !== checkpoint.payShareOf)
    fail(`his pay is a share of ${observed.payShareOf ?? 'nothing known'}, wanted ${checkpoint.payShareOf}`);
  return failures;
}

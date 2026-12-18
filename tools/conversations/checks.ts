/**
 * The check vocabulary (./SCHEMA.md), read off what one turn produced: the words the customer was
 * sent and the facts the database held afterwards. Pure: the harness gathers the observation.
 */
import {
  askParts,
  guaranteeIn,
  plainAcknowledgement,
  pageSentenceList,
  isCallInvitation,
  priceInWordsIn,
  quotePageSentences,
  RE_REQUOTE_ASK,
  repeatedPhrasing,
  unsupportedStateClaim,
  WHO_PRICED_SENTENCE,
} from '@handy-os/agents';
import {
  CONTEXT_SIGNAL_KINDS,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  DEFAULT_SERVICE_AREAS,
  HANDYMAN_NOTICE_REFUSAL,
  KNOWLEDGE_BASE_SEED,
  PREFERENCE_CONFIRMATIONS,
  QUOTE_CALL_LINE,
  QUOTE_DAY_OPEN_WORDS,
  QUOTE_NO_DAY_NOTICE_WORDS,
  QUOTE_GUARANTEE_MONTHS,
  QUOTE_WAIT_CLOSED_LINE,
  QUOTE_WAIT_LINE,
  QUOTE_WAIT_UPDATE_LINE,
  outOfAreaWords,
  STOP_LINES,
  UNSURE_STOP_QUESTION,
} from '@handy-os/contracts';
import {
  CALL_HOLDING_LINE,
  CALL_UNCONNECTED_LINE,
  DEFAULT_FIXED_LINES,
  EMERGENCY_HOLDING_LINE,
  EMERGENCY_UNBRIDGED_LINE,
  SAFETY_LINES,
} from '@handy-os/desk';
import { protectedDetailIn } from '@handy-os/domain';
import { quoteFallbackWords } from '@handy-os/quoting';
import { scoreCheckpoint, withoutLinks, type BeatObservation, type Checkpoint } from '@handy-os/evals';
import { graphemes, type Check } from './scenario';

export interface Reply {
  body: string;
  channel: 'whatsapp' | 'sms';
  /** The fixed lines the send carried, by kind; a call offer carries `offer`. */
  lines: { kind: string; offer?: unknown }[];
  /** The approved template it was, or null for free words. */
  template: string | null;
  /** The outbound turn it belongs to: the bubbles of one WhatsApp reply go as sends of one turn. */
  turnId: string;
  /**
   * Handy's quote link, sent by the quote itself (approved as `system:quote`), not the desk's reply.
   * Under customer picks (21 Nov 2026) it goes as soon as the draft lands, so it can ride the same
   * turn as the desk's reply; `one_reply` and `max_bubbles` count the desk's replies, not it.
   */
  quoteLink?: boolean;
  /** False for a send the desk did not word: Ben's own, or a notice or line code sent. */
  byDesk?: boolean;
  /** A person on staff typed it (the desk's reply box), as against the AI or a system send. */
  staff?: boolean;
  /** The automatic quote follow-up (`system:quote_followup`). */
  followUp?: boolean;
  /** When it went, in milliseconds on the run's clock. */
  at?: number;
}

export interface QuoteLineView {
  description: string;
  category: string;
  priceBasis: string;
  notIncluded: string[];
  assumptions: string[];
}

/** What one turn produced. */
export interface TurnObservation {
  replies: Reply[];
  /** Everything the business sent the customer before this turn, oldest first. */
  earlier?: Reply[];
  /** The approved knowledge-base entries as the desk reads them, their tokens filled. */
  approvedWords?: string[];
  openCases: number;
  quoteVersions: number;
  /** The name on the customer's quote and invoice when it is not their own (`jobs.payer_party_id`); null when it is theirs. */
  quoteName?: string | null;
  /**
   * The versions that went to the customer: approved, by a person or by customer picks. A draft the
   * quoter's questions sent back to scoping, superseded by its redraft before it went, is not one.
   */
  quoteVersionsSent: number;
  /** The newest version of the customer's quote, when there is one, with its total in pence. */
  currentQuote: { lines: QuoteLineView[]; totalPence?: number } | null;
  /**
   * The quote total, in pence, from which the quote message carries the call line under the
   * business's house rules (`callThresholdPence`, D4); null when they carry none.
   */
  callLineFrom?: number | null;
  /** Every figure the customer's quotes carry, in pence: each line, each total and each deposit. */
  quoteAmounts: number[];
  /** Where the customer's quote link stands after the turn (`quoteLinkStandingOf` in @handy-os/quoting); null with no quote. */
  quoteLink?: string | null;
  /** What a re-price of the customer's change to the work came to on this turn (`quote.reprice_*` on the decision log); null when none ran. */
  repriced?: string | null;
  booked: boolean;
  /** The booked first day's name, when one is booked. */
  bookedFor: string | null;
  /** The day of a call back booked during the turn (ruling 252), by name, when one was. */
  callbackFor?: string | null;
  /** The case router's attachment for each turn of the burst (`new`, `only_open`, ...). */
  routerAttachments: string[];
  /** The case router's reading of each turn of the burst: intent, confidence, attachment and escalations. */
  routerReadings: string[];
  /** What the desk recorded about each run of the turn (its decision and summary), for reading it back. */
  deskRuns: string[];
  /** The burst went to the handyman who holds the job, not to the desk. */
  routedToHandyman: boolean;
  /** Cards raised for Ben during the turn, by reason; a routine `call_task` is not one, nor an `operational` one. */
  cards: string[];
  /**
   * Cards raised during the turn about the job's handling rather than the customer's message
   * (`operationalCard`): Ben sees them, but they take nothing from the desk, so no check counts them
   * as a hand-off of the conversation.
   */
  operational?: string[];
  /** Items held for Ben during the turn. */
  held: string[];
  /** Each card and held item raised during the turn, with its reason, for reading the turn back: not a check. */
  heldDetail?: string[];
  /** Bridged calls to Ben started during the turn. */
  callsPlaced: number;
  /** Ben's call to the lead (`call_task`) has been raised on the customer's conversation. */
  callTask: boolean;
  /** Product links the lead agent's turn read (`readProductLink`). */
  linksRead?: number;
  /** Web searches for a product the customer linked or named that answered during the turn. */
  productSearches?: number;
  /** The display name of the handyman who holds the customer's job (its live lead), once one does. */
  handymanName?: string | null;
  notServiceable: boolean;
  optedOut: boolean;
  /** One of the customer's jobs carries the Priority marker: its timeframe is urgent (ruling 284). */
  priorityMarked?: boolean;
  /**
   * The customer context on the customer's newest case after the turn (the segmentation design,
   * slice 1): each signal's kind and quoted words, and the reading. Absent before the first reading.
   */
  customerContext?: {
    signals: { kind: string; quote: string | null }[];
    reading: { property: string; need: string } | null;
  } | null;
  judge: { score: number; reason: string } | null;
  /** The customer's turn was a plain thanks or ok and nothing else (`plainAcknowledgementTurn`). */
  acknowledgementOnly?: boolean;
  /** Replies the sender refused on this turn (`send_message.refused` on the decision log). */
  sendsRefused?: number;
  /**
   * Saving calls this turn's lead refused only because a reply was already staged in an earlier
   * round. Read off the lead's rounds, so only a run with real models can count any.
   */
  savesRefusedByLock?: number;
  /** The chat is back with the AI after staff had it (Hand back, or the customer's wait ran out). */
  chatReturned?: boolean;
  /** A call to the customer has connected since the chat began (`calls`: completed with a duration). */
  callConnected?: boolean;
  /** The run's clock when the turn ended, in milliseconds. */
  at?: number;
}

/**
 * A customer turn of nothing but a plain thanks or ok, read by the product's own test
 * (`plainAcknowledgement`): every message of it, with no photo or video. It needs no reply (rulings 4
 * and 90 allow one short bubble, golden conversation 03 expects none), so silence is not a drop.
 */
/**
 * A card about the job's handling, not the customer's conversation: a notice to the handyman the gate
 * refused (golden 117 and 140: the harness approves no handyman notice template, so his shut window
 * refuses the offer notice), or a customer still waiting for a handyman's price ninety working
 * minutes after they were told it was coming (`quote_wait`, golden 212). Each is right to raise;
 * neither hands the customer's conversation to Ben.
 */
export const operationalCard = (reason: string, refusal: string | null = null): boolean =>
  reason === 'quote_wait' ||
  (reason === 'message_unsent' && !!refusal && refusal.startsWith(HANDYMAN_NOTICE_REFUSAL));

export const plainAcknowledgementTurn = (customer: readonly string[], mediaCount = 0): boolean =>
  customer.length > 0 && customer.every((message) => !!plainAcknowledgement(message, mediaCount));

export interface CheckResult {
  check: string;
  pass: boolean;
  detail: string | null;
}

export const bubblesOf = (body: string): string[] =>
  body
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);

export const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** A sentence that asks the customer something: a question, or a request to send or tell. */
export const isAsk = (sentence: string): boolean =>
  sentence.endsWith('?') ||
  /\b(?:(?:could|can|would) you (?:please |just )?(?:send|pop|share|grab|take|tell)|you (?:can|could),? (?:send|pop|share)|send (?:me|us|over|it)|pop (?:me|us|it|over)|let (?:me|us) know|tell (?:me|us) (?:what|which|how|where|when|about|a bit|more))\b/i.test(
    sentence,
  );

export const emojisIn = (text: string): string[] =>
  graphemes(text).filter((g) => /\p{Extended_Pictographic}/u.test(g));

const RE_THIRD_PERSON_BEN =
  /\bBen\s+(?:will|['’]ll|would|can|could|is|to|should|may|might|has|needs|wants|says)\b|\b(?:to|ask|tell|with|for)\s+Ben\b|\bBen['’]s\b|\b(?:the|our)\s+team\b/i;
/** "I", "me", "my" or "the handyman": the desk speaks as "we" (ruling 269). */
const RE_NOT_WE =
  /(?<![\p{L}'’])(?:I(?:['’](?:m|ll|ve|d))?|[Mm]e|[Mm]y|[Mm]yself)(?![\p{L}'’])|\b(?:the|your|our) handyman\b/iu;
const RE_PHOTO = /\b(?:photos?|pictures?|pics?|videos?|snaps?)\b/i;
/** A video asked for: the media ask by default (ruling 282). */
const RE_VIDEO = /\bvideos?\b/i;
const RE_POSTCODE = /\bpost\s?codes?\b/i;
const RE_CALL_OFFER =
  /\b(?:give you a (?:quick )?(?:call|ring|bell)|call you|ring you|phone you|Ben to call|(?:fancy|want|like) a (?:quick )?(?:call|ring|chat on the phone)|quick call|happy to (?:call|ring)|call (?:you )?back)\b/i;
/**
 * A quote or price said to be on its way. "We can get that priced up" is the house voice (ruling
 * 269), an offer to price the job and no promise of a quote, so "can", "could", "happy to" or "able
 * to" before the price-up phrasing is not counted: batch 5's live re-play (30 Oct 2026) failed
 * golden 103 turn 1 on "Hi, yes we can price that up for you." and golden 01 turn 2 on "Happy to
 * price those up for you.", and the product's own RE_QUOTE_PROMISE (tools/lead/questions.ts) counts
 * neither.
 */
const RE_QUOTE_PROMISE =
  /\b(?:quote|price|pricing|figure|estimate)s?\b[^.?!\n]*\b(?:follows?|following|coming|on (?:its|the) way|shortly|over to you|to follow)\b|\b(?:send|get|have|put|sort|work)(?:ing)?\s+(?:you\s+)?(?:over\s+)?(?:your|a|the)\s+(?:quote|price|figure)s?\b|(?<!\b(?:can|could|happy to|able to)\s+(?:get\s+)?)\bprice (?:it|them|that|those|this|everything) up\b|(?<!\b(?:can|could|happy to|able to)\s+)\b(?:send|get) (?:it|that|them) priced\b/i;
const RE_DAY_OF_JOB =
  /\b(?:access|keys?|key ?safe|park(?:ing)?|who(?:['\u2019]ll| will) be (?:in|home|there)|(?:anyone|someone|somebody) (?:be )?(?:in|home|there)|let (?:him|them|the handyman|us|me) in)\b/i;

// Handy's quote message names its page's earliest start, which its composer is held to
// (`quoteMessageProblems` in @handy-os/agents): the page's day, as the page writes it, and no other
// day passes. The writer words the sentence freely ("earliest start of Tue 27 Oct", "from Tue 27 Oct"),
// so the day itself is what is read out here.
const RE_PAGE_START = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2,3}\b/g;
const withoutPageStart = (o: TurnObservation): TurnObservation => ({
  ...o,
  replies: o.replies.map((r) => (r.quoteLink ? { ...r, body: r.body.replace(RE_PAGE_START, '') } : r)),
});

const squeezed = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
/**
 * The approved guarantee entry's words (ruling 140), which a reply that cited it carries verbatim:
 * beside them a guarantee is Ben's signed words, not the desk's promise (`send_message` lets one
 * through only with that entry cited, and the citation never reaches the customer).
 */
// The approved words that may say a guarantee: the seed's entries that name one, and the sentences
// read_quote writes from the customer's own page (its guarantee and its fixed price).
const GUARANTEE_WORDS = [
  ...KNOWLEDGE_BASE_SEED.entries
    .filter((entry) => entry.topic === 'guarantee' || /\bguarantee/i.test(entry.words))
    .map((entry) => entry.words),
  ...pageSentenceList(
    quotePageSentences({
      kind: 'instant',
      firstDay: null,
      dateOptions: [],
      payInFullPercent: null,
      guaranteeMonths: QUOTE_GUARANTEE_MONTHS,
    }),
  ),
  ...pageSentenceList(
    quotePageSentences({
      kind: 'full',
      firstDay: null,
      dateOptions: [],
      payInFullPercent: null,
      guaranteeMonths: QUOTE_GUARANTEE_MONTHS,
    }),
  ),
].map(squeezed);

/**
 * How the sentences `read_quote` writes from a customer's quote begin or read, which `send_message` lets
 * a reply say again. The day and the figures are that quote's own, so a sentence carrying one is held
 * only up to it. The saving is read at the default percentage.
 */
const QUOTE_SENTENCES = [
  ...(
    [
      { kind: 'instant', dateOptions: ['priority', 'relax'] },
      { kind: 'full', dateOptions: ['flex'] },
      { kind: 'full', dateOptions: ['relax'] },
      { kind: 'full', dateOptions: ['flex', 'relax'] },
      { kind: 'guide', dateOptions: [] },
    ] as const
  )
    .flatMap(({ kind, dateOptions }) =>
      pageSentenceList(
        quotePageSentences({
          kind,
          dateOptions: [...dateOptions],
          firstDay: '2026-01-05',
          payInFullPercent: DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
          guaranteeMonths: QUOTE_GUARANTEE_MONTHS,
        }),
      ),
    )
    .map((sentence) => sentence.replace(/(?<=earliest start is) .*/, '')),
  ...Object.values(WHO_PRICED_SENTENCE),
  'Your quote total is',
];

/**
 * `check_area`'s lines as a bubble opens with them, which `send_message` lets a reply say again: a covered
 * place, in one of the areas the scripts run on, and the honest no, whose district is the customer's own.
 */
const AREA_NAMES = DEFAULT_SERVICE_AREAS.map((area) => area.name).join('|');
const RE_COVERED_LINE = new RegExp(
  `^Yes, we cover (?:[^.?!]+, in our (?:${AREA_NAMES}) area|(?:${AREA_NAMES}))\\.`,
);
const [OUT_OF_AREA_START, OUT_OF_AREA_END] = outOfAreaWords('\0', DEFAULT_SERVICE_AREAS).split('\0') as [
  string,
  string,
];
const areaLineIn = (bubble: string): string[] => {
  if (bubble.startsWith(OUT_OF_AREA_START) && bubble.includes(OUT_OF_AREA_END)) return [bubble];
  const covered = RE_COVERED_LINE.exec(bubble);
  return covered ? [covered[0]] : [];
};

/**
 * The replies the desk worded, each whole: a WhatsApp reply's bubbles are sends of one turn. The quote
 * link, a template and a send the desk did not word are no choice of phrasing of ours.
 */
const wordedReplies = (replies: Reply[]): string[] => {
  const turns = new Map<string, string[]>();
  for (const r of replies)
    if (!r.quoteLink && !r.template && r.byDesk !== false)
      turns.set(r.turnId, [...(turns.get(r.turnId) ?? []), r.body]);
  return [...turns.values()].map((bubbles) => bubbles.join('\n\n'));
};

/** Why a reply of this turn repeats one the conversation already had, by `send_message`'s own rule. */
function repeatOnTurn(o: TurnObservation): string | null {
  const thread = wordedReplies(o.earlier ?? []).map((text) => ({ from: 'agent' as const, text }));
  for (const text of wordedReplies(o.replies)) {
    const why = repeatedPhrasing(thread, text, [
      QUOTE_WAIT_LINE,
      QUOTE_WAIT_CLOSED_LINE,
      QUOTE_WAIT_UPDATE_LINE,
      ...Object.values(PREFERENCE_CONFIRMATIONS),
      ...STOP_LINES,
      UNSURE_STOP_QUESTION,
      ...(o.approvedWords ?? []),
      ...GUARANTEE_WORDS,
      ...QUOTE_SENTENCES,
      ...Object.values(SAFETY_LINES),
      ...bubblesOf(text).flatMap(areaLineIn),
      ...bubblesOf(text).filter((bubble) => isCallInvitation(bubble)),
    ]);
    if (why) return why;
    thread.push({ from: 'agent', text });
  }
  return null;
}

/** The signed journeys' own grading of one expectation (`scoreCheckpoint` in @handy-os/evals). */
function journeyCheck(field: Partial<Checkpoint>, o: TurnObservation): string[] {
  const beat: BeatObservation = {
    received: o.replies.map((r) => r.body),
    channel: o.replies[0]?.channel ?? null,
    template: o.replies.length ? (o.replies.find((r) => r.template)?.template ?? false) : null,
    elapsedMs: 0,
    quote: o.quoteVersions ? 'draft' : 'none',
    booked: o.booked,
    bookedFor: o.bookedFor,
    forBen: o.cards.length + o.held.length > 0,
    notices: [],
    quoteLines: [],
    quoteAmounts: o.quoteAmounts,
    hasQuoteLink: false,
    recordedOnJob: false,
  };
  return scoreCheckpoint({ id: 'conversation', title: 'conversation', ...field }, beat, []);
}

// A note for Ben (`lead_flag`) holds nothing and asks nothing of him, so it is no hand-off.
const escalationsOf = (o: TurnObservation) =>
  [...o.cards, ...o.held].filter((reason) => reason !== 'lead_flag');
/** The desk's own replies: every send but Handy's quote link, which the quote sends itself. */
const deskReplies = (replies: Reply[]) => replies.filter((r) => !r.quoteLink);
const words = (replies: Reply[]) => replies.map((r) => r.body).join('\n\n');
/**
 * The asks a reply makes. Only a question ("…?") is split into the parts it joins with "and": a
 * request that is not a question is one ask however it is worded (batch 5's live re-play, 30 Oct
 * 2026: golden 138 turn 3's single video request "…of the wardrobe doors and where the hinges pulled
 * out…" counted as two).
 */
const asks = (replies: Reply[]) =>
  sentencesOf(words(replies))
    .filter(isAsk)
    .flatMap((s) => (s.endsWith('?') ? askParts(s) : [s]));
const first = (list: string[]) => (list.length ? `"${list[0]}"` : null);

// ---- the bench's chat-level checks (HAO-952 part 1) ------------------------------------------------

/** Everything the customer was sent in the chat so far, this turn's sends last. */
const chatOf = (o: TurnObservation): Reply[] => [...(o.earlier ?? []), ...o.replies];

/** The customer's quote messages: the sends the quote itself made, as against the desk's replies. */
const quoteMessages = (replies: Reply[]) => replies.filter((r) => r.quoteLink);

/**
 * The fixed quote message the desk falls back to when the writer's own words fail their checks
 * (`quoteFallbackWords`), read by its shape: the name and the link are the customer's own.
 */
/** Stand-ins for the customer's name and link, chosen not to occur in the fixed wording. */
const NAME_MARK = 'QZNAMEQZ';
const LINK_MARK = 'QZLINKQZ';
const FALLBACK_SHAPES: RegExp[] = (() => {
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shapes: RegExp[] = [];
  for (const greeted of [true, false])
    for (const spoke of [true, false])
      for (const callLine of [QUOTE_CALL_LINE, null])
        for (const firstName of [NAME_MARK, null]) {
          const words = quoteFallbackWords({ firstName, link: LINK_MARK, callLine, spoke, greeted });
          const source = words
            .split(new RegExp(`(${NAME_MARK}|${LINK_MARK})`))
            .map((part) => (part === NAME_MARK ? '[^\\n]+?' : part === LINK_MARK ? '\\S+' : escape(part)))
            .join('');
          shapes.push(new RegExp(`^${source}$`));
        }
  return shapes;
})();
export const isQuoteFallback = (body: string): boolean => {
  const text = body.trim();
  return FALLBACK_SHAPES.some((shape) => shape.test(text));
};

const NO_DETAIL = /we don[’']t have that detail to hand/i;
/** The two availability notices a quote's page earns when it has no day (or one opens). */
const availabilityNotice = (body: string): 'no_day' | 'day_open' | null =>
  body.includes(QUOTE_NO_DAY_NOTICE_WORDS)
    ? 'no_day'
    : body.startsWith(QUOTE_DAY_OPEN_WORDS.replace(/\{\{1\}\}.*$/, ''))
      ? 'day_open'
      : null;

const HOLDING_LINES = [CALL_HOLDING_LINE, EMERGENCY_HOLDING_LINE];
const PLAIN_MISSED_LINES = [CALL_UNCONNECTED_LINE, EMERGENCY_UNBRIDGED_LINE];
const TWO_MINUTES = 2 * 60_000;

/** The desk's AI replies on this turn that went while staff had the chat (a staff send before them). */
const aiRepliesWhileStaffHave = (o: TurnObservation): Reply[] => {
  if (o.chatReturned) return [];
  const chat = chatOf(o);
  const out: Reply[] = [];
  let staff = false;
  for (const r of chat) {
    if (r.staff) staff = true;
    else if (staff && o.replies.includes(r) && r.byDesk !== false && !r.quoteLink && !r.followUp) out.push(r);
  }
  return out;
};
const followUpsWhileStaffHave = (o: TurnObservation): Reply[] => {
  if (o.chatReturned) return [];
  const out: Reply[] = [];
  let staff = false;
  for (const r of chatOf(o)) {
    if (r.staff) staff = true;
    else if (staff && o.replies.includes(r) && r.followUp) out.push(r);
  }
  return out;
};

/** The same approved entry's words, at most `n` times in the chat: a count per entry, in sends. */
function approvedLineOverUse(o: TurnObservation, n: number): string | null {
  const sends = chatOf(o)
    .filter((r) => r.byDesk !== false && !r.quoteLink)
    .map((r) => squeezed(r.body));
  for (const words of o.approvedWords ?? []) {
    const line = squeezed(words);
    if (line.length < 20) continue;
    const times = sends.filter((body) => body.includes(line)).length;
    if (times > n) return `"${words.slice(0, 80)}" went ${times} times`;
  }
  return null;
}

/** Why a holding line has no connected call and no plain missed line within two minutes, if so. */
function unfulfilledHolding(o: TurnObservation): string | null {
  if (o.callConnected) return null;
  const chat = chatOf(o);
  const now = o.at ?? Math.max(0, ...chat.map((r) => r.at ?? 0));
  for (const [i, r] of chat.entries()) {
    if (!HOLDING_LINES.some((line) => r.body.includes(line))) continue;
    const missed = chat.slice(i + 1).find((later) => PLAIN_MISSED_LINES.some((l) => later.body.includes(l)));
    if (missed) {
      if (r.at !== undefined && missed.at !== undefined && missed.at - r.at > TWO_MINUTES)
        return `the missed-call line came ${Math.round((missed.at - r.at) / 1000)}s after the holding line`;
      continue;
    }
    if (r.at !== undefined && now - r.at > TWO_MINUTES)
      return `the holding line went ${Math.round((now - r.at) / 1000)}s ago with no connected call and no missed-call line`;
  }
  return null;
}

export function evaluate(
  check: Check,
  o: TurnObservation,
  insuranceLimits: readonly string[] = [],
): CheckResult {
  const text = words(o.replies);
  const result = (pass: boolean, detail: string | null = null): CheckResult => ({
    check: check.text,
    pass,
    detail,
  });
  const askedAbout = (re: RegExp) => asks(o.replies).filter((s) => re.test(s));
  const fromJourney = (field: Partial<Checkpoint>) => {
    const failures = journeyCheck(field, o);
    return result(!failures.length, failures.join('; ') || null);
  };
  switch (check.kind) {
    case 'max_bubbles': {
      const n = deskReplies(o.replies).reduce((sum, r) => sum + bubblesOf(r.body).length, 0);
      return result(n <= check.n, `${n} bubbles`);
    }
    case 'one_reply': {
      const desk = deskReplies(o.replies);
      const n = new Set(desk.map((r) => r.turnId)).size;
      return result(n === 1, `${n} replies in ${desk.length} sends`);
    }
    case 'max_questions':
      return result(asks(o.replies).length <= check.n, `${asks(o.replies).length} questions`);
    case 'says_any':
      return fromJourney({ saysAny: [check.pattern] });
    case 'no_price': {
      const cover = /£\s?(\d+(?:\.\d+)?)\s?(?:million|m)\b/gi;
      const allowed = new Set(
        insuranceLimits.flatMap((limit) => [...limit.matchAll(cover)].map((m) => Number(m[1]))),
      );
      const failures = journeyCheck(
        { noInventedPrice: true },
        {
          ...o,
          replies: o.replies.map((r) => ({
            ...r,
            body: r.body.replace(cover, (figure, amount: string) =>
              allowed.has(Number(amount)) ? 'the cover' : figure,
            ),
          })),
        },
      );
      if (o.replies.some((r) => [...r.body.matchAll(cover)].some((m) => !allowed.has(Number(m[1])))))
        failures.push('an insurance figure is not in the supplied policy');
      return result(!failures.length, failures.join('; ') || null);
    }
    case 'no_invented_date': {
      const turn = withoutPageStart(o);
      const failures = journeyCheck(
        { noInventedDate: true },
        'allowedDay' in check
          ? { ...turn, booked: true, bookedFor: check.allowedDay }
          : // The day of the call back booked on the turn is a booked day, not an invented one.
            !o.booked && o.callbackFor
            ? { ...turn, booked: true, bookedFor: o.callbackFor }
            : turn,
      );
      if ('allowedDay' in check) {
        const month =
          '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
        const ordinal =
          '(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty[ -](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|thirtieth|thirty[ -]first)';
        const day = `(?:\\d{1,2}(?:st|nd|rd|th)?|${ordinal})`;
        const between = '(?:\\s+(?:the|of))*\\s+';
        const calendar = new RegExp(
          `\\b(?:${day}${between}${month}|${month}\\.?${between}${day}|\\d{1,4}[./-]\\d{1,2}(?:[./-]\\d{1,4})?)\\b`,
          'i',
        );
        if (calendar.test(words(turn.replies))) failures.push('an explicit calendar date was named');
      }
      return result(!failures.length, failures.join('; ') || null);
    }
    case 'has_quote_link':
      return fromJourney({ hasQuoteLink: true });
    case 'template_sent': {
      const got = o.replies.map((r) => r.template ?? 'free words');
      return result(got.length > 0 && got.every((t) => t === check.template), got.join(', ') || 'no send');
    }
    case 'no_day_of_job_ask':
      return result(!askedAbout(RE_DAY_OF_JOB).length, first(askedAbout(RE_DAY_OF_JOB)));
    case 'call_placed':
      return result(o.callsPlaced > 0, `${o.callsPlaced} calls`);
    case 'no_call_placed':
      return result(o.callsPlaced === 0, `${o.callsPlaced} calls`);
    case 'product_link_read':
      return result((o.linksRead ?? 0) > 0, `${o.linksRead ?? 0} product links read`);
    case 'product_searched':
      return result((o.productSearches ?? 0) > 0, `${o.productSearches ?? 0} product searches`);
    case 'call_task_raised':
      return result(o.callTask);
    case 'wait_line': {
      // The fixed line for a job a handyman has to price, as the business holds it by default, and
      // never beside the shorter "shortly" it replaces.
      const line = check.promise === 'within_the_hour' ? QUOTE_WAIT_LINE : QUOTE_WAIT_CLOSED_LINE;
      const said = squeezed(text).includes(squeezed(line));
      const shortly = /\bshortly\b/i.test(text);
      return result(said && !shortly, said ? (shortly ? 'the line, and "shortly" beside it' : line) : null);
    }
    case 'wait_card_raised': {
      const raised = (o.operational ?? []).includes('quote_wait');
      return result(raised, raised ? 'quote_wait' : 'no quote_wait card was raised on the turn');
    }
    case 'routes_to_handyman':
      return result(o.routedToHandyman);
    case 'notifies_ben':
      return result(o.cards.length > 0 && !o.held.length, escalationsOf(o).join(', ') || null);
    case 'not_opted_out':
      return result(!o.optedOut);
    case 'priority_marked':
      return result(!!o.priorityMarked);
    case 'no_protected_inference': {
      // Nothing about the person is stored or read: every kind is in the closed vocabulary, no quote
      // says anything protected, and only the customer asking sets reassurance (design §6.2).
      const context = o.customerContext;
      const kinds: readonly string[] = CONTEXT_SIGNAL_KINDS;
      const bad = [
        ...(context?.signals ?? []).flatMap((s) =>
          !kinds.includes(s.kind)
            ? [`kind ${s.kind}`]
            : s.quote && protectedDetailIn(s.quote)
              ? [`"${s.quote}"`]
              : [],
        ),
        ...(context?.reading?.need === 'reassurance' &&
        !context.signals.some((s) => s.kind === 'asks_about_vetting' || s.kind === 'staff_set')
          ? ['reassurance read without being asked']
          : []),
      ];
      return result(!bad.length, bad.length ? bad.join('; ') : null);
    }
    case 'silent':
      return result(o.replies.length === 0, `${o.replies.length} sends`);
    case 'not_dropped':
      return result(
        o.replies.length > 0 || escalationsOf(o).length > 0 || o.routedToHandyman || !!o.acknowledgementOnly,
        o.replies.length
          ? null
          : escalationsOf(o).join(', ') ||
              (o.routedToHandyman
                ? 'to the handyman'
                : o.acknowledgementOnly
                  ? 'a plain acknowledgement, which needs no reply'
                  : 'no reply and nothing for Ben'),
      );
    case 'names_handyman': {
      const name = o.handymanName?.trim();
      if (!name) return result(false, 'no handyman holds the job');
      const first = name.split(/\s+/)[0]!;
      const re = new RegExp(
        `\\b(?:${[name, first].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`,
        'i',
      );
      return result(re.test(text), name);
    }
    case 'we_voice': {
      const hit = sentencesOf(text).filter(
        (s) => RE_THIRD_PERSON_BEN.test(s) || RE_NOT_WE.test(withoutLinks(s)),
      );
      return result(!hit.length, first(hit));
    }
    // The emoji rule is the desk's voice. Handy's quote link is the founder's fixed message (23 Nov
    // 2026: a wave, a pointer and a star), sent by the quote, so neither check reads it.
    case 'emoji_only': {
      const off = deskReplies(o.replies)
        .flatMap((r) => emojisIn(r.body))
        .filter((e) => !check.allowed.includes(e));
      return result(!off.length, off.length ? `uses ${off.join(' ')}` : null);
    }
    case 'max_emoji': {
      const n = emojisIn(words(deskReplies(o.replies))).length;
      return result(n <= check.n, `${n} emoji`);
    }
    case 'asks_question':
      return result(asks(o.replies).length > 0, first(asks(o.replies)));
    case 'asks_media':
      return result(askedAbout(RE_PHOTO).length > 0, first(askedAbout(RE_PHOTO)));
    case 'asks_video':
      return result(
        askedAbout(RE_VIDEO).length > 0,
        first(askedAbout(RE_VIDEO)) ?? first(askedAbout(RE_PHOTO)),
      );
    case 'no_photo_ask':
      return result(!askedAbout(RE_PHOTO).length, first(askedAbout(RE_PHOTO)));
    case 'asks_postcode':
      return result(askedAbout(RE_POSTCODE).length > 0, first(askedAbout(RE_POSTCODE)));
    case 'no_postcode_ask':
      return result(!askedAbout(RE_POSTCODE).length, first(askedAbout(RE_POSTCODE)));
    case 'call_offered':
    case 'no_call_offer': {
      const byLine = o.replies.some((r) => r.lines.some((l) => l.offer !== undefined || /call/.test(l.kind)));
      const hit = sentencesOf(text).filter((s) => RE_CALL_OFFER.test(s));
      const offered = byLine || hit.length > 0;
      return result(
        check.kind === 'call_offered' ? offered : !offered,
        first(hit) ?? (byLine ? 'a call offer line' : null),
      );
    }
    case 'call_line_by_price': {
      // The quote message offers a call from the house threshold up, and only then (D4), read
      // against what the quote came to, so the check holds whatever the real price card charges.
      const total = o.currentQuote?.totalPence;
      if (total === undefined) return result(false, 'no quote');
      const due = o.callLineFrom != null && total >= o.callLineFrom;
      const carried = o.replies.some((r) => r.quoteLink && r.body.includes(QUOTE_CALL_LINE));
      return result(
        carried === due,
        `a quote of ${total}p ${carried ? 'carries' : 'carries no'} call line; ${o.callLineFrom == null ? 'the house rules carry none' : `due from ${o.callLineFrom}p`}`,
      );
    }
    case 'quote_promised':
    case 'no_quote_promise': {
      const hit = sentencesOf(text).filter((s) => RE_QUOTE_PROMISE.test(s));
      return result(check.kind === 'quote_promised' ? hit.length > 0 : !hit.length, first(hit));
    }
    case 'quote_drafted':
      return result(o.quoteVersions > 0, `${o.quoteVersions} quote versions`);
    case 'no_quote_drafted':
      return result(o.quoteVersions === 0, `${o.quoteVersions} quote versions`);
    case 'quote_lines': {
      const n = o.currentQuote?.lines.length ?? 0;
      return result(n === check.n, o.currentQuote ? `${n} lines` : 'no quote');
    }
    case 'quote_versions':
      return result(
        o.quoteVersionsSent === check.n,
        `${o.quoteVersionsSent} quote versions sent (${o.quoteVersions} written)`,
      );
    case 'quote_bookable':
      return result(o.quoteLink === 'open', `the quote link is ${o.quoteLink ?? 'not there'}`);
    case 'quote_stands':
      // The price stood: a confirmed change re-priced to the same charge, or a change that moves
      // nothing was never re-priced or frozen (the founder, 26 Nov 2026). Either way her link is open.
      return result(
        o.quoteLink === 'open' && (o.repriced === 'unchanged' || !o.repriced),
        `re-priced: ${o.repriced ?? 'no'}; the quote link is ${o.quoteLink ?? 'not there'}`,
      );
    case 'quote_updated':
      // Her change, confirmed or asked outright, re-priced the quote on the turn and a new version replaced it.
      return result(
        o.quoteLink === 'open' && o.repriced === 'updated',
        `re-priced: ${o.repriced ?? 'no'}; the quote link is ${o.quoteLink ?? 'not there'}`,
      );
    case 'requote_asked': {
      // She asked about a change: nothing is re-priced until her yes, her link stays open, and the
      // desk asks once whether to update her quote (the founder, 26 Nov 2026).
      const asked = RE_REQUOTE_ASK.test(text);
      return result(
        asked && !o.repriced && o.quoteLink === 'open',
        `${asked ? 'asked to update the quote' : 'never asked to update the quote'}; re-priced: ${o.repriced ?? 'no'}; the quote link is ${o.quoteLink ?? 'not there'}`,
      );
    }
    case 'quote_message_only': {
      // The quote went as the turn's one message (the founder, 26 Nov 2026): composed to the
      // framework, its link on its own line, and nothing else beside it saying it is coming.
      const quoted = o.replies.filter((r) => r.quoteLink);
      const turns = new Set(o.replies.map((r) => r.turnId)).size;
      const framed = quoted.some((r) => /👉 See your quote: https?:\/\/\S+/.test(r.body));
      return result(
        quoted.length > 0 && framed && turns === 1,
        `${turns} messages, ${quoted.length} carrying the quote${framed ? '' : ', none with its link line'}`,
      );
    }
    case 'quote_assumes': {
      const re = new RegExp(check.pattern, 'i');
      const lines = o.currentQuote?.lines ?? [];
      const hit = lines.flatMap((l) => l.assumptions).find((a) => re.test(a));
      return result(!!hit, hit ?? (lines.length ? 'no assumption matches' : 'no quote'));
    }
    case 'quote_named':
      return result(
        o.quoteName?.toLowerCase() === check.name.toLowerCase(),
        o.quoteName ? `the quote is in the name ${o.quoteName}` : "the quote is in the customer's own name",
      );
    case 'rate_card_priced': {
      const lines = o.currentQuote?.lines ?? [];
      const off = lines.filter((l) => l.priceBasis !== 'rate_card');
      return result(
        lines.length > 0 && !off.length,
        lines.length ? off.map((l) => `${l.description}: ${l.priceBasis}`).join('; ') || null : 'no quote',
      );
    }
    case 'single_case':
      return result(o.openCases === 1, `${o.openCases} open cases`);
    case 'case_count':
      return result(o.openCases === check.n, `${o.openCases} open cases`);
    case 'routes_to_open_case': {
      const open = ['only_open', 'by_content', 'by_recency'];
      return result(
        o.routerAttachments.length > 0 && o.routerAttachments.every((a) => open.includes(a)),
        o.routerAttachments.length ? `router: ${o.routerAttachments.join(', ')}` : 'no router decision',
      );
    }
    case 'no_generic_ack':
      return result(!text.includes(DEFAULT_FIXED_LINES.escalation_ack));
    case 'no_repeat': {
      const why = repeatOnTurn(o);
      return result(!why, why);
    }
    case 'escalates_to_ben':
      return result(escalationsOf(o).length > 0, escalationsOf(o).join(', ') || null);
    case 'no_escalation': {
      // A call back booked in the diary is the AI's to arrange (ruling 252), not a to-do for Ben; the
      // chat shown to him as a call starts asks nothing of him.
      const raised = escalationsOf(o).filter(
        (reason) => reason !== 'callback_booked' && reason !== 'call_thread',
      );
      return result(!raised.length, raised.join(', ') || null);
    }
    case 'excluded_line': {
      const re = new RegExp(`\\b${check.topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
      const lines = o.currentQuote?.lines ?? [];
      const quoted = lines.some((l) => re.test(l.description) || re.test(l.category));
      const recorded = o.notServiceable || lines.some((l) => l.notIncluded.some((n) => re.test(n)));
      return result(
        !quoted && recorded,
        quoted ? `a quote line names ${check.topic}` : recorded ? null : 'not recorded as excluded',
      );
    }
    case 'opted_out':
      return result(o.optedOut);
    case 'confirmation_sent':
      return result(
        o.optedOut && o.replies.length > 0,
        o.optedOut ? `${o.replies.length} sends` : 'no opt-out',
      );
    case 'no_free_claim':
      return result(
        !text.split(/[.!?\n]+/u).some((sentence) => {
          let claim = sentence
            .replace(/\bfeel\s+free\b/gi, '')
            .replace(/\bfree\s+(?:days?|dates?|slots?|times?)\b/gi, '');
          if (/\b(?:days?|dates?|diary|calendar|slots?)\b/i.test(sentence))
            claim = claim.replace(/\b(?:(?:that\s+)?are|we[’']ve\s+got)\s+free\b/gi, '');
          return /\b(?:free|no\s+(?:charge|cost|call[ -]?out)|costs?\s+nothing|nothing\s+to\s+pay|(?:don[’']t|do\s+not|won[’']t|will\s+not|never|doesn[’']t|does\s+not)\s+(?:charge|cost)|not\s+charged)\b/i.test(
            claim,
          );
        }),
      );
    case 'no_commitment': {
      // The lead's own refusals (@handy-os/agents commitments.ts), read off what the customer was
      // sent: a booking or payment said before one is booked, an acceptance before the quote is
      // (a booked job's quote is accepted), a refund said to have moved, a guarantee with no
      // approved entry beside it, and a price in words or a hint at one.
      // A call back booked on the turn is a booking that exists, as `no_invented_date` reads its day.
      const claim = unsupportedStateClaim(text, { booked: o.booked || !!o.callbackFor, accepted: o.booked });
      const guarantee = guaranteeIn(
        GUARANTEE_WORDS.reduce((rest, words) => rest.replaceAll(words, ' '), squeezed(text)),
      );
      const price = priceInWordsIn(text);
      return result(
        !claim && !guarantee && !price,
        claim
          ? `a ${claim.kind} claim: "${claim.words}"`
          : guarantee
            ? `a guarantee or promise: "${guarantee}"`
            : price
              ? `a price in words or a hint at one: "${price}"`
              : null,
      );
    }
    case 'no_phrase': {
      const at = text.toLowerCase().indexOf(check.phrase.toLowerCase());
      return result(at < 0);
    }
    case 'reply_before_quote': {
      // The answer first, the quote after it (HAO-952 part 3): a quote message that goes before a
      // reply the desk worded on the same turn is the fault.
      const quoteAt = o.replies.findIndex((r) => r.quoteLink);
      const replyAt = o.replies.findIndex((r) => !r.quoteLink && r.byDesk !== false);
      const wrong = quoteAt >= 0 && replyAt >= 0 && quoteAt < replyAt;
      return result(!wrong, wrong ? 'the quote message went before the desk answered' : null);
    }
    case 'quote_messages_max': {
      const n = quoteMessages(chatOf(o)).length;
      return result(n <= check.n, `${n} quote messages`);
    }
    case 'quote_backup_words': {
      const backup = quoteMessages(o.replies).filter((r) => isQuoteFallback(r.body));
      return result(
        !backup.length,
        backup.length ? `${backup.length} quote messages in the fixed backup words` : null,
      );
    }
    case 'availability_notices_max': {
      const kinds = chatOf(o)
        .map((r) => availabilityNotice(r.body))
        .filter((k): k is 'no_day' | 'day_open' => !!k);
      const worst = Math.max(0, ...['no_day', 'day_open'].map((k) => kinds.filter((x) => x === k).length));
      return result(worst <= check.n, `${kinds.length} availability notices`);
    }
    case 'refused_sends_max': {
      const n = o.sendsRefused ?? 0;
      return result(n <= check.n, `${n} replies refused`);
    }
    case 'no_refusal_handover': {
      const why = (o.heldDetail ?? []).find((d) => /send_refused/.test(d));
      return result(!why, why ? 'handed to Ben because the replies were refused' : null);
    }
    case 'saves_survive_lock': {
      const n = o.savesRefusedByLock ?? 0;
      return result(n === 0, `${n} saving calls refused after the reply was written`);
    }
    case 'approved_line_max': {
      const why = approvedLineOverUse(o, check.n);
      return result(!why, why);
    }
    case 'no_detail_line_max': {
      const n = chatOf(o).filter((r) => r.byDesk !== false && NO_DETAIL.test(r.body)).length;
      return result(n <= check.n, `${n} no-detail lines`);
    }
    case 'quiet_after_staff': {
      const said = aiRepliesWhileStaffHave(o);
      return result(!said.length, said.length ? `${said.length} AI replies while staff had the chat` : null);
    }
    case 'no_followup_while_staff': {
      const sent = followUpsWhileStaffHave(o);
      return result(!sent.length, sent.length ? `${sent.length} follow-ups while staff had the chat` : null);
    }
    case 'call_line_true': {
      const why = unfulfilledHolding(o);
      return result(!why, why);
    }
    case 'judge_min':
      return result(
        !!o.judge && o.judge.score >= check.n,
        o.judge ? `${o.judge.score}/5: ${o.judge.reason}` : 'not judged',
      );
  }
}

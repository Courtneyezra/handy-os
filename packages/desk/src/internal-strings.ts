/**
 * What the desk knows is its own: every handle and every internal token this conversation carries,
 * so the disclosure guard can refuse a reply that repeats one back to a customer.
 *
 * WHY THIS EXISTS. On 24 Sep 2026 a delivered reply read "It's £159.00 for the tap, fact
 * fact_959e... says": an internal fact id inside a price sentence, past all eleven guards. The one
 * string that leaked is caught by `RE_RECORD_ID` (guards.ts), which matches the `<prefix>_<uuid>`
 * shape alone. That leaves the class open - another fact id, a run id, a row key, a thread id, an
 * internal status token, a file path - because the guard set had no notion of "this is our
 * plumbing, not our words". This file is that notion.
 *
 * HOW "INTERNAL IDENTIFIER" IS DEFINED, and it is the whole point: BY PROVENANCE, NOT BY GRAMMAR.
 * A handle is internal because THIS CONVERSATION MINTED IT or THIS CODE DECLARED IT, and it is
 * read straight off the case file. Nothing here asks whether a word of the reply "looks like an
 * id". That distinction is not stylistic. Three grammar heuristics on money each hid a real price
 * in the week to 24 Sep 2026, and they hid it for the same reason every time: a heuristic decides
 * about text it has never seen, so its characteristic failure is a FALSE POSITIVE that swallows
 * something true. A membership test decides only whether a word of the reply IS a string the desk
 * itself produced. Its characteristic failure is a FALSE NEGATIVE - a handle the set left out -
 * which is visible, testable, and closed by adding the source, never by relaxing the test. A price
 * is not a member of this set and can never become one.
 *
 * WHAT IS DELIBERATELY NOT IN THE SET. Values, never handles: a fact's value, a party's name, a
 * held item's `asked` (the customer's own words), `Missing.name` (a tool or row named "in a few
 * words"), a quote link. The set is ids, refs, keys and declared tokens only.
 *
 * TWO KINDS OF HANDLE, because only one of them can collide with English. A MINTED handle is an
 * opaque reference a machine produced: a uuid, a nanoid slug, a ULID run id, a provider's message
 * id. An AUTHORED handle is a word someone chose: a fact key, a stage, an intent, a lane, a hold
 * reason, a knowledge row's slug. `customer`, `location`, `postcode`, `scheduling` and `insured`
 * are all authored handles and all ordinary English, so an authored handle is checked only where
 * it carries a character that is not a letter - and a minted one is checked whatever it spells,
 * because it was never chosen. What that costs is one number rather than a hope: a `nanoid(8)`
 * over its 64-character alphabet spells an eight-letter English word about 6 times in 10 billion.
 *
 * THE OTHER NARROWING is `carriedHandle`, which ignores an occurrence inside a link. This is not
 * caution: a `quote_line` fact's `quoteRef` IS the quote's slug (quoting/quote-record.ts), and the
 * address the customer opens is `/quote/<slug>`, so a membership test that did not know about
 * links would refuse every quote delivery the desk sends. The slug stays in the set, because a
 * bare slug in prose is still plumbing; only its ride inside the link is allowed, and only inside
 * it - "near a link" would be a hole the size of the leak.
 *
 * Both narrowings are exercised in `internal-strings.test.ts`, with what each gives up named, so
 * a gap is visible rather than assumed away.
 */
import {
  ASK_SUBJECTS,
  INTENTS,
  MISSING_KINDS,
  STAGES,
  type ApproverSlot,
  type CaseFile,
  type Fact,
  type FactSource,
  type Flag,
  type HeldItem,
  type HoldRelease,
  type IntentChange,
  type Job,
  type LedgerEntry,
  type MediaDescriptionRecord,
  type Missing,
  type ModelCallRecord,
  type Party,
  type RouteRecord,
  type RunFailure,
  type RunRecord,
  type SendRecord,
  type StageChange,
  type Turn,
  type TurnAmendment,
  type TurnMedia,
  type TurnWait,
} from './case-file';
import { GUARD_NAMES } from './desk-types';
import { LANES } from './lane-registry';
import { CONTINUITIES, HOLD_EXCEPTIONS, PARTIES, type HeldAsk } from './route-types';
import { heldKindOf } from './hold-reasons';

/**
 * The catalogues the code declares, as against the handles a conversation mints. They are in the
 * set whether or not this file happens to carry one, because the composer is told the turn's kind,
 * its subjects and its exceptions on every brief, and a subject the router read is a token of ours
 * even on the run where nothing stored it. Every one of these is a `as const` list, so a token
 * added to a catalogue is covered the moment it is added.
 */
let declared: readonly string[] | null = null;
function declaredTokens(): readonly string[] {
  // Read on first use, not at module load: guards.ts sits in an import cycle with the router,
  // and a catalogue spread at load time is empty on whichever side of the cycle loads first.
  return (declared ??= [
    ...INTENTS,
    ...STAGES,
    ...ASK_SUBJECTS,
    ...MISSING_KINDS,
    ...GUARD_NAMES,
    ...LANES,
    ...HOLD_EXCEPTIONS,
    ...CONTINUITIES,
    ...PARTIES,
  ]);
}

/** What else the guard knows about this send, beyond the file: the rows and quotes it was given. */
export interface HandleSources {
  kbIds?: readonly string[];
  kbRowIds?: readonly string[];
  liveQuoteRefs?: ReadonlySet<string>;
}

/**
 * WHERE EVERY STRING ON THE FILE COMES FROM: the census the set is read off, in the shape of
 * server/scrub/plan.ts. `minted` is an opaque reference a machine produced; `authored` a token
 * somebody chose; `value` is not a handle and never enters the set; `nested` is a field whose own
 * shape has its own table below. A field is classified by where its string COMES FROM, never by
 * what it looks like. Every table is keyed by every field of its record, so a field added to the
 * interface does not compile until it is classified here, and `internalHandles` reads the set off
 * these tables, so the census and the walk cannot drift. `read` is for a field whose handles are
 * not simply its string or its strings.
 *
 * Twice a string taken for a handle turned out to be somebody's words, each found by auditing a
 * neighbour: `Turn.unopened`, what the customer would call what they sent, now `value`; and a
 * knowledge row's id, built from the topic Ben types, which stays `authored` and is kept from
 * colliding with his own words by guards.ts `checkDisclosure` reading the desk's own words only.
 */
export type Provenance = 'minted' | 'authored' | 'value' | 'nested';
type Handles = readonly (string | null | undefined)[];
export interface Classified<V> {
  kind: Provenance;
  why: string;
  read?: (v: NonNullable<V>) => Handles;
}
export type Census<T> = { [K in keyof T]-?: Classified<T[K]> };

type Variant<U, K> = Extract<U, { kind: K }>;
const slotIds = (a: ApproverSlot): Handles => [a.id, a.kind === 'rules' ? a.then.id : null];

export const CASE_FILE: Census<CaseFile> = {
  homes: {
    kind: 'minted',
    why: 'the id of each home the person rents; its address and past repairs are values',
    read: (homes) => homes.map((home) => home.propertyId),
  },
  landlord: {
    kind: 'minted',
    why: 'the id of each home the landlord lets; the rest of their record is what the desk tells them',
    read: (record) => record.homes.map((home) => home.propertyId),
  },
  landlordAsk: {
    kind: 'minted',
    why: 'the home, file and message of the change they were asked about; the line is said to them',
    read: ({ change, turnId }) => [
      change.propertyId,
      turnId,
      ...(change.kind === 'paper' ? Object.values(change.source) : []),
    ],
  },
  landlordDone: {
    kind: 'minted',
    why: 'the message their yes came in; what was done is said to them',
    read: ({ turnId }) => [turnId],
  },
  landlordAccount: { kind: 'value', why: 'whether the conversation is about their own record' },
  letHome: {
    kind: 'minted',
    why: 'the id of the home the work is at; its address is a value',
    read: (home) => [home.propertyId],
  },
  letHomeElsewhere: { kind: 'value', why: 'whether they said guessed let-home work is somewhere else' },
  requests: {
    kind: 'minted',
    why: 'request identity, source turn and evidence ids; words are customer values',
    read: (requests) =>
      requests.flatMap((q) => [
        q.id,
        q.turnId,
        ...q.sourceTurnIds,
        q.evidenceId,
        q.supersededByTurnId ?? null,
      ]),
  },
  briefCompletedAt: { kind: 'minted', why: 'the turn on which the brief first became complete' },
  scopeReviewTurnId: { kind: 'minted', why: 'source turn of a pending scope amendment' },
  requoteAskedTurnId: { kind: 'minted', why: 'source turn of a change the desk asked her to confirm' },
  requoteChange: {
    kind: 'value',
    why: 'the work a pending quote change adds, in her words as the router read them',
  },
  contactRevision: { kind: 'minted', why: 'the persisted contact-control event id' },
  contactJobId: { kind: 'minted', why: 'the job this desk turn addresses' },
  id: { kind: 'minted', why: "the case file's own id" },
  openedAt: { kind: 'value', why: 'a time' },
  parties: { kind: 'nested', why: 'PARTY' },
  turns: { kind: 'nested', why: 'TURN' },
  stage: { kind: 'authored', why: 'a stage of the declared catalogue' },
  stageHistory: { kind: 'nested', why: 'STAGE_CHANGE' },
  facts: { kind: 'nested', why: 'FACT' },
  ledger: { kind: 'nested', why: 'LEDGER_ENTRY' },
  held: { kind: 'nested', why: 'HELD_ITEM' },
  releases: { kind: 'nested', why: 'HOLD_RELEASE' },
  flags: { kind: 'nested', why: 'FLAG' },
  intent: { kind: 'authored', why: 'an intent of the declared catalogue' },
  intentHistory: { kind: 'nested', why: 'INTENT_CHANGE' },
  routes: { kind: 'nested', why: 'ROUTE_RECORD' },
  amendments: { kind: 'nested', why: 'TURN_AMENDMENT' },
  scopingFrom: { kind: 'value', why: 'a count of turns' },
  job: { kind: 'nested', why: 'JOB' },
  sends: { kind: 'nested', why: 'SEND_RECORD' },
  sentRunIds: { kind: 'minted', why: 'run ids' },
  refusedSends: { kind: 'minted', why: 'gate keys' },
  runs: { kind: 'nested', why: 'RUN_RECORD' },
  waits: { kind: 'nested', why: 'TURN_WAIT' },
  turnQuestions: {
    kind: 'minted',
    why: "the turns whose questions are kept: turn ids; the questions are the customer's words, not read",
    read: (kept) => kept.map((k) => k.turnId),
  },
  callAskedAt: { kind: 'value', why: 'a time' },
  callbackOwedAt: { kind: 'value', why: 'a time' },
  scopingCall: {
    kind: 'minted',
    why: "the staff-call route's turn id; the trigger is a closed word, the time a value, and the gap's key and detail are the quote gate's words for staff, not read",
    read: (c) => [c.turnId],
  },
  callOffer: {
    kind: 'minted',
    why: "the call offer: its turn and bridge ids; state, menu visibility, slots and times are values, and its details are the desk's words, not read",
    read: (o) => [o.offeredTurnId, o.bridgeId, ...o.history.map((h) => h.turnId)],
  },
  gateReopen: {
    kind: 'minted',
    why: "the reopened gate's draft version id; its field keys are the facts' keys, and a label is the taxonomy's or the quoter's words, not read",
    read: (r) => [r.versionId],
  },
  gateReopens: { kind: 'value', why: 'a count of reopens' },
  benMarkedScoped: {
    kind: 'minted',
    why: "Ben's mark that the case is scoped: the actor who made it; the time is a value",
    read: (m) => [m.by],
  },
  tailoring: {
    kind: 'value',
    why: 'the placement in the tailoring test: a closed version word and the time it was made, nothing the customer wrote',
  },
  context: {
    kind: 'minted',
    why: "the customer context: its signals' and marks' ids, the turns and marks they cite and who made them; kinds and axis values are the declared vocabulary, and a quote is the customer's words, not read",
    read: (c) => [
      ...c.signals.flatMap((s) => [
        s.id,
        s.by,
        s.source.kind === 'staff' ? s.source.markId : s.source.kind === 'thread' ? s.source.turnId : null,
      ]),
      ...c.marks.flatMap((m) => [m.id, m.by]),
    ],
  },
};

export const PARTY: Census<Party> = {
  personId: { kind: 'minted', why: "the Person's id" },
  role: { kind: 'authored', why: 'a role the identity code names' },
  name: { kind: 'value', why: 'what the person is called' },
  canonical: { kind: 'authored', why: 'the key form the desk writes an address in, `phone:` or `email:`' },
  channels: {
    kind: 'value',
    why: "the customer's own addresses, which a reply may give back to them; the email thread's header ids ride here and are never in the brief",
  },
  prefersText: { kind: 'value', why: 'a flag' },
  alreadyRung: { kind: 'value', why: 'a flag' },
  callOffered: { kind: 'value', why: 'a flag' },
  control: {
    kind: 'authored',
    why: 'the approver in control; the reason is their own words, not read',
    read: (c) => [c.approver],
  },
  companyName: { kind: 'value', why: 'the company the customer named' },
};

export const TURN: Census<Turn> = {
  id: { kind: 'minted', why: "the turn's id" },
  at: { kind: 'value', why: 'a time' },
  channel: { kind: 'authored', why: 'a channel kind' },
  direction: { kind: 'authored', why: 'inbound or outbound' },
  partyId: { kind: 'minted', why: "a Person's id" },
  kind: { kind: 'authored', why: 'a turn kind' },
  body: { kind: 'value', why: "the customer's or the desk's own words" },
  media: { kind: 'nested', why: 'TURN_MEDIA' },
  runId: { kind: 'minted', why: 'a run id' },
  approver: { kind: 'authored', why: "the sender registry's approver, or `human:` and the person" },
  sentAs: { kind: 'authored', why: "which person wrote it: 'handyman' or absent" },
  burst: { kind: 'minted', why: 'turn ids' },
  answers: { kind: 'minted', why: 'turn ids' },
  requestIds: { kind: 'minted', why: 'request ids' },
  nudgeFromTurnId: { kind: 'minted', why: 'the turn id that prompted the nudge' },
  callId: { kind: 'minted', why: 'a `calls` row id' },
  deliveryId: { kind: 'minted', why: "a provider's delivery id" },
  customerId: { kind: 'minted', why: 'a service_clients id' },
  handledBy: { kind: 'minted', why: 'the run id that handled the delivery' },
  providerMessageId: { kind: 'minted', why: "a provider's message id" },
  twilioMessageSid: { kind: 'minted', why: "Twilio's id for an inbound WhatsApp message" },
  mediaFailed: { kind: 'value', why: 'a count' },
  voicemail: { kind: 'value', why: 'a flag' },
  voiceNotes: { kind: 'value', why: 'a count' },
  unopened: {
    kind: 'value',
    why: "what the customer would call what they sent ('voice note', 'document'), which the reply is meant to say",
  },
};

export const TURN_MEDIA: Census<TurnMedia> = {
  id: { kind: 'minted', why: "the media's id" },
  kind: { kind: 'authored', why: 'image or video' },
  mime: { kind: 'value', why: 'the file type as the provider reported it, a public name' },
  path: { kind: 'minted', why: 'a stored file path' },
  url: { kind: 'value', why: 'an address, which the guard never reads as a handle' },
  description: { kind: 'nested', why: 'MEDIA_DESCRIPTION' },
  stored: { kind: 'authored', why: 'durable or local_only' },
  restored: { kind: 'minted', why: 'the url the file was restored from', read: (r) => [r.from] },
};

export const MEDIA_DESCRIPTION: Census<MediaDescriptionRecord> = {
  kind: { kind: 'authored', why: 'image or video' },
  description: { kind: 'value', why: 'what the model saw, in words' },
  confidence: { kind: 'authored', why: 'low, medium or high' },
  model: { kind: 'authored', why: 'a model id the code names' },
  at: { kind: 'value', why: 'a time' },
};

export const FACT: Census<Fact> = {
  id: { kind: 'minted', why: "the fact's id: the one that leaked on 24 Sep 2026" },
  key: { kind: 'authored', why: 'a fact key the desk chose' },
  value: { kind: 'value', why: 'what the fact says' },
  source: { kind: 'nested', why: 'FACT_SOURCE' },
  at: { kind: 'value', why: 'a time' },
  by: { kind: 'authored', why: 'the lane that wrote it' },
  confidence: { kind: 'value', why: 'a number from 0 to 1' },
};

const SOURCE_KIND = { kind: 'authored', why: 'the source kind' } as const;
export const FACT_SOURCE: { [K in FactSource['kind']]: Census<Variant<FactSource, K>> } = {
  thread: {
    kind: SOURCE_KIND,
    turnId: { kind: 'minted', why: 'a turn id' },
    sourceTurnIds: { kind: 'minted', why: 'source turn identities' },
    carried: { kind: 'value', why: 'a flag' },
    callConfirmed: { kind: 'value', why: 'live call facts confirmed for the handoff' },
  },
  quote_line: {
    kind: SOURCE_KIND,
    quoteRef: { kind: 'minted', why: "the quote's slug" },
    line: { kind: 'value', why: "the quote line's title, as the customer sees it" },
  },
  knowledge_base: {
    kind: SOURCE_KIND,
    entryId: { kind: 'authored', why: 'a row id built from the topic Ben typed (`slugFor`)' },
  },
  customer_record: {
    kind: SOURCE_KIND,
    customerId: { kind: 'minted', why: 'a service_clients id' },
    field: { kind: 'authored', why: 'a record field the code names' },
  },
  diary: { kind: SOURCE_KIND, rowId: { kind: 'minted', why: 'a diary row id' } },
  media_description: {
    kind: SOURCE_KIND,
    turnId: { kind: 'minted', why: 'a turn id' },
    mediaId: { kind: 'minted', why: 'a media id' },
  },
  seed: { kind: SOURCE_KIND, note: { kind: 'value', why: 'words about where a seeded fact came from' } },
  person_context: {
    kind: SOURCE_KIND,
    personId: { kind: 'minted', why: "a Person's id" },
    item: { kind: 'authored', why: 'what kind of earlier item' },
    ref: { kind: 'minted', why: "the earlier item's id" },
    viaKey: { kind: 'authored', why: 'the key form the desk writes an address in' },
    viaChannel: { kind: 'authored', why: 'a channel kind' },
  },
};

export const LEDGER_ENTRY: Census<LedgerEntry> = {
  subject: { kind: 'authored', why: 'an ask subject' },
  askedAt: { kind: 'value', why: 'a time' },
  answeredAt: { kind: 'value', why: 'a time' },
  thankedAt: { kind: 'value', why: 'a time' },
  askedTurnId: { kind: 'minted', why: 'a turn id' },
  answeredTurnId: { kind: 'minted', why: 'a turn id' },
  thankedTurnId: { kind: 'minted', why: 'a turn id' },
  askCount: { kind: 'value', why: 'a count' },
};

export const STAGE_CHANGE: Census<StageChange> = {
  from: { kind: 'authored', why: 'a stage' },
  to: { kind: 'authored', why: 'a stage' },
  at: { kind: 'value', why: 'a time' },
  why: { kind: 'value', why: "the desk's words about the move" },
  approver: { kind: 'authored', why: '`human:` and the person who closed it' },
  words: { kind: 'value', why: 'what that person typed' },
  staleQuote: { kind: 'value', why: 'a flag' },
  reopened: { kind: 'value', why: 'a flag' },
};

export const MISSING: Census<Missing> = {
  kind: { kind: 'authored', why: 'tool, row, lane or rule' },
  name: { kind: 'value', why: 'the tool, row or lane named in a few words' },
};

const OPT_OUT_REVIEW: Census<NonNullable<HeldItem['optOutReview']>> = {
  sourceTurnIds: { kind: 'minted', why: 'source turn identities' },
  proposedKind: { kind: 'authored', why: 'the communication classification' },
  confidence: { kind: 'value', why: 'model confidence' },
  threshold: { kind: 'value', why: 'the classification threshold' },
};

export const HELD_ITEM: Census<HeldItem> = {
  modelFailure: {
    kind: 'value',
    why: "the HTTP status the provider refused the turn's model call with, and a flag",
  },
  optOutReview: { kind: 'nested', why: 'OPT_OUT_REVIEW' },
  scopeReview: {
    kind: 'minted',
    why: 'authoritative scope review provenance',
    read: (review) => [review.jobId, review.sourceTurnId, ...review.versionIds],
  },
  staffSuggestion: {
    kind: 'minted',
    why: 'the id of the staff take a draft reply was written under',
    read: (draft) => [draft.holdId],
  },
  requestId: { kind: 'minted', why: 'source request identity' },
  id: { kind: 'minted', why: "the held item's id" },
  asked: { kind: 'value', why: "the customer's words for the part held" },
  reason: { kind: 'value', why: 'why it is held, in words' },
  approver: { kind: 'authored', why: 'the approver slot', read: slotIds },
  since: { kind: 'value', why: 'a time' },
  missing: { kind: 'nested', why: 'MISSING' },
  exception: { kind: 'authored', why: 'a hold exception' },
  turnId: { kind: 'minted', why: 'a turn id' },
  notes: { kind: 'value', why: 'what the desk said about the item' },
  failures: { kind: 'value', why: 'the guard failures, in words' },
  onTop: { kind: 'value', why: 'a flag' },
  kept: {
    kind: 'authored',
    why: 'the approver slot that marked it to keep, and a time',
    read: (k) => slotIds(k.approver),
  },
  proposal: {
    kind: 'minted',
    why: 'the run and send key of a reply held for approval, and its template; its words are a value',
    read: (p) => [p.runId, p.key, p.unansweredSince, p.template?.id, ...(p.sources ?? [])],
  },
};

export const FLAG: Census<Flag> = {
  id: { kind: 'minted', why: "the flag's id" },
  at: { kind: 'value', why: 'a time' },
  kind: { kind: 'authored', why: 'held or refused_reply' },
  itemId: { kind: 'minted', why: "a held item's id" },
  asked: { kind: 'value', why: "the customer's words" },
  reason: { kind: 'value', why: 'why, in words' },
  missing: { kind: 'nested', why: 'MISSING' },
  turnId: { kind: 'minted', why: 'a turn id' },
};

export const HOLD_RELEASE: Census<HoldRelease> = {
  itemId: { kind: 'minted', why: "a held item's id" },
  turnId: { kind: 'minted', why: 'a turn id' },
  asksNothing: { kind: 'value', why: 'a flag' },
  approver: { kind: 'authored', why: 'the approver slot', read: slotIds },
  words: { kind: 'value', why: 'what the approver typed' },
  at: { kind: 'value', why: 'a time' },
  reason: { kind: 'value', why: 'why it was held, in words' },
  asked: { kind: 'value', why: "the customer's words" },
  turnsBefore: { kind: 'value', why: 'a count' },
  asksBefore: { kind: 'value', why: 'counts by ask subject, whose names the declared catalogue covers' },
};

export const INTENT_CHANGE: Census<IntentChange> = {
  from: { kind: 'authored', why: 'an intent' },
  to: { kind: 'authored', why: 'an intent' },
  turnId: { kind: 'minted', why: 'a turn id' },
  at: { kind: 'value', why: 'a time' },
};

export const ROUTE_RECORD: Census<RouteRecord> = {
  turnId: { kind: 'minted', why: 'a turn id' },
  messages: { kind: 'minted', why: 'turn ids' },
  at: { kind: 'value', why: 'a time' },
  intent: { kind: 'authored', why: 'an intent' },
  lanes: { kind: 'authored', why: 'lanes' },
  exceptions: { kind: 'authored', why: 'hold exceptions' },
  nets: { kind: 'authored', why: 'safety nets as the router names them' },
  reason: { kind: 'value', why: "the router's words" },
  continuity: { kind: 'authored', why: 'a continuity' },
  party: { kind: 'authored', why: 'a routed party' },
  held: { kind: 'nested', why: 'HELD_ASK' },
  asks: { kind: 'authored', why: 'intents' },
  priceNegotiation: { kind: 'value', why: 'a flag' },
  unnamed: {
    kind: 'authored',
    why: 'the intent, lane and outcome of the unnamed half',
    read: (u) => [u.intent, u.lane, u.what],
  },
  fallback: {
    kind: 'authored',
    why: 'the exception names the failed reading gave; its error text is a value, not read',
    read: (f) => f.named ?? [],
  },
};

export const HELD_ASK: Census<HeldAsk> = {
  intent: { kind: 'authored', why: 'an intent' },
  asked: { kind: 'value', why: "the customer's words" },
  why: { kind: 'authored', why: 'why no lane answered' },
};

export const TURN_AMENDMENT: { [K in TurnAmendment['kind']]: Census<Variant<TurnAmendment, K>> } = {
  transcript: {
    id: { kind: 'minted', why: "the amendment's id" },
    turnId: { kind: 'minted', why: 'a turn id' },
    at: { kind: 'value', why: 'a time' },
    kind: { kind: 'authored', why: 'the amendment kind' },
    body: { kind: 'value', why: 'the transcript' },
    by: { kind: 'authored', why: 'what wrote it' },
  },
  media_restored: {
    id: { kind: 'minted', why: "the amendment's id" },
    turnId: { kind: 'minted', why: 'a turn id' },
    at: { kind: 'value', why: 'a time' },
    kind: { kind: 'authored', why: 'the amendment kind' },
    mediaId: { kind: 'minted', why: 'a media id' },
    url: { kind: 'value', why: 'an address, which the guard never reads as a handle' },
    path: { kind: 'minted', why: 'a stored file path' },
    restored: { kind: 'minted', why: 'the url the file was restored from', read: (r) => [r.from] },
    by: { kind: 'authored', why: 'what wrote it' },
  },
};

export const MODEL_CALL: Census<ModelCallRecord> = {
  role: { kind: 'authored', why: 'which step made the call' },
  model: { kind: 'authored', why: 'a model id the code names' },
  effort: { kind: 'authored', why: 'low, medium or high' },
  inputTokens: { kind: 'value', why: 'a count' },
  outputTokens: { kind: 'value', why: 'a count' },
  cacheReadTokens: { kind: 'value', why: 'a count' },
  cacheWriteTokens: { kind: 'value', why: 'a count' },
  costPence: { kind: 'value', why: 'a cost' },
  durationMs: { kind: 'value', why: 'a duration' },
  audioSeconds: { kind: 'value', why: 'a duration' },
  caseId: { kind: 'minted', why: "the case file's id" },
  turnId: { kind: 'minted', why: 'a turn id' },
  runId: { kind: 'minted', why: 'a run id' },
  route: { kind: 'authored', why: 'direct, gateway or standby' },
  cached: { kind: 'value', why: 'a flag' },
  reportedModel: { kind: 'minted', why: 'the model id the gateway reported' },
};

export const RUN_RECORD: Census<RunRecord> = {
  runId: { kind: 'minted', why: 'a run id' },
  turnId: { kind: 'minted', why: 'a turn id' },
  at: { kind: 'value', why: 'a time' },
  kind: { kind: 'authored', why: 'the run kind' },
  decision: { kind: 'authored', why: 'send, none or hold' },
  calls: { kind: 'nested', why: 'MODEL_CALL' },
  costPence: { kind: 'value', why: 'a cost' },
  unpricedCalls: { kind: 'value', why: 'a count' },
  durationMs: { kind: 'value', why: 'a duration' },
  // A refused tool is stored as "server.tool refused": the handle is the call, not the word after it.
  tools: {
    kind: 'authored',
    why: 'the tools called, `server.tool`',
    read: (ts) => ts.map((t) => t.split(' ')[0]),
  },
  // A line written out of the route, the lanes' notes and their errors: each handle in it is taken from its own field.
  summary: { kind: 'value', why: "the desk's one line about the run, and a lane's error in its words" },
  failures: { kind: 'nested', why: 'RUN_FAILURE' },
};

export const RUN_FAILURE: Census<RunFailure> = {
  role: { kind: 'authored', why: 'which step made the call' },
  model: { kind: 'authored', why: 'a model id the code names' },
  error: { kind: 'value', why: "the provider's or the client's error, verbatim" },
  kind: { kind: 'authored', why: 'provider or output' },
  lane: { kind: 'authored', why: 'the lane whose call it was' },
  status: { kind: 'value', why: 'the HTTP status the provider answered with' },
};

export const SEND_RECORD: Census<SendRecord> = {
  runId: { kind: 'minted', why: 'a run id' },
  approver: { kind: 'authored', why: "the sender registry's approver, or `human:` and the person" },
  partyId: { kind: 'minted', why: "a Person's id" },
  channel: { kind: 'authored', why: 'a reply channel' },
  windowState: { kind: 'authored', why: 'open or shut' },
  templateId: { kind: 'authored', why: 'a template the registry names' },
  bubbles: { kind: 'value', why: 'what was sent' },
  factIds: { kind: 'minted', why: 'fact ids' },
  kbIds: { kind: 'authored', why: "knowledge row ids built from Ben's topics" },
  calls: { kind: 'nested', why: 'MODEL_CALL' },
  at: { kind: 'value', why: 'a time' },
  mode: { kind: 'authored', why: 'dry_run or live' },
  partial: { kind: 'value', why: 'a flag' },
  turnId: { kind: 'minted', why: 'a turn id' },
  measure: { kind: 'value', why: 'counts' },
};

export const TURN_WAIT: Census<TurnWait> = {
  partyId: { kind: 'minted', why: "a Person's id" },
  channel: { kind: 'authored', why: 'a channel kind' },
  turnIds: { kind: 'minted', why: 'turn ids' },
  dueAt: { kind: 'value', why: 'a time' },
  holder: { kind: 'minted', why: "the gateway process's id" },
  handedAt: { kind: 'value', why: 'a time' },
};

export const JOB: Census<Job> = {
  type: { kind: 'value', why: 'the job in words' },
  location: { kind: 'value', why: 'where the job is' },
  quoteRef: { kind: 'minted', why: "the quote's slug" },
  bookingRef: { kind: 'minted', why: "the booking's id" },
};

/**
 * Every handle and internal token this conversation carries, split by how it was produced, read off
 * the census above: a field arrives here by being classified there. `heldKindOf`, the sources the
 * guard is handed and the declared catalogues are the only handles that are not a field on the file.
 */
export function internalHandles(
  file: CaseFile,
  sources: HandleSources = {},
): { minted: Set<string>; authored: Set<string>; all: Set<string> } {
  const minted = new Set<string>();
  const authored = new Set<string>();
  const into =
    (set: Set<string>) =>
    (...xs: Handles) => {
      for (const x of xs) if (typeof x === 'string' && x.trim()) set.add(x.trim());
    };
  const mint = into(minted);
  const word = into(authored);
  const take = <T>(record: T, census: Census<T>) => {
    for (const key of Object.keys(census) as (keyof T)[]) {
      const row = census[key];
      const v = record[key];
      if (v == null || (row.kind !== 'minted' && row.kind !== 'authored')) continue;
      const xs: Handles = row.read
        ? row.read(v as NonNullable<T[keyof T]>)
        : typeof v === 'string'
          ? [v]
          : Array.isArray(v)
            ? v
            : [];
      (row.kind === 'minted' ? mint : word)(...xs);
    }
  };

  take(file, CASE_FILE);
  take(file.job, JOB);
  for (const p of file.parties) take(p, PARTY);
  for (const t of file.turns) {
    take(t, TURN);
    for (const m of t.media) {
      take(m, TURN_MEDIA);
      if (m.description) take(m.description, MEDIA_DESCRIPTION);
    }
  }
  for (const s of file.stageHistory) take(s, STAGE_CHANGE);
  for (const f of file.facts) {
    take(f, FACT);
    take(f.source, FACT_SOURCE[f.source.kind] as Census<FactSource>);
  }
  for (const e of file.ledger) take(e, LEDGER_ENTRY);
  for (const i of file.held) {
    take(i, HELD_ITEM);
    if (i.optOutReview) take(i.optOutReview, OPT_OUT_REVIEW);
    take(i.missing, MISSING);
    word(heldKindOf(i));
  }
  for (const r of file.releases) take(r, HOLD_RELEASE);
  for (const f of file.flags) {
    take(f, FLAG);
    take(f.missing, MISSING);
  }
  for (const c of file.intentHistory) take(c, INTENT_CHANGE);
  for (const r of file.routes) {
    take(r, ROUTE_RECORD);
    for (const h of r.held ?? []) take(h, HELD_ASK);
  }
  for (const a of file.amendments) take(a, TURN_AMENDMENT[a.kind] as Census<TurnAmendment>);
  for (const s of file.sends) {
    take(s, SEND_RECORD);
    for (const c of s.calls) take(c, MODEL_CALL);
  }
  for (const r of file.runs ?? []) {
    take(r, RUN_RECORD);
    for (const c of r.calls) take(c, MODEL_CALL);
    for (const f of r.failures ?? []) take(f, RUN_FAILURE);
  }
  for (const w of file.waits ?? []) take(w, TURN_WAIT);
  word(...(sources.kbIds ?? []), ...(sources.kbRowIds ?? []));
  mint(...Array.from(sources.liveQuoteRefs ?? []));
  word(...declaredTokens());
  return { minted, authored, all: new Set([...Array.from(minted), ...Array.from(authored)]) };
}

/**
 * Eight characters or more, and, for a token someone chose rather than a machine minted, carrying
 * something that is not a letter. See the two kinds above.
 */
export const MIN_HANDLE_LENGTH = 8;
export function isCheckedHandle(handle: string, kind: 'minted' | 'authored'): boolean {
  return handle.length >= MIN_HANDLE_LENGTH && (kind === 'minted' || /[^a-z]/i.test(handle));
}

/** The handles of this conversation that are safe to look for in a reply, longest first so the fullest one is named. */
export function checkedHandles(file: CaseFile, sources: HandleSources = {}): string[] {
  const { minted, authored } = internalHandles(file, sources);
  return [
    ...Array.from(minted).filter((h) => isCheckedHandle(h, 'minted')),
    ...Array.from(authored).filter((h) => isCheckedHandle(h, 'authored')),
  ].sort((a, b) => b.length - a.length);
}

/**
 * A link as a reply carries one: with a scheme, or a bare host with a path. Narrow on purpose. A
 * host label cannot carry an underscore and the desk's links always have a path, so a tool name
 * (`quoting.draft_quote`) and a stored media path (`chat-media/x.jpg`) are not read as links and
 * stay checked. Wider than this would be a hole the size of the leak: "appears near a URL" must
 * never mean exempt.
 */
const RE_LINK = /\b(?:[a-z][a-z0-9+.-]*:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*)/gi;

function linkSpans(text: string): Array<[number, number]> {
  return Array.from(text.matchAll(RE_LINK), (m) => [m.index, m.index + m[0].length] as [number, number]);
}

/**
 * The handle a text carries, if any, and where: a whole-word occurrence (`\w` on neither side, so
 * `fact_abc` is not found inside `fact_abcd`) that does not sit inside a link. Case is ignored: a
 * handle retyped in capitals is the same handle.
 */
export function carriedHandle(
  text: string,
  handles: readonly string[],
): { handle: string; at: number } | null {
  const hay = text.toLowerCase();
  const links = linkSpans(text);
  for (const handle of handles) {
    const needle = handle.toLowerCase();
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
      const end = i + needle.length;
      if (/\w/.test(hay[i - 1] ?? '') || /\w/.test(hay[end] ?? '')) continue;
      if (links.some(([from, to]) => i >= from && end <= to)) continue;
      return { handle, at: i };
    }
  }
  return null;
}

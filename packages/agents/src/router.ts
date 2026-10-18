/**
 * Contract 3, the intent-first router (the page's `§routing`): Haiku 4.5 at low effort, structured
 * output, no prose (`§boxes`: "Haiku 4.5 routes").
 *
 *   Step 1, read: the conversation's intent now and the changes to it, the stage, the parties and
 *     the thread. Code, no model.
 *   Step 2, decide: does this turn continue the conversation's intent, shift it, or add a further
 *     job? The model reads it; code checks it against the stored intent, so a "continue" that names
 *     another intent is stored as the shift it is, and a conversation with no intent yet is a new job.
 *   Step 3, name: the intent now, every subject the turn asks about (each one an intent), the party
 *     addressed and any exception. The lane registry (lane-registry.ts), not this code, maps each
 *     subject to its lanes, and a turn routes at most two. A subject no lane room is left for is a
 *     held item, never a third lane (X31); a subject the registry has no lane for is a held item
 *     flagged "no lane" (Contract 3a). A turn whose every subject the registry lists in `SEND_NOTHING`
 *     (a supplier, a wrong number, a sales pitch) is marked `sendNothing`, whatever lead intent the
 *     model named: the desk sends nothing and lists it for Ben. Beside a customer subject, that part
 *     is a held item of its own. A turn carrying nothing but sales pitches is stored with intent
 *     `sales` and no lane, whatever the model named as its lead intent, because that stored route is
 *     what puts the file on the sales list (`isSalesRoute`; the catalogue's "Not a customer: sales",
 *     answer 149).
 *   Step 4, nets: the written safety nets (the page's `§nets`, R1 to R13) add to the reading and
 *     every firing is stored beside it in `nets`, by the rule's page name and what it did. A net may
 *     add a held item, or add or swap a lane within the two-lane cap; it never makes a third lane
 *     (X31) and never makes the desk silent where it would otherwise answer. The ones that read the
 *     turn fire here: R1 (gas or asbestos words), R2 (price words, after a quote exists), R3 (an
 *     areas question, retired as a net: a general question the areas row answers), R4 (a change of
 *     details), R5 (invoice words from a customer bound through a proven channel), R7 (date words
 *     from a person with a live quote), R8 (a person with an open booking or job: Scoping never
 *     leads), R10 ("can you help me book?"), R13 (a complaint, a refund request, a trust doubt,
 *     anger or stress in the customer's words, each a belt beside the model's own field) and R12 (a turn read as nothing but a change of details
 *     or a question about the business keeps the lane the job in hand is with, so one label over a
 *     mixed turn cannot drop the half it did not name). R6 (the composer writes
 *     "I'll check") and the belts the desk keeps under the router are noted onto the stored route
 *     as they fire (`noteNet`). R9 is the outbound call path's, R11 the readiness rule's.
 *   Step 5, store: `keepRoute` puts the route on the conversation and changes its intent, with the
 *     turn that caused it (Contract 2), except where R12 kept the job lane.
 *
 * The router never invents a lane: a turn it cannot classify goes to Scoping before ready and to
 * Service after (X30). A reading that fails (out of schema, declined, unreachable) is the same
 * fallback route, marked `fallback`, and the desk takes it; if that fails too, the desk holds the
 * turn silently with a page and the card on top (answer 170; X28). One failed reading does not run
 * the fallback route at all: one whose own output named an exception nothing in code re-read
 * (`fallbackNamed`), which the desk holds and pages instead of answering blind. The router never
 * sees a tool.
 *
 * Seven deterministic belts sit under the model: the regulated matcher (R1, a hold the model cannot
 * unsay), the money-question matcher (R2; 2.7 cannot depend on one model reading), and the five of
 * R13 (answers 212, 238): a complaint, a refund request, a trust doubt, anger and stress, each read
 * in code from the customer's own words (lexicon.ts) beside the model's `exception` field, so a
 * reading that misses one still raises it. R13's complaint family also puts `complaint_refund_trust`
 * among the turn's subjects where the reading left it out, so the desk answers the rest of the turn
 * beside Ben's line exactly as it does when the model read the complaint itself. Money after a
 * quote exists is handed on only to a lane that answers it from a row: Quoting for a live quote's
 * line, Service for a known customer's invoice; each raises the money hold itself when its reading
 * does not answer. Before any quote exists, price words about the jobs they have listed hold
 * nothing (answer 164): no figure and no timeframe go, and the price arrives in the quote; only a
 * haggle or an invoice matter is still Ben's then. A belt adds its exception to what the model read
 * rather than replacing it, so a turn that asks a price and also asks for a call raises both;
 * `exceptions` is the ordered list and gravest is first. There is no belt for a call request in the
 * router: in this trade "call round", "call in" and "call out" ask for a visit, which no matcher
 * separated from a phone call reliably, so the router reads it; the desk keeps a reminder-only belt
 * under that reading and notes each firing onto the route, because a belt that fires routinely on
 * plain intent means the router's reading is what wants fixing, not the belt.
 */
import { z } from 'zod';
import {
  turnAsRead,
  turnsAsRead,
  factFor,
  personContextFacts,
  recordRoute,
  jobConfirmedOnConversation,
  setIntent,
  type CaseFile,
  type Turn,
  type ModelCallRecord,
  type CaseFileDeps,
  type Intent,
  type RouteRecord,
  INTENTS,
  STAGES,
  isTurnOf,
  mediaCountLabel,
  mediaFailedNote,
  angerMatch,
  bareQuoteRequest,
  complaintMatch,
  moneyIsTermsOrHaggle,
  moneyQuestionMatch,
  partFor,
  refundMatch,
  regulatedMatch,
  stressMatch,
  trustDoubtMatch,
  SEND_NOTHING,
  answersOrHolds,
  hasNoLane,
  lanesFor,
  lanesForScopingSubject,
  unclassifiedLane,
  type Lane,
  carriedBooking,
  asksAboutInvoice,
  invoiceMoneyQuestion,
  asksAboutOurArea,
  asksToChangeDetails,
  RE_DATE_QUESTION,
  bookingHelpMatch,
  dateQuestionMatch,
  BELT_NAMES,
  CONTINUITIES,
  EXCEPTIONS,
  HOLD_EXCEPTIONS,
  MAX_LANES,
  NO_BELTS,
  PARTIES,
  R13_BELTS,
  TURN_KINDS,
  type BeltName,
  type Belts,
  type Continuity,
  type Exception,
  type HeldAsk,
  type HoldException,
  type R13Belt,
  type RouteContinuity,
  type RoutedParty,
  type RouteTurnKind,
} from '@handy-os/desk';
import { ROUTER_MODEL, type ModelClient } from './models/clients';
import { traceRoute } from './trace-views';

/** A lane a turn is routed to: whichever lanes the registry names (lane-registry.ts), so a new lane joins there and not here (answer 26). */
export type Subject = Lane;
// The vocabulary the record stores a reading in lives with the record (@handy-os/desk route-types.ts).
export {
  BELT_NAMES,
  CONTINUITIES,
  EXCEPTIONS,
  HOLD_EXCEPTIONS,
  MAX_LANES,
  NO_BELTS,
  PARTIES,
  R13_BELTS,
  TURN_KINDS,
};
export type {
  BeltName,
  Belts,
  Continuity,
  Exception,
  HeldAsk,
  HoldException,
  R13Belt,
  RouteContinuity,
  RoutedParty,
  RouteTurnKind,
};
type TurnKind = RouteTurnKind;

/**
 * The installed Anthropic SDK's zod helper sends each enum to the model only as a description, so the model
 * sometimes writes an exception name where an intent belongs. Such a reading fails to parse and takes the
 * fallback route; what happens then is `Route.fallbackNamed`: the failed reading's own output is asked what
 * it named, and where it named an exception nothing in code re-read, the desk sends nothing, holds the turn
 * on top of Ben's card and pages him (desk.ts) rather than answering it as an ordinary enquiry. Constraining
 * the enum at the schema is its own go-live gate and would make this reading rarer, not absent: a reading
 * fails for other reasons too, and the hold stands for all of them.
 */
export const routerOutputSchema = z.object({
  continuity: z.enum(CONTINUITIES),
  /** The conversation's intent after this turn; null when the turn cannot be classified. */
  intent: z.enum(INTENTS).nullable(),
  /** Every subject the turn asks about, primary first, each with the customer's own words for it. */
  asks: z.array(z.object({ intent: z.enum(INTENTS), words: z.string() })).max(6),
  proposedStage: z.enum(STAGES),
  party: z.enum(PARTIES),
  exception: z.enum(EXCEPTIONS).nullable(),
  turnKind: z.enum(TURN_KINDS),
  /**
   * The company the person names as their own, when they name one (the page's `§escalation` "Where
   * a company name comes from": "the customer saying it in the conversation, recorded as a fact on
   * the Person by Scoping or the router"). It is read for the soft flag alone (desk/keep-an-eye.ts,
   * answer 159) and changes nothing about the route or the reply. Optional, so a reading that
   * leaves it out still parses and routes.
   */
  companyName: z.string().nullable().optional(),
});
export type RawRouterOutput = z.infer<typeof routerOutputSchema>;

/** What the money hooks read and move (`QuotingRouteHook`): the lanes, the exception and the turn kind. */
export interface RouterOutput {
  subjects: Subject[];
  proposedStage: RawRouterOutput['proposedStage'];
  party: RoutedParty;
  exception: Exception | null;
  turnKind: TurnKind;
}

/** Gravest first: the order the desk takes an exception in, so one fixed-line-only reason outranks the rest. Keyed by every exception, so a new one cannot go unranked. */
const EXCEPTION_GRAVITY: Record<Exception, number> = {
  regulated: 0,
  complaint: 1,
  refund: 2,
  trust_doubt: 3,
  anger: 4,
  stress: 5,
  money: 6,
  date_change: 7,
  callback: 8,
};

export interface Route extends Omit<RouterOutput, 'exception'> {
  /** Continue, shift, a further job, or a new job on a conversation with no intent yet. */
  continuity: RouteContinuity;
  /** The intent the router named for this turn; null when it could not classify it (X30) or failed. */
  intent: Intent | null;
  /** Every subject the turn asked about, primary first. */
  asks: Array<{ intent: Intent; asked: string }>;
  /**
   * The lanes this turn routes to, at most two, from the lane registry. Named `subjects` for the
   * specialists and the composer that read it.
   */
  subjects: Subject[];
  /** Subjects the turn asked about that no lane answers this turn, each a held item. */
  held: HeldAsk[];
  /**
   * R12's record: the half of the turn no reading named, where the conversation itself says one
   * was there. Absent where the class did not fire. See `RouteRecord.unnamed`.
   */
  unnamed?: { intent: Intent; lane: Subject; what: 'kept' | 'not_routed' };
  /**
   * Every exception this turn raises, gravest first: the belts' and the model's, deduplicated.
   * A belt is never displaced by a model-named exception, and a turn can carry more than one.
   */
  exceptions: Exception[];
  /** What the deterministic belts found, beside the model's reading: R1, R2 and the five of R13 (answers 212, 238). */
  belts: Belts;
  /**
   * The written safety nets that fired on this turn (the page's `§nets`; step 4), each as its
   * page name, a colon and what it did, so the stored route says which net acted on the turn and
   * how (`netFired` reads one back). Nets that fire after the route is kept, in the desk, are
   * noted onto it with `noteNet`.
   */
  nets: string[];
  /**
   * The turn carried a money exception and Goal 4's hook handed it to Quoting instead (5.3): true
   * however the exception was raised, the belt or the model. Quoting raises the hold itself when
   * its own reading does not answer, so 2.7 never rests on one model reading.
   */
  moneyToQuoting: boolean;
  /**
   * The turn's money question is about an invoice or a payment on the record of a customer the CRM
   * knows, and nothing an invoice cannot settle (service/customer-record.ts invoiceMoneyQuestion),
   * so it went to Service instead of Ben: Service answers it from the invoice row or raises the
   * money hold itself. Absent is false.
   */
  moneyToService?: boolean;
  /**
   * Every subject the turn carries is one on which nothing is sent and the turn is listed for Ben
   * (lane-registry.ts `SEND_NOTHING`: a supplier or a wrong number, answer 147; a sales pitch,
   * answer 149). The desk stops it before any specialist or the composer: a supplier or a wrong
   * number is held as one item on Ben's card, a sales pitch (`intent` is `sales`) is listed on the
   * sales list with nothing held when the file is WhatsApp and SMS pitches alone
   * (`onlySalesMessages`), and held on his card like a supplier's otherwise. A turn that also carries a customer subject is not one: that
   * subject is answered or held as usual, and the not-a-customer part is its own held item
   * (answers 147, 155).
   */
  sendNothing: boolean;
  /**
   * R2 stood the turn's price words down because no quote exists yet (answer 164): nothing is held on
   * them, no figure and no timeframe go, and the price comes with the quote. Absent is false.
   */
  moneyBeforeQuote?: boolean;
  /**
   * The company the person named as theirs on this turn, when they named one: read only by the soft
   * flag (desk/keep-an-eye.ts `noteCompanyName`; answer 159). Null on every other turn, and on the
   * fallback route.
   */
  companyName: string | null;
  /** The model's reading failed and this is the fallback route (answer 170): `error` says why. */
  fallback: boolean;
  /**
   * The exceptions the FAILED reading's own output named and no belt re-read: empty on every reading
   * that parsed, and empty on a failed reading that named none. A name R1 or R2 matched on the turn's
   * own words is left out, whatever that belt then did with it (`namedInFailedReading`). The desk
   * sends nothing on a turn carrying any of them, holds it on top of Ben's card and pages him
   * (desk.ts; answer 170's shape), rather than running the fallback route and answering as an
   * ordinary enquiry.
   *
   * The hold is the failing TURN's, not the conversation's, and that is deliberate: it carries no
   * exception, so nothing freezes, and a turn the desk later reads is answered as usual with Ben's
   * card still waiting. Pausing every reply to a customer on the strength of a string the schema
   * refused would make the worst case a real customer silenced indefinitely on a guess, where the
   * worst case of this shape is one visible card; answer 155 is the general rule (a hold takes the
   * single item to a person, not the whole conversation), and tier one's whole-conversation stop
   * (answer 179) is for what the desk actually READ, which here it did not.
   *
   * It is a HINT THAT A PERSON SHOULD LOOK and it is nothing else. The value is untrusted - it is
   * precisely the text the schema refused - so no fixed line, lane, intent, stage or stored reading
   * is chosen from it, and the hold it raises carries no exception, so nothing downstream can pick
   * one of Ben's lines from it either. That distinction is the whole point of the shape: its worst
   * case is a hold nobody needed, which sits visibly on Ben's card for him to release, against the
   * worst case of mapping such a name to a decision, which is the wrong one of Ben's lines sent to a
   * customer (24 Sep 2026: four faults, ending with a field the model could set to send the refund
   * line on a plain quote request; the mapping was removed).
   *
   * Why it exists: answer 212, 24 Sep 2026. Regulated work and money are re-read in code by the
   * belts, so they keep their card whatever the model returns; complaint, refund, trust doubt,
   * callback and date change lived only in the model's own field, so a reading that failed sent every
   * one of them to an ordinary reply - no stop, no line, no card, nobody told. The tier-one stops were
   * among them (`§escalation` tier one, answers 21, 89, 179), which is the case the captain cares
   * most about: the desk knowing the answer and saying something ordinary instead, with no visible gap.
   * Since R13 a complaint, a refund, a trust doubt, anger and stress are re-read in code too
   * (lexicon.ts; answer 238), so a name one of those belts matched is left out here like gas and
   * money, and the hint is what remains for a name no belt read: a callback, a date change, or the
   * five in words the belts do not know.
   *
   * WHAT THIS STILL DOES NOT CATCH, stated here because the reason this class went unseen is that it
   * was recorded where nobody reads: a reading that failed and named NOTHING. This list is then
   * empty, the fallback route runs, and the turn is answered as an ordinary enquiry with no stop, no
   * line from Ben and nobody told - exactly the fault above, for every failure whose output carries
   * no name. How often that is has never been measured: the desk has carried no customer turn, so
   * there is no rate to read, and the count that would give one is stored routes carrying `fallback`
   * against all of them, and of those the ones carrying `fallback.named`. A reading fails for
   * reasons that have nothing to do with a name (a
   * truncated answer, a stage or a party outside its list, an answer that is not JSON at all), and
   * nothing here can tell such a turn from one that never had a tier-one subject. Two things would
   * close the rest, and neither is this file's: constraining the schema's enums, which is filed as its
   * own go-live gate and would make a naming failure rarer rather than absent; or holding EVERY failed
   * reading, which removes the invisible class entirely at the price of a card on turns that needed
   * none - the cost answer 215 weighed and refused for the one case it was asked about. That is a
   * decision, not a build, and it is recorded rather than taken.
   */
  fallbackNamed: Exception[];
  call: ModelCallRecord;
  error: string | null;
}

/**
 * The exceptions a failed reading's raw output named, read as a hint alone (`Route.fallbackNamed`).
 * Gravest first, like every other exception list the desk keeps.
 *
 * Each name is read only where it stands as a value of its own (`"trust_doubt"`), which is how an
 * exception name written where an intent belongs appears in the output; a customer's own words carrying
 * "money" or "refund" inside a longer string name nothing. Nothing else is taken from the text: no
 * words of anybody's are read out of it, stored or spoken.
 *
 * What a belt re-read in code needs no hint: `regulated` is left out when R1 matched the turn's words,
 * `money` when R2 did, and a complaint, a refund, a trust doubt, anger or stress when its R13 belt
 * did. Whatever the belt then did with it - a card and a stop for Ben, the money
 * handed to Quoting on a live quote or to Service on a known customer's invoice - was decided in code
 * from the turn itself, not from the failed reading (answer 212 names the belts as the reason those
 * two survive a failed reading), so a card from the hint would only duplicate one or stand in the way
 * of a lane that answers from a row.
 *
 * That one rule also covers answer 215, "No card - the page is enough", rather than dropping it: on a
 * failed reading the model's own exception is null, so R2's money words are exactly the belt's, and
 * a price asked before any quote exists (answer 164) is only ever stood down where the belt matched.
 * The reply is correct there by rule rather than by reading - the price comes with the quote, no
 * figure and no timeframe - so answer 164 governs the content and answer 170's page governs the
 * failure, with no card between them. The money the hint still carries is the valuable case: the
 * failed output named money and the belt did not match, so nothing in code read it.
 */
export function namedInFailedReading(raw: string | null | undefined, belts: Readonly<Belts>): Exception[] {
  if (!raw) return [];
  return EXCEPTIONS.filter((e) => !(isBeltName(e) && belts[e]) && raw.includes(`"${e}"`)).sort(
    (a, b) => EXCEPTION_GRAVITY[a] - EXCEPTION_GRAVITY[b],
  );
}

/** An intent the catalogue answers with a fixed line raises its exception, so the fixed-line hold does not rest on the model also naming it. */
const FIXED_LINE_OF_INTENT: Partial<Record<Intent, Exception>> = {
  complaint_refund_trust: 'complaint',
  regulated_work: 'regulated',
};
/** The three exceptions Ben's own line answers before the conversation stops (answers 21, 89, 179). */
export const COMPLAINT_FAMILY: ReadonlySet<Exception> = new Set<Exception>([
  'complaint',
  'refund',
  'trust_doubt',
]);

/** The text a belt matched for an exception, for the hold's record; the turn itself when no belt read it. */
export function matchFor(route: Route, exception: Exception, body: string): string {
  if (isBeltName(exception) && route.belts[exception]) return route.belts[exception]!;
  return body.slice(0, 80);
}

function isBeltName(e: string): e is BeltName {
  return (BELT_NAMES as readonly string[]).includes(e);
}

/** The page's own name for each R13 belt, for the stored net line and the hold's reason. */
const R13_WHAT: Record<R13Belt, string> = {
  complaint: 'complaint',
  refund: 'refund',
  trust_doubt: 'trust-doubt',
  anger: 'anger',
  stress: 'stress',
};

/** One line per intent, from the catalogue, for the model. */
const INTENT_LINES: Record<Intent, string> = {
  quote_request:
    'wants a job quoted: describes work, asks for a quote, or answers our questions about the job and where it is',
  after_quote: 'asks about a quote already sent: what it includes, a line on it, parts, a figure on it',
  chasing_quote: 'chases a quote they asked for ("any news on the quote?", "still waiting")',
  accepting_in_chat: 'says yes to the quote in the chat',
  booking: 'wants a date: when we can come, the dates on offer, "no dates showing"',
  changing_booked_date: 'wants to move a visit already booked',
  paying: 'how or when to pay, an invoice, a receipt, a balance',
  job_in_progress: 'about a job already booked or under way: when the fitter comes, its status',
  general_question: 'a question about the business: areas covered, hours, weekends, insurance, guarantee',
  aftercare: 'a problem with or a question about work we already did',
  complaint_refund_trust: 'unhappy with us or our work, wants money back, or doubts we are genuine',
  change_of_details: 'wants a detail we hold changed: address, email, name, number',
  sales: 'a sales pitch to the business (reviews, marketing, websites, leads)',
  asking_for_call: 'asks us to phone them, or accepts a call we offered',
  someone_else_existing_job:
    'someone other than the customer (a project manager, a tenant) about a job we hold',
  stop_messaging: 'asks us to stop messaging them',
  not_ready_or_more:
    'not ready yet, or more to follow ("one sec", "I\'ll send photos tomorrow", "next month")',
  regulated_work: 'gas or asbestos work',
  not_a_customer:
    'a supplier, or a wrong number, including a message plainly meant for someone else; covers only the non-customer part, so a customer question beside a wrong-number or supplier preamble ("sorry, wrong number, but do you also do gutters?") is its own ask',
};

const SYSTEM = [
  "You route one customer turn for a small handyman business's desk. You classify; you never write to the customer and never see a tool.",
  'First read what the conversation is about now (its intent), then decide the continuity: continue (the turn carries on with that intent), shift (it moves to another intent, for example quote request to after quote to booking to paying), or further_job (it asks for another job beside the one in hand).',
  'intent: what the person wants from the conversation after this turn, one of:',
  ...INTENTS.map((i) => `- ${i}: ${INTENT_LINES[i]}`),
  'A pause, a thanks or an answer to our question continues the intent the conversation already has. A message wholly meant for someone else (news for a relative, plans with a friend, a name that is not ours) with nothing asked of us is not_a_customer, never null; when the same message also asks us something, that is its own ask beside it. Use null for intent only when the turn cannot be classified at all.',
  'A bare greeting (hi, hello, hey) is not a job enquiry. With no established intent, return intent null, asks [], turnKind other and proposedStage first_contact. A general question stays general_question; never infer a quote request merely because they contacted a handyman. Only start quote_request when they describe work, ask for a price or quote, or answer a question about an established job.',
  'asks: every subject the turn asks about, each as one of the intents above with the customer\'s own words for it, primary first. A turn usually has one; "how much, and when can you come?" after a quote has two. List each subject once.',
  "party: who the turn is from and the reply addresses: customer (the person whose job it is), tenant, landlord, or someone_else (a project manager, a relative, anyone speaking about another person's job).",
  'proposedStage: first_contact for the opening message; scoping once the conversation is under way; ready only when the job type and the location are both known; quoted, accepted, booked, done are later stages you do not propose unless the file already shows them.',
  'exception, or null: money (asks a price, a cost, a discount, anything beyond reading a quote line back), complaint (unhappy with us or our work: never damage or a fault they are asking us to fix, so "a cracked bathroom wall tile" and "the door has dropped" are the job, not a complaint, unless they say it is our own work that failed), refund, trust_doubt (are you legit, a scam worry, doubting we are who we say), anger (angry with us: furious, disgusted, swearing at us or at the job, "this is a joke"), stress (says they are stressed, anxious, desperate, panicking or at the end of their tether: how they say they feel, never the job being urgent or messy, so "water is pouring out and I cannot stop it" and "sorry, things are hectic here" are not stress), regulated (gas or asbestos work), date_change (changing a booked date), callback (asks us to call or ring them on the phone, or accepts a call we offered). Name it beside the intent whenever it applies. A complaint or a refund outranks anger or stress in the same message: name the complaint or the refund. "Can I get a quote for X" is an enquiry, not money; chasing progress on a quote already asked for ("any news on the quote?", "still waiting on that quote") is not money either, since it names no figure and asks for nothing about price. "Are you insured" is a general question, not a trust doubt. In this trade "call round", "call in", "call out" and "call by" ask for a visit, not a phone call: they are a quote request, not a callback.',
  'companyName: the company this person names as their own - they say they run it, own it, work for it, or are writing for it ("I run the Blue Door Cafe", "invoice it to Example Joinery Ltd", "it\'s for our office"). A sole trader or a small office counts. Null when they name none, and null for a company that is not theirs (another trade they got a quote from, a landlord\'s agent, a supplier). Give the name alone, as they wrote it.',
  'turnKind: enquiry (a new job), answer (details in reply to a question), question (asks us something), short_pause ("one sec", "let me check", "hang on"), promise_of_more ("I\'ll send photos tomorrow", "I\'ll get back to you with the measurements"), acknowledgement ("ok thanks", "makes sense"), decline (declines a photo, a call or a suggestion), not_ready ("I\'ll get back to you next month"), other.',
  'Reply with the JSON object only.',
].join('\n');
/** The stable prompt, for the cache pre-warm at deploy (`./models/prewarm.ts`). */
export const ROUTER_SYSTEM = SYSTEM;

function threadFor(file: CaseFile, turn: Turn): string {
  const lines = turnsAsRead(file)
    .slice(-12)
    .map(
      (t) =>
        `${isTurnOf(t, turn) ? '>> ' : ''}${t.direction === 'inbound' ? 'customer' : 'desk'}: ${[t.body || (t.media.length ? `[${mediaCountLabel(t.media)}]` : ''), mediaFailedNote(t)].filter(Boolean).join(' ') || '[empty]'}`,
    );
  return lines.join('\n');
}

/** Step 1: what the conversation holds, read by code for the model. */
function conversationLines(file: CaseFile): string[] {
  const history = (file.intentHistory ?? []).slice(-4).map((c) => `${c.from ?? 'none'} to ${c.to}`);
  const parties = file.parties.map((p) => `${p.role}${p.name ? ` (${p.name})` : ''}`).join(', ');
  return [
    `Conversation intent now: ${file.intent ?? 'none yet'}.${history.length ? ` Changes so far: ${history.join('; ')}.` : ''}`,
    `Stage now: ${file.stage}. Job type known: ${file.job.type ? 'yes' : 'no'}. Location known: ${file.job.location ? 'yes' : 'no'}. A quote on the file: ${file.job.quoteRef ? 'yes' : 'no'}. A booking on the file: ${file.job.bookingRef ? 'yes' : 'no'}.`,
    `Parties on the conversation: ${parties}.`,
  ];
}

/**
 * The lanes one subject needs at this stage. "Not ready yet, or more to follow" keeps the conversation's
 * current lane (the catalogue: "none, or the current lane"); a scoping subject, a further job or an
 * answer on the job in hand, keeps Scoping until the quote (lane-registry.ts `lanesForScopingSubject`).
 */
function lanesOfAsk(file: CaseFile, intent: Intent, scoping: boolean): Subject[] {
  const lanes = scoping ? lanesForScopingSubject : lanesFor;
  if (intent === 'not_ready_or_more')
    return file.intent && file.intent !== 'not_ready_or_more' ? lanes(file.intent, file.stage) : [];
  return lanes(intent, file.stage);
}

/** The turn kinds that answer the job in hand: details in reply to our question, or a promise of more. */
const ANSWERS_THE_JOB: ReadonlySet<TurnKind> = new Set<TurnKind>(['answer', 'promise_of_more']);

/**
 * A turn the router routes to Scoping as a subject of its own (the catalogue: "Scoping, then Quoting
 * once ready"): a further job, or a turn answering the job in hand, which carries a photo or a video
 * (or follows one the desk has not yet answered), answers our question or promises more. A bare quote
 * request that only continues is not one.
 */
function isScopingSubject(
  file: CaseFile,
  continuity: RouteContinuity,
  turn: Turn,
  turnKind: TurnKind | null,
  asks: ReadonlyArray<{ intent: Intent }>,
): boolean {
  if (continuity === 'further_job') return true;
  return (
    mediaUnanswered(file, turn) ||
    (!!turnKind && ANSWERS_THE_JOB.has(turnKind)) ||
    asks.some((a) => a.intent === 'not_ready_or_more')
  );
}

/** The turn carries media, or the sender's latest media came in on an earlier turn with no reply to them since (answer 92: Scoping describes and thanks for it). */
function mediaUnanswered(file: CaseFile, turn: Turn): boolean {
  if (turn.media.length) return true;
  const i = file.turns.findLastIndex(
    (t) =>
      t.direction === 'inbound' && t.partyId === turn.partyId && t.media.length > 0 && !isTurnOf(t, turn),
  );
  return (
    i >= 0 && !file.turns.slice(i + 1).some((t) => t.direction === 'outbound' && t.partyId === turn.partyId)
  );
}

/**
 * Step 3: the lanes for the turn's subjects, primary first, at most two. Each subject first gets its
 * leading lane in turn; room left after that goes to a subject's second lane (a quote request at
 * ready, a job in progress), so a second subject is never crowded out by the first one's second
 * lane. A subject that still gets only one of its lanes takes the one that answers or holds what it
 * is asked, where no other subject needs the lane it replaces and the subject's own words ask no date
 * question (`RE_DATE_QUESTION`), which the lane it keeps answers from the diary; the turn's `body` is
 * read for that (`dateQuestionMatch`) only where the words are none of the subject's own (blank, the
 * body itself, or the intent's name). A date question in another subject's half never stops it. A
 * subject none of whose lanes runs is held (X31); one the registry has no lane for is held as "no
 * lane" (Contract 3a). `first` are lanes a hook or the fallback put first; `scoping` is a turn read as
 * a scoping subject (`isScopingSubject`).
 */
export function fitLanes(
  file: CaseFile,
  asks: ReadonlyArray<{ intent: Intent; asked: string }>,
  first: readonly Subject[] = [],
  scoping = false,
  body = '',
): { lanes: Subject[]; held: HeldAsk[] } {
  const lanes: Subject[] = [];
  const held: HeldAsk[] = [];
  const add = (l: Subject) => {
    if (!lanes.includes(l) && lanes.length < MAX_LANES) lanes.push(l);
  };
  first.forEach(add);
  const needs = asks.map((a) => ({ ask: a, need: lanesOfAsk(file, a.intent, scoping) }));
  for (const { need } of needs) if (need[0] && !need.some((l) => lanes.includes(l))) add(need[0]);
  for (const { need } of needs) need.forEach(add);
  // A subject left room for only one of its lanes takes the one that answers or holds whatever it is
  // asked (lane-registry.ts `answersOrHolds`), in the place of a lane no other subject needs alone and
  // no hook put first. Otherwise the half is routed to a lane with nothing to say to it and is neither
  // answered nor held (answer 4): after acceptance, more work beside "will I need to turn the water
  // off before you arrive?" took Quoting and Scheduling, and the question went silent (29 Sep 2026).
  const asksADate = ({ intent, asked }: { intent: Intent; asked: string }) => {
    const own = asked.trim();
    const generic = !own || own === body.slice(0, 200).trim() || own === intent;
    return generic ? !!dateQuestionMatch(body) : RE_DATE_QUESTION.test(own);
  };
  const everyOneServed = (by: readonly Subject[]) =>
    needs.every(({ need }) => !need.length || need.some((l) => by.includes(l)));
  for (const { ask, need } of needs) {
    const answering = need.find((l) => answersOrHolds(l));
    if (!answering || lanes.includes(answering) || asksADate(ask)) continue;
    const swap = need.find(
      (l) =>
        lanes.includes(l) &&
        !first.includes(l) &&
        everyOneServed(lanes.map((x) => (x === l ? answering : x))),
    );
    if (swap) lanes[lanes.indexOf(swap)] = answering;
  }
  for (const { ask, need } of needs) {
    if (SEND_NOTHING.has(ask.intent))
      held.push({
        intent: ask.intent,
        asked: ask.asked,
        why: ask.intent === 'sales' ? 'sales' : 'not_a_customer',
      });
    else if (!need.length) {
      if (ask.intent !== 'not_ready_or_more' && hasNoLane(ask.intent, file.stage))
        held.push({ intent: ask.intent, asked: ask.asked, why: 'no_lane' });
    } else if (!need.some((l) => lanes.includes(l)))
      held.push({ intent: ask.intent, asked: ask.asked, why: 'third_subject' });
  }
  return { lanes, held };
}

/** Step 2, checked by code: a reading of "continue" that names another intent is a shift, and a conversation with no intent yet is a new job. */
function continuityOf(file: CaseFile, said: Continuity, intent: Intent | null): RouteContinuity {
  if (!file.intent) return 'new_job';
  if (said === 'further_job') return 'further_job';
  if (!intent || intent === 'not_ready_or_more' || intent === file.intent) return 'continue';
  return 'shift';
}

/** The page's names for the safety nets this router and the desk store with the route (`§nets`). */
export type NetName =
  'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9' | 'R10' | 'R12' | 'R13' | 'belt';

/** One stored firing: the rule's page name, then what it did. */
export function netLine(rule: NetName, what: string): string {
  return `${rule}: ${what}`;
}

/** Whether a stored route (or a route) records the net firing, whatever it did. */
export function netFired(
  r: Pick<RouteRecord, 'nets'> | Pick<Route, 'nets'> | null | undefined,
  rule: NetName,
): boolean {
  return !!r?.nets.some((n) => n === rule || n.startsWith(`${rule}:`));
}

/**
 * Records a net that fires after the route is kept on the conversation (a belt the desk keeps under
 * the router, the composer guard R6): on the route in hand and on the stored record, so the firing
 * is stored with the route as `§nets` requires, whichever step of the desk it fired on.
 */
export function noteNet(file: CaseFile, turn: Turn, r: Route, rule: NetName, what: string): void {
  const line = netLine(rule, what);
  if (!r.nets.includes(line)) r.nets.push(line);
  const kept = (file.routes ?? []).find((x) => x.turnId === turn.id);
  if (kept && !kept.nets.includes(line)) kept.nets.push(line);
}

/** The stages the conversation reaches only once a quote has gone to the customer. */
const AFTER_A_QUOTE: ReadonlySet<CaseFile['stage']> = new Set<CaseFile['stage']>([
  'quoted',
  'accepted',
  'booked',
  'done',
]);

/**
 * A quote exists on the conversation, as R2 reads it ("Price words in the turn, after a quote
 * exists"): one the customer has been sent, live for figures or since expired, a stage the file
 * reaches only once one went out, or a booked job on the conversation, since a booking was made
 * from a quote. A booking carried in from the Person is another job's, so it is not one (answer
 * 164). A draft with Ben is not one either: the price comes with the quote.
 */
export function quoteExistsOn(
  file: CaseFile,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
): boolean {
  const ref = file.job.quoteRef;
  if (ref && (liveFigureRefs.has(ref) || expiredRefs.has(ref))) return true;
  return !!file.job.bookingRef || AFTER_A_QUOTE.has(file.stage);
}

/**
 * The customer has listed jobs, as answer 164 reads it ("a customer has listed jobs and is asking how
 * much"): the job Scoping recorded on the file, or an earlier turn of theirs the router read as a
 * quote request, which is the customer describing work, asking for a quote or answering our questions
 * about the job (the intent's own catalogue line). The listing is the customer's act, so it is read
 * off the conversation's own record, never off one specialist's reading alone: where Scoping's reading
 * of the listing came back unusable and recorded no job, an answered turn with no page (answer 215),
 * the price question that followed was held for Ben and the turn went silent, on every trial of the
 * Braintrust case R2.6 (29 Sep 2026). An earlier quote request counts only where that turn's own
 * words (a burst's messages together, as amended) described work: one that was nothing but a request
 * for a quote (lexicon.ts `bareQuoteRequest`) listed no job, so the price question after it stays Ben's
 * (answer 21). A job named in the same turn as the price words is this turn's reading, not the
 * record's, and still counts for nothing here; a listing the router failed to read as well leaves the
 * price words Ben's, as they were.
 */
export function jobsListedOn(file: CaseFile, turn: Turn): boolean {
  if (file.job.type || factFor(file, 'job_type')) return true;
  return (file.routes ?? []).some((r) => {
    if (r.turnId === turn.id || (r.intent !== 'quote_request' && !(r.asks ?? []).includes('quote_request')))
      return false;
    const ids = r.messages ?? [r.turnId];
    const words = file.turns
      .filter((t) => ids.includes(t.id))
      .map((t) => turnAsRead(file, t).body)
      .join('\n');
    return !bareQuoteRequest(words);
  });
}

/**
 * A person with an open booking or job (R8): the conversation names a booking or is booked, or the
 * Person carried a booked job into it from an earlier conversation on the same number (X22; the
 * booked conversation closed and this one starts from the Person). What it is, for the route.
 */
export function openBookingOf(file: CaseFile): string | null {
  if (file.job.bookingRef) return `booking ${file.job.bookingRef}`;
  if (file.stage === 'booked') return 'the conversation is booked';
  const carried = carriedBooking(file);
  return carried ? `an earlier job on this number is booked (${carried.ref})` : null;
}

/**
 * The two subjects in the catalogue that are never about the person's job: a change to a detail on
 * their record, and a question about the business (areas, hours, insurance, the guarantee). Every
 * other subject names a job of theirs - the one in hand, an earlier one, a quote, an invoice, a
 * booking - so a turn read as one of those is a turn the desk is already answering about a job.
 *
 * That is what makes R12 safe to key on. A turn whose reading names nothing but these two carries no
 * reading about the job at all, so on a conversation whose job is still being scoped there is no
 * reading to say whether the job half was there or not - which is exactly the turn the live drive of
 * 25 Sep 2026 found: an address probe beside job content, labelled `change_of_details` entire.
 */
const NOT_ABOUT_THE_JOB: ReadonlySet<Intent> = new Set<Intent>(['change_of_details', 'general_question']);

/**
 * R12: the lane the job in hand is with, when a single label would drop it.
 *
 * Of the desk's four lanes, Scoping is the only one a route can switch off outright: the desk runs
 * Quoting on every turn (`quoteGather`) and Service on every turn too, answering only where the
 * route names it (`serve`'s `routed`), and Scheduling runs on the route or on its own date-change
 * belt, while Scoping runs on `route.subjects.includes('scoping')` and nothing else (desk.ts). So
 * the job half of a mixed turn is lost exactly when the conversation's own intent is one Scoping
 * serves now and the turn's route does not carry it.
 *
 * Null once the conversation's intent is served by another lane: a chase, an after-quote question or
 * a booking is itself about the job, and answer 186's "once their own message names the job, a chase
 * is Quoting's alone" is not undone here.
 */
export function jobLaneInHand(file: CaseFile): Subject | null {
  if (!file.intent) return null;
  return lanesFor(file.intent, file.stage).includes('scoping') ? 'scoping' : null;
}

/**
 * A subject that stops the conversation or takes a fixed line: a complaint, refund or trust doubt and
 * regulated work (Ben's fixed line; answer 254), a supplier, a wrong number or a sales pitch (nothing
 * sent), and a request to stop messaging (tier one). R12 stands down on a turn carrying any of them,
 * since keeping or recording the job half beside a stop would put a card on Ben's board for a
 * conversation the desk has already handed to him or stopped.
 */
function stopsTheConversation(intent: Intent): boolean {
  return !!FIXED_LINE_OF_INTENT[intent] || SEND_NOTHING.has(intent) || intent === 'stop_messaging';
}

/** What a `not_routed` item was asked about: the desk's own words, since the customer asked for nothing on this turn and their words belong to the subject they did name. */
export const THE_JOB_IN_HAND = 'the job in hand';

const quoted = (words: string | null | undefined): string => `"${(words ?? '').trim().slice(0, 60)}"`;

/**
 * The Quoting lane's part in a route: money on a live quote is Quoting's to answer from the quote's
 * own lines, and a portal action is Quoting's turn. It may move the lanes, clear the money exception
 * and change the turn kind on what it is handed, and says whether it took the money. The lane hands
 * its hook in; with none, no quote can be live, so money stays Ben's.
 */
export type QuotingRouteHook = (
  file: CaseFile,
  turn: Turn,
  out: RouterOutput,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
) => { moneyToQuoting: boolean };

/** The hook while no Quoting lane is attached: nothing is live, so nothing is taken. */
export const noQuotingRoute: QuotingRouteHook = () => ({ moneyToQuoting: false });

export interface RouteHooks {
  quoting?: QuotingRouteHook;
}

export function route(
  file: CaseFile,
  turn: Turn,
  client: ModelClient,
  liveFigureRefs: ReadonlySet<string> = new Set(),
  expiredRefs: ReadonlySet<string> = new Set(),
  hooks: RouteHooks = {},
): Promise<Route> {
  return traceRoute(turn, () => readRoute(file, turn, client, liveFigureRefs, expiredRefs, hooks));
}

async function readRoute(
  file: CaseFile,
  turn: Turn,
  client: ModelClient,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
  hooks: RouteHooks,
): Promise<Route> {
  const belts: Belts = {
    regulated: regulatedMatch(turn.body),
    money: moneyQuestionMatch(turn.body),
    complaint: complaintMatch(turn.body),
    refund: refundMatch(turn.body),
    trust_doubt: trustDoubtMatch(turn.body),
    anger: angerMatch(turn.body),
    stress: stressMatch(turn.body),
  };
  const nets: string[] = [];
  const user = [
    ...conversationLines(file),
    // The Person's history routes, whether or not a reply may speak it yet (the page's `§state`; answers 148, 176).
    ...(personContextFacts(file).length
      ? [
          `A returning person. What we already hold for them: ${personContextFacts(file)
            .map((f) => `${f.key} = ${f.value}`)
            .join('; ')}.`,
        ]
      : []),
    `Thread (the turn to route is marked >>):`,
    threadFor(file, turn),
    turn.media.length ? `The marked turn carries ${mediaCountLabel(turn.media)}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const res = await client.structured({
    role: 'router',
    model: ROUTER_MODEL,
    effort: 'low',
    system: SYSTEM,
    user,
    schema: routerOutputSchema,
    maxTokens: 500,
  });
  const reading = res.output;
  // The fallback route (answer 170), and the route of a turn nobody can classify (X30): Scoping before ready, Service after.
  const unclassified = unclassifiedLane(file.stage);
  const said: Intent | null = reading?.intent ?? null;
  const asks = reading
    ? reading.asks.map((a) => ({ intent: a.intent, asked: a.words.trim() || turn.body.slice(0, 200) }))
    : [];
  if (said && !asks.some((a) => a.intent === said))
    asks.unshift({ intent: said, asked: turn.body.slice(0, 200) });
  // A reading that names no subject at all, from someone other than a customer, is a message meant for someone else (answer 147).
  if (reading && !said && !asks.length && reading.party === 'someone_else')
    asks.push({ intent: 'not_a_customer', asked: turn.body.slice(0, 200) });
  // A customer subject beside a supplier's, a wrong number's or a sales pitch's words is the conversation's intent (answers 147, 155).
  const customerAsk = asks.find((a) => !SEND_NOTHING.has(a.intent));
  // A turn with no customer subject at all sends nothing, whether or not the model named a lead intent;
  // a customer subject nobody could classify stays unclassified (X30).
  const sendNothing = asks.length > 0 && !customerAsk;
  // A turn made of nothing but sales pitches is stored as `sales` whatever the model named as its lead
  // intent (a null, or one pitch among several): the stored route is what lists the file on the sales
  // list (`isSalesRoute`), so the reading of "sales" cannot rest on the lead intent alone.
  const intent: Intent | null =
    said && SEND_NOTHING.has(said) && customerAsk
      ? customerAsk.intent
      : sendNothing && asks.every((a) => a.intent === 'sales')
        ? 'sales'
        : said;
  const continuity: RouteContinuity = reading
    ? continuityOf(file, reading.continuity, intent)
    : file.intent
      ? 'continue'
      : 'new_job';
  const portal = turn.kind === 'portal_action';
  // Step 4, the nets that read the turn. Each names the subject the router left out, so its lane comes
  // from the registry inside the two-lane cap like any other subject (X31: a subject no room is left
  // for is held, never a third lane). A firing is stored whether the router had already named the
  // subject or the net added it, so a net that fires routinely on plain intent shows up as such.
  const netAsk = (rule: NetName, what: string, ask: Intent, words: string) => {
    if (sendNothing || portal) return;
    const named = asks.some((a) => a.intent === ask);
    if (!named) asks.push({ intent: ask, asked: words.trim().slice(0, 200) || turn.body.slice(0, 200) });
    nets.push(
      netLine(
        rule,
        `${what}: ${named ? `the router read it as ${ask}` : `${ask} added to the turn's subjects`}`,
      ),
    );
  };
  // R1: gas or asbestos words. The hold the model cannot unsay; the desk decides whether the work is alone or beside work we do.
  if (belts.regulated && !portal)
    nets.push(
      netLine(
        'R1',
        `regulated words in the turn (${quoted(belts.regulated)}): held for Ben, the model cannot unsay it`,
      ),
    );
  // R13: a complaint, a refund request, a trust doubt, anger or stress in the customer's words (answers 212, 238): each
  // a belt beside the model's own field, so a reading that misses one still holds the item, and a complaint, a refund
  // or a trust doubt still gets Ben's line. The belt is a floor under the reading, never over it: where the model
  // named one of the complaint family itself, that reading stands (the words of a refund request carry complaint
  // words as often as not, and his refund line is the one that answers it), and where it named none the belts
  // raise one, the most specific first (`beltFamily`: a refund is a complaint with its remedy named). The family
  // is then also the subject `complaint_refund_trust`, added where the reading left it out, so the rest of the turn
  // is answered beside his line as it is when the model read the complaint (answer 247); anger and stress are the
  // held part alone, the rest answered (open question CF10's stated default), and are a subject of nothing. Each
  // firing is stored with the route, whether the model had read it or not, so a belt that fires routinely on plain
  // intent shows up as such.
  const modelFamily =
    reading?.exception && COMPLAINT_FAMILY.has(reading.exception) ? reading.exception : null;
  const beltFamily: Exception | null = belts.refund
    ? 'refund'
    : belts.complaint
      ? 'complaint'
      : belts.trust_doubt
        ? 'trust_doubt'
        : null;
  for (const belt of R13_BELTS) {
    const words = belts[belt];
    if (!words || portal || sendNothing) continue;
    const family = COMPLAINT_FAMILY.has(belt);
    const part = partFor(turn.body, words) ?? words;
    if (family && modelFamily)
      nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): the router read it as ${modelFamily}, which stands`,
        ),
      );
    else if (family && beltFamily !== belt)
      nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): beside ${beltFamily} words, which take Ben's line`,
        ),
      );
    else if (family)
      netAsk(
        'R13',
        `${R13_WHAT[belt]} words in the turn (${quoted(words)}): Ben's ${R13_WHAT[belt]} line and one held item, the rest answered, the model cannot unsay it`,
        'complaint_refund_trust',
        part,
      );
    else
      nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): one held item, the rest answered, the model cannot unsay it${reading?.exception === belt ? '; the router read it too' : '; the router did not read it'}`,
        ),
      );
  }
  // R3, retired as a net: "do you cover my area?" is a general question the reviewed areas row answers, read by
  // Scoping or Service from the shared read server. It is named as one only where no lane that reads the row is routed.
  if (asksAboutOurArea(turn.body) && !portal && !sendNothing) {
    const readsTheRow = asks.some((a) =>
      lanesOfAsk(file, a.intent, false).some((l) => l === 'scoping' || l === 'service'),
    );
    if (readsTheRow)
      nets.push(
        netLine('R3', `an areas question (${quoted(turn.body)}): the areas row is read by the routed lane`),
      );
    else
      netAsk(
        'R3',
        `an areas question (${quoted(turn.body)}), answered from the areas row`,
        'general_question',
        turn.body,
      );
  }
  // R4: a change of details. Service reads the new value; the desk reads it back, and the customer's yes writes it (answer 253).
  if (asksToChangeDetails(turn.body))
    netAsk(
      'R4',
      `a change of details asked (${quoted(turn.body)}): read back to them, and their yes updates the record`,
      'change_of_details',
      turn.body,
    );
  // R5: invoice or receipt words from a customer bound through a proven channel: Service reads that customer's invoice row (answers 11, 111, 126).
  if (turn.customerId && asksAboutInvoice(turn.body))
    netAsk(
      'R5',
      `invoice words from a bound customer (${quoted(turn.body)}): Service reads their invoice row`,
      'paying',
      turn.body,
    );
  // R7: date words from a person with a live quote add Scheduling if the router left it out; "help me book" is
  // R10's. A live quote is one the customer holds: live for figures, or the conversation's quote at the quoted or
  // accepted stage; what its picker shows now is the diary's to read (an expired one is "cannot book", answer 144).
  const liveQuote =
    !!file.job.quoteRef &&
    (liveFigureRefs.has(file.job.quoteRef) || file.stage === 'quoted' || file.stage === 'accepted');
  const dateWords = dateQuestionMatch(turn.body);
  const bookingHelp = bookingHelpMatch(turn.body);
  if (dateWords && liveQuote && !bookingHelp)
    netAsk(
      'R7',
      `date words (${quoted(dateWords)}) from a person with a live quote: Scheduling`,
      'booking',
      turn.body,
    );
  // R10: "can you help me book?" goes to Scheduling, which makes it a callback while the picker shows no dates (answer 172) and the picker once it shows dates again.
  if (bookingHelp)
    netAsk(
      'R10',
      `help to book asked (${quoted(bookingHelp)}): Scheduling, a callback while the picker shows no dates`,
      'booking',
      turn.body,
    );
  // A job read off an unconfirmed call waits for the conversation to confirm it (answer 186), which only
  // Scoping records or asks for, so until the file is ready every customer turn keeps Scoping,
  // whatever the call made the router read (a price promised on the call reads as after_quote).
  const awaitingConfirm =
    turn.kind !== 'call_transcript' &&
    (file.stage === 'first_contact' || file.stage === 'scoping') &&
    !!file.job.type &&
    !jobConfirmedOnConversation(file);
  const scoping =
    awaitingConfirm || isScopingSubject(file, continuity, turn, reading?.turnKind ?? null, asks);
  // R8: a person with an open booking or job. Scoping never runs first (answers 156, 183: a booked job
  // stays with the desk; the one open-job case went to Scoping and was quoted afresh). A turn nobody
  // classified is never scoped on that guess: Scheduling and Service take it. A turn read as new work
  // keeps the lanes it asked for: a lane beside Scoping leads, the new work is still scoped and quoted,
  // and Scheduling runs only where the turn asks about timing.
  const booking = !awaitingConfirm && !sendNothing && !portal ? openBookingOf(file) : null;
  const guessed: Subject[] =
    booking && unclassified === 'scoping' ? lanesFor('job_in_progress', file.stage) : [unclassified];
  let fitted = intent
    ? fitLanes(file, asks, awaitingConfirm ? ['scoping'] : [], scoping, turn.body)
    : fitLanes(file, asks, guessed, scoping, turn.body);
  if (booking && !intent && guessed[0] !== unclassified)
    nets.push(
      netLine('R8', `${booking}: an unclassified turn goes to ${guessed.join(' and ')}, never Scoping`),
    );
  if (booking && fitted.lanes[0] === 'scoping' && fitted.lanes.length > 1) {
    fitted = { ...fitted, lanes: [...fitted.lanes.slice(1), 'scoping'] };
    nets.push(
      netLine('R8', `${booking}: ${fitted.lanes[0]} leads, Scoping never first, the new work still scoped`),
    );
  }
  const out: RouterOutput = {
    subjects: fitted.lanes,
    proposedStage: reading?.proposedStage ?? (file.stage === 'first_contact' ? 'scoping' : file.stage),
    party: reading?.party ?? 'customer',
    exception: reading?.exception ?? null,
    turnKind: reading?.turnKind ?? 'other',
  };
  // R2, the money belt: price words in the turn, after a quote exists. Before any quote, price words
  // about the jobs they have listed hold nothing (answer 164, narrowing answer 21): the price comes
  // with the quote, no figure and no timeframe meanwhile, and no flag; with no job listed, or for a rate,
  // a haggle or an invoice matter, it is Ben's before then (lexicon.ts `moneyIsTermsOrHaggle`). The model's own money reading is stood down the same way.
  const moneyWords = belts.money ?? (out.exception === 'money' ? turn.body.trim().slice(0, 80) : null);
  const quoteExists = quoteExistsOn(file, liveFigureRefs, expiredRefs);
  const jobListed = jobsListedOn(file, turn);
  const moneyBeforeQuote =
    !!moneyWords &&
    !portal &&
    !quoteExists &&
    jobListed &&
    !moneyIsTermsOrHaggle(turn.body) &&
    !asksAboutInvoice(turn.body);
  if (moneyBeforeQuote)
    nets.push(
      netLine(
        'R2',
        `price words before any quote (${quoted(moneyWords)}): no hold, no figure and no timeframe; the price comes with the quote (answer 164)`,
      ),
    );
  // Goal 4: a quote that is live for figures answers its own (checklist 5.3 replaces 2.7), and an
  // acceptance is Quoting's turn. Its hook reads one money exception, so it is handed money whichever
  // raised it, the belt or the model, beside anything else the model read.
  const moneyRaised = !!moneyWords && !moneyBeforeQuote;
  const handed: RouterOutput = {
    ...out,
    subjects: [...out.subjects],
    exception: moneyRaised ? 'money' : moneyBeforeQuote ? null : out.exception,
  };
  const quoting = (hooks.quoting ?? noQuotingRoute)(file, turn, handed, liveFigureRefs, expiredRefs);
  out.turnKind = handed.turnKind;
  // The same hook for Service: money on a known customer's invoice is read from the invoice row, never guessed.
  const known = !!turn.customerId;
  const moneyToService =
    moneyRaised && !quoting.moneyToQuoting && !portal && known && invoiceMoneyQuestion(turn.body);
  if (moneyToService && !handed.subjects.includes('service')) handed.subjects.unshift('service');
  if (moneyRaised && !portal && !sendNothing) {
    const went = quoting.moneyToQuoting
      ? 'to Quoting, which answers it from a live line or holds it'
      : moneyToService
        ? 'to Service, which answers it from the invoice row or holds it'
        : 'held for Ben: beyond any live line or invoice';
    nets.push(
      netLine(
        'R2',
        `price words ${quoteExists ? 'after a quote' : 'before any quote'} (${quoted(moneyWords)}): ${went}`,
      ),
    );
  }
  // A lane a hook put first keeps its place; the subjects it displaced past two are held (X31). A
  // portal action is the quote page's acceptance: Quoting's alone, and nothing on it is held.
  const firstLanes = handed.subjects.filter((l) => !fitted.lanes.includes(l));
  const refitted = portal
    ? { lanes: handed.subjects.slice(0, MAX_LANES), held: [] }
    : firstLanes.length
      ? fitLanes(file, asks, intent ? firstLanes : [...firstLanes, ...guessed], scoping, turn.body)
      : fitted;
  out.subjects = sendNothing ? [] : refitted.lanes;
  // R12: a turn read as nothing but a change of details or a question about the business does not
  // drop the job the conversation is still scoping.
  //
  // The router names the subjects it reads, and a reading that names only one leaves the other half
  // of a mixed turn with no lane and no record either, since `fitLanes` can only hold a subject the
  // reading named: the half nobody labelled is not held, it is gone. Nothing in the route can tell a
  // dropped half from a turn that only had one - that is what the reading was for - so this fires on
  // the one shape where the reading says nothing about the job either way: every subject it named is
  // one that is never about a job (`NOT_ABOUT_THE_JOB`), while the conversation's own intent says a
  // job is still being scoped. A turn read as a chase, an after-quote question, a booking or a
  // payment is itself about a job and is left alone.
  //
  // The lane goes on last, inside the two-lane cap, so every hook's lane and R8's "Scoping never
  // first" keep their places and no subject becomes a third lane (X31). It only ever adds a lane: it
  // never silences a turn, it never makes the desk speak on a turn no lane was answering, and it
  // changes nothing about what any lane may say - a fact's speakability is the fact's (case-file.ts
  // `contextSpeakable`), not the lane's, so a carried detail is no more sayable with Scoping routed
  // than it is on the reading that named both halves in the first place.
  //
  // Authority: answer 139, "with new work in the same message, carry on quoting"; answer 155, "a
  // hold should take the single item to a person, not stop the whole conversation"; answer 14. It
  // is the rule R1 already keeps for gas beside work we do, applied to the half a single label
  // drops. Found by the live drive of 25 Sep 2026: a turn that both probed for the address we hold
  // and carried job content had its job half left unscoped, because one classification was applied
  // to everything. The page (`§nets`) lists R1 to R11 and does not name this one; the name R12 is
  // the build's, and is reported as such.
  //
  // A turn that routed no lane at all (a call asked for, which no lane answers) keeps no lane here:
  // whether the job half is then answered is not this net's to decide. It is still recorded and
  // held, since a half nobody answered and nobody can see is the fault this net exists for. A turn
  // that stops the conversation or takes a fixed line is left to that path entirely.
  const jobLane =
    !portal &&
    !sendNothing &&
    continuity === 'shift' &&
    asks.length &&
    !asks.some((a) => stopsTheConversation(a.intent))
      ? jobLaneInHand(file)
      : null;
  const unnamedHalf =
    jobLane && !out.subjects.includes(jobLane) ? { intent: file.intent!, lane: jobLane } : null;
  const shifted =
    unnamedHalf &&
    `the turn shifts to ${intent} while the conversation's ${unnamedHalf.intent} is still ${unnamedHalf.lane}'s`;
  let unnamed: Route['unnamed'];
  if (unnamedHalf && out.subjects.length && asks.every((a) => NOT_ABOUT_THE_JOB.has(a.intent))) {
    if (out.subjects.length < MAX_LANES) {
      out.subjects = [...out.subjects, unnamedHalf.lane];
      unnamed = { ...unnamedHalf, what: 'kept' };
      nets.push(
        netLine(
          'R12',
          `${shifted}: ${unnamedHalf.lane} kept beside ${out.subjects.slice(0, -1).join(' and ')}, last, so the job half is still answered, and the conversation's intent stays with the job`,
        ),
      );
    } else {
      unnamed = { ...unnamedHalf, what: 'not_routed' };
      // Not recovered, so it is a held item as any unanswered subject is (X31): the only turn on
      // which the class still costs the customer an answer is the one that leaves a card saying so.
      refitted.held.push({ intent: unnamedHalf.intent, asked: THE_JOB_IN_HAND, why: 'not_routed' });
      nets.push(
        netLine(
          'R12',
          `${shifted}: both lanes are taken by ${out.subjects.join(' and ')}, so the job half is held rather than routed (X31)`,
        ),
      );
    }
  } else if (unnamedHalf && !out.subjects.length) {
    unnamed = { ...unnamedHalf, what: 'not_routed' };
    refitted.held.push({ intent: unnamedHalf.intent, asked: THE_JOB_IN_HAND, why: 'not_routed' });
    nets.push(
      netLine(
        'R12',
        `${shifted}: the turn routes no lane, so the job half is held rather than routed, and no lane is added`,
      ),
    );
  }
  // The belts: regulated and money are holds the model cannot unsay. Each adds to what the model
  // read; neither displaces it, so a price question that also asks for a call carries both. Money
  // Quoting took is Quoting's to hold; a portal action raises nothing, as the hook clears it.
  const raised = new Set<Exception>();
  if (!portal) {
    if (belts.regulated) raised.add('regulated');
    if (moneyRaised && !quoting.moneyToQuoting && !moneyToService) raised.add('money');
    // Stress is the customer saying how they feel, in their own words (ruling 238). A reading that names it on a
    // turn whose words carry none ("water is pouring out and I can't stop it", "things are hectic") has read the
    // job's urgency or their day as stress, and holding that part leaves a plain enquiry unanswered (the journey
    // catalogue of 4 Oct 2026, ranked fix 2). So stress is held on the customer's words, which the belt reads, and
    // a reading that names it alone is kept on the route as what it was and holds nothing.
    const stressUnsaid = out.exception === 'stress' && !belts.stress;
    if (stressUnsaid)
      nets.push(
        netLine(
          'R13',
          `the router read stress in words that carry none (${quoted(turn.body)}): the job's urgency is not stress, so nothing is held`,
        ),
      );
    if (out.exception && out.exception !== 'money' && !stressUnsaid) raised.add(out.exception);
    // R13 (answers 212, 238): the belts' complaint family only where the model named none of it, and anger and stress whatever it named.
    if (beltFamily && !modelFamily) raised.add(beltFamily);
    if (belts.anger) raised.add('anger');
    if (belts.stress) raised.add('stress');
    // A complaint-family reading or belt already names which of the three it is; the intent alone says only "one of them".
    const familyNamed = !!modelFamily || !!beltFamily;
    for (const a of asks) {
      const e = FIXED_LINE_OF_INTENT[a.intent];
      if (e && !(e === 'complaint' && familyNamed)) raised.add(e);
    }
  }
  const exceptions = sendNothing
    ? []
    : Array.from(raised).sort((a, b) => EXCEPTION_GRAVITY[a] - EXCEPTION_GRAVITY[b]);
  // A reading that failed is asked what it named, and only that: the hint that a person should look at
  // this turn rather than let the fallback route answer it as an ordinary enquiry (`fallbackNamed`).
  // Read after the belts and R2, because what the code already re-read is exactly what needs no hint.
  // A portal action is the quote page's acceptance and nothing on it is held (`§routing` step 3), so it
  // raises no hint either; it carries no words of the customer's for a reading to have named one from.
  const fallbackNamed = reading || sendNothing || portal ? [] : namedInFailedReading(res.raw, belts);
  // A stage the router proposes that the file cannot take stays where it is; the desk applies it through set_stage.
  // Everything the reading carried but its one exception, which `exceptions` replaces.
  const rest: Omit<RouterOutput, 'exception'> = {
    subjects: out.subjects,
    proposedStage: out.proposedStage,
    party: out.party,
    turnKind: out.turnKind,
  };
  return {
    ...rest,
    continuity,
    intent,
    asks,
    held: refitted.held,
    ...(unnamed ? { unnamed } : {}),
    exceptions,
    belts,
    nets: sendNothing ? [] : nets,
    moneyToQuoting: quoting.moneyToQuoting,
    moneyToService,
    ...(moneyBeforeQuote && !sendNothing ? { moneyBeforeQuote: true } : {}),
    sendNothing,
    // Read for the soft flag alone (keep-an-eye.ts), and never on a turn nothing is sent on.
    companyName: (!sendNothing && reading?.companyName?.trim().slice(0, 80).trim()) || null,
    fallback: !reading,
    fallbackNamed,
    call: res.record,
    error: reading ? null : (res.error ?? (res.refused ? 'the model declined the request' : 'no reading')),
  };
}

/**
 * A sales turn's stored route (the catalogue's "Not a customer: sales"; `§who` "Not a customer": "A
 * router outcome, not a lane: no specialist, no composer"; answer 149): intent `sales` and no lane.
 * The one reading api/sales-calls.ts makes to put a messaging file on the sales list beside the
 * sales calls, so the desk and the list agree on what a sales turn is.
 */
export function isSalesRoute(r: Pick<RouteRecord, 'intent' | 'lanes'> | null | undefined): boolean {
  return !!r && r.intent === 'sales' && r.lanes.length === 0;
}

/**
 * An inbound WhatsApp or SMS message (answer 149, "Sales pitches on WhatsApp or SMS") whose stored
 * route, its own or that of the burst it was read in (`RouteRecord.messages`), is a sales turn's. A call's reading is the call classifier's; an email or a web form the
 * router reads as sales is not one of these, and the desk holds it on Ben's card instead.
 */
export function isSalesMessageTurn(file: CaseFile, turn: Turn): boolean {
  if (turn.direction !== 'inbound' || turn.kind === 'call_transcript') return false;
  if (turn.channel !== 'whatsapp' && turn.channel !== 'sms') return false;
  return isSalesRoute(file.routes?.find((r) => r.turnId === turn.id || !!r.messages?.includes(turn.id)));
}

/**
 * Every inbound turn on the file is a sales message (`isSalesMessageTurn`), with no call of any
 * kind: the desk cannot read a call's verdict, so only such a file is left unheld for the sales
 * list. Any other file carrying a pitch has it held on Ben's card (desk.ts).
 */
export function onlySalesMessages(file: CaseFile): boolean {
  return file.turns.every((t) => t.direction !== 'inbound' || isSalesMessageTurn(file, t));
}

/** A route for the desk's own background step, with no customer turn read: Quoting's alone (desk.ts recoverDraft). */
export function quotingOnlyRoute(file: CaseFile): Route {
  return {
    continuity: 'continue',
    intent: file.intent ?? null,
    asks: [],
    subjects: ['quoting'],
    held: [],
    proposedStage: file.stage,
    party: 'customer',
    turnKind: 'other',
    exceptions: [],
    belts: { ...NO_BELTS },
    nets: [],
    moneyToQuoting: false,
    sendNothing: false,
    companyName: null,
    fallback: false,
    fallbackNamed: [],
    error: null,
    call: {
      role: 'router',
      model: 'none',
      effort: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costPence: 0,
      durationMs: 0,
    },
  };
}

/**
 * Step 5: the route is kept on the conversation, and the conversation's intent changes here and
 * only here, with the turn that caused it (Contract 2). "Not ready yet, or more to follow" leaves
 * the conversation's intent where it was, as its current lane does, and so does a turn on which R12
 * kept the job lane: the job is still being scoped, so the customer's next turn answering it still
 * reaches Scoping. The stored route's `intent` is still the reading's.
 */
export function keepRoute(file: CaseFile, turn: Turn, r: Route, deps: CaseFileDeps = {}): RouteRecord | null {
  const jobKept = r.unnamed?.what === 'kept';
  if (r.intent && !r.sendNothing && !jobKept && r.intent !== 'not_ready_or_more' && r.intent !== file.intent)
    setIntent(file, r.intent, turn.id, deps);
  const kept = recordRoute(
    file,
    {
      turnId: turn.id,
      ...(turn.burst && turn.burst.length > 1 ? { messages: [...turn.burst] } : {}),
      intent: r.intent,
      continuity: r.continuity,
      party: r.party,
      lanes: [...r.subjects],
      held: r.held.map((h) => ({ ...h })),
      // The reading itself, so the record says whether one lane came of one subject or of two
      // sharing a lane, and a single label over a mixed turn is findable in the record (R12).
      ...(r.asks.length ? { asks: r.asks.map((a) => a.intent) } : {}),
      ...(r.unnamed ? { unnamed: { ...r.unnamed } } : {}),
      exceptions: [...r.exceptions],
      nets: [...r.nets],
      reason: r.error ? `router error: ${r.error}` : `turn ${r.turnKind}`,
      // The names the failed reading carried go on the record, never the text they came from: what the
      // hint was is readable afterwards without the output's words being kept anywhere (`fallbackNamed`).
      ...(r.fallback
        ? {
            fallback: {
              error: r.error ?? 'no reading',
              failed: null,
              pagedAt: null,
              ...(r.fallbackNamed.length ? { named: [...r.fallbackNamed] } : {}),
            },
          }
        : {}),
    },
    deps,
  );
  return kept.ok ? kept.value : null;
}

/**
 * Contract 3a, the lane registry (the page's `§routing`, "Directory: the lane registry"; X4).
 *
 * Not memory, and not about any one customer: a fixed list, set once, of which lane serves which
 * intent at which stage, and the tool server it works through. The conversation's intent lives on
 * the conversation (case-file.ts `intent`); once the router has named it, this directory says who
 * works on it. A new lane is one more entry here and needs no change to the router (answer 26).
 *
 * The catalogue's own column "Lanes (at most two)" is the source of every entry below:
 *   - Quote request: Scoping, then Quoting once ready. From `ready` Quoting serves it alone; Scoping runs at
 *     `ready` only where the router routes a scoping subject there: a further job, or a turn answering the
 *     job in hand with a photo, an answer or a promise of more (`lanesForScopingSubject`).
 *   - After quote, chasing a quote, accepting the quote in chat: Quoting.
 *   - Booking, changing a booked date: Scheduling.
 *   - Paying or invoice: Service (and Quoting for a quote line: the router's money hook adds it).
 *   - Job in progress: Scheduling, Service.
 *   - General question, aftercare, change of details, someone else about an existing job: Service.
 * The intents the catalogue gives no lane are in `WITHOUT_A_LANE`, each with how the page handles
 * it instead; those on which nothing is sent and the turn is listed for Ben (a supplier, a wrong
 * number, a sales pitch) are in `SEND_NOTHING`.
 * An intent in neither is a held item flagged "no lane" (answer 165; X30).
 */
import { STAGES, type Intent, type Stage } from './case-file';

export const LANES = ['scoping', 'quoting', 'scheduling', 'service', 'diy_first'] as const;
export type Lane = (typeof LANES)[number];

export interface LaneServes {
  intent: Intent;
  stages: readonly Stage[];
}

export interface LaneEntry {
  lane: Lane;
  /** The intents it serves, and at which stages (Contract 3a). */
  serves: readonly LaneServes[];
  /** The tool server it works through (the page's `§mcp`, answer 178). */
  toolServer: string;
  /** Registered to prove the seam and serving nothing yet (the page's reserved DIY-first lane). */
  reserved?: true;
  /**
   * The lane answers any question put to it from a source, or holds it as no source for Ben, so a
   * question routed to it is never left with neither (answer 4). A subject the two-lane cap leaves
   * room for only one of its lanes takes this one where it can (router.ts `fitLanes`): the lane
   * beside it answers only its own kind of question and says nothing to the rest.
   */
  answersOrHolds?: true;
}

const ALL_STAGES: readonly Stage[] = STAGES;
const BEFORE_READY: readonly Stage[] = ['first_contact', 'scoping'];
const UNTIL_QUOTED: readonly Stage[] = [...BEFORE_READY, 'ready'];
const FROM_READY: readonly Stage[] = ['ready', 'quoted', 'accepted', 'booked', 'done'];

const everyStage = (...intents: Intent[]): LaneServes[] =>
  intents.map((intent) => ({ intent, stages: ALL_STAGES }));

/** The directory, in the order a turn's lanes are named when one intent is served by two. */
export const LANE_REGISTRY: readonly LaneEntry[] = [
  { lane: 'scoping', toolServer: 'scoping', serves: [{ intent: 'quote_request', stages: BEFORE_READY }] },
  {
    lane: 'quoting',
    toolServer: 'quoting',
    serves: [
      { intent: 'quote_request', stages: FROM_READY },
      ...everyStage('after_quote', 'chasing_quote', 'accepting_in_chat'),
    ],
  },
  {
    lane: 'scheduling',
    toolServer: 'diary',
    serves: everyStage('booking', 'job_in_progress', 'changing_booked_date'),
  },
  {
    lane: 'service',
    toolServer: 'service',
    answersOrHolds: true,
    serves: everyStage(
      'paying',
      'job_in_progress',
      'general_question',
      'aftercare',
      'change_of_details',
      'someone_else_existing_job',
    ),
  },
  { lane: 'diy_first', toolServer: 'troubleshooting', serves: [], reserved: true },
];

/**
 * The catalogue's intents that route to no lane, and what the page has the desk do instead. Each is
 * handled by its own path, not by a lane, so none of them is a "no lane" held item.
 */
export const WITHOUT_A_LANE: Readonly<Partial<Record<Intent, string>>> = {
  complaint_refund_trust: "a fixed line: Ben's reviewed line, then Ben only (answers 21, 89, 179)",
  sales:
    'nothing sent, no specialist and no composer: the file joins the one-tap close list beside the sales calls, where Ben may send the reviewed polite no by hand (answers 135, 149)',
  asking_for_call: "the accepted call goes on Ben's list until rung or cancelled (answer 143)",
  stop_messaging: 'tier one: nothing more is sent, and it is flagged to Ben (answers 131 to 133, 179)',
  not_ready_or_more: 'none, or the current lane: one acknowledgement, then quiet (answers 8, 19)',
  regulated_work:
    "a fixed line: R1, Ben's fixed line and a notice to Ben, then the desk carries on (answers 21, 89, 169, 254)",
  not_a_customer:
    'nothing sent; listed for Ben as one held item on his card (answer 147: suppliers and wrong numbers are out of scope)',
};

/**
 * The intents on which the desk sends nothing and lists the turn for Ben. The router marks a turn
 * carrying nothing but these `sendNothing`, and the desk stops it where it reads the route, before
 * any specialist or the composer. Where it is listed depends on the intent:
 *   - "Not a customer: supplier, wrong number" ("Nothing sent; listed for Ben", answer 147): one
 *     item on Ben's card that the sender's later messages note onto.
 *   - "Not a customer: sales" ("Nothing sent. Onto the one-tap close list beside the sales calls;
 *     the reviewed polite no is there for Ben to send by hand", answers 135, 149): a file of
 *     nothing but WhatsApp or SMS pitches joins the sales list (api/sales-calls.ts reads the stored
 *     route) with nothing held; a pitch on any other file is held on Ben's card as a supplier's is
 *     (desk.ts, `onlySalesMessages`).
 */
export const SEND_NOTHING: ReadonlySet<Intent> = new Set<Intent>(['not_a_customer', 'sales']);

/**
 * The lanes serving an intent at a stage, in registry order. Empty for an intent handled without a
 * lane and for one the registry has no lane for; `hasNoLane` tells the two apart.
 */
export function lanesFor(
  intent: Intent,
  stage: Stage,
  registry: readonly LaneEntry[] = LANE_REGISTRY,
): Lane[] {
  return registry
    .filter((e) => !e.reserved && e.serves.some((s) => s.intent === intent && s.stages.includes(stage)))
    .map((e) => e.lane);
}

/** An intent the registry has no lane for at this stage and the page does not handle without one: a held item flagged "no lane" (Contract 3a). */
export function hasNoLane(
  intent: Intent,
  stage: Stage,
  registry: readonly LaneEntry[] = LANE_REGISTRY,
): boolean {
  return !WITHOUT_A_LANE[intent] && lanesFor(intent, stage, registry).length === 0;
}

/**
 * The lanes for a subject the router reads as Scoping's: a further job the turn adds (the page's
 * `§routing` step 2), or a turn answering the job in hand (a photo, an answer to our question, a
 * promise of more). Until the conversation's quote is sent it is served as at first contact, beside
 * the lanes it has now: at `ready`, such a quote request is Scoping's for the job and Quoting's for
 * the draft. An after-quote reading before the quote is sent is still about the job in hand, so it
 * is served the same way (answer 92). This is the only way Scoping serves a quote request at `ready`;
 * a bare quote request that only continues the conversation is Quoting's alone there.
 */
export function lanesForScopingSubject(
  intent: Intent,
  stage: Stage,
  registry: readonly LaneEntry[] = LANE_REGISTRY,
): Lane[] {
  const now = lanesFor(intent, stage, registry);
  if (!UNTIL_QUOTED.includes(stage)) return now;
  const asFirstContact = intent === 'after_quote' ? 'quote_request' : intent;
  return Array.from(new Set([...lanesFor(asFirstContact, 'first_contact', registry), ...now]));
}

/** A turn the router cannot classify goes to Scoping before ready and to Service after (the original's Contract 3; X30). */
export function unclassifiedLane(stage: Stage): Lane {
  return BEFORE_READY.includes(stage) ? 'scoping' : 'service';
}

/** A lane that answers or holds whatever it is asked (`LaneEntry.answersOrHolds`). */
export function answersOrHolds(lane: Lane, registry: readonly LaneEntry[] = LANE_REGISTRY): boolean {
  return !!registry.find((e) => e.lane === lane)?.answersOrHolds;
}

/** The tool server a lane works through. */
export function toolServerOf(lane: Lane, registry: readonly LaneEntry[] = LANE_REGISTRY): string | null {
  return registry.find((e) => e.lane === lane)?.toolServer ?? null;
}

/**
 * Contract 3, the lane router (the page's `§routing`): one customer turn on a conversation the case
 * router has already chosen (`./case`), read by the router model at low effort with structured
 * output and no prose, and mapped to the lanes that answer it.
 *
 *   Step 1, read: the conversation's intent now and the changes to it, the stage, the parties and
 *     the thread. Code, no model (`./prompt.ts`).
 *   Step 2, decide: does this turn continue the conversation's intent, shift it, or add a further
 *     job? The model reads it; code checks it against the stored intent, so a "continue" that names
 *     another intent is stored as the shift it is, and a conversation with no intent yet is a new job.
 *   Step 3, name: the intent now, every subject the turn asks about (each one an intent), the party
 *     addressed and any exception. The lane registry (lane-registry.ts), not this code, maps each
 *     subject to its lanes, and a turn routes at most two (`./lanes.ts`). A subject no lane room is
 *     left for is a held item, never a third lane (X31); a subject the registry has no lane for is a
 *     held item flagged "no lane" (Contract 3a). A turn whose every subject the registry lists in
 *     `SEND_NOTHING` (a supplier, a wrong number, a sales pitch) is marked `sendNothing`, whatever lead
 *     intent the model named: the desk sends nothing and lists it for Ben. Beside a customer subject,
 *     that part is a held item of its own. A turn carrying nothing but sales pitches is stored with
 *     intent `sales` and no lane, whatever the model named as its lead intent, because that stored
 *     route is what puts the file on the sales list (`isSalesRoute`; the catalogue's "Not a customer:
 *     sales", answer 149).
 *   Step 4, nets: the written safety nets (the page's `§nets`, R1 to R13), one file each under
 *     `./nets`, add to the reading and every firing is stored beside it in `nets`, by the rule's page
 *     name and what it did. A net may add a held item, or add or swap a lane within the two-lane cap;
 *     it never makes a third lane (X31) and never makes the desk silent where it would otherwise
 *     answer. The ones that read the turn fire here, in this order: R1 (gas or asbestos words), R13
 *     (a complaint, a refund request, a trust doubt, anger or stress in the customer's words, each a
 *     belt beside the model's own field), R3 (an areas question, retired as a net), R4 (a change of
 *     details), R5 (invoice words from a customer bound through a proven channel), R7 (date words from
 *     a person with a live quote), R10 ("can you help me book?"), R8 (a person with an open booking or
 *     job: Scoping never leads), R2 (price words, after a quote exists) and R12 (a turn read as nothing
 *     but a change of details or a question about the business keeps the lane the job in hand is
 *     with). R6 (the composer writes "I'll check") and the belts the desk keeps under the router are
 *     noted onto the stored route as they fire (`noteNet`). R9 is the outbound call path's, R11 the
 *     readiness rule's.
 *   Step 5, store: `keepRoute` (`./store.ts`) puts the route on the conversation and changes its
 *     intent, with the turn that caused it (Contract 2), except where R12 kept the job lane.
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
import {
  angerMatch,
  complaintMatch,
  jobConfirmedOnConversation,
  mediaCountLabel,
  MAX_LANES,
  moneyQuestionMatch,
  personContextFacts,
  refundMatch,
  regulatedDenied,
  regulatedMatch,
  withoutGasRecordAsk,
  SEND_NOTHING,
  stressMatch,
  trustDoubtMatch,
  unclassifiedLane,
  type Belts,
  type CaseFile,
  type Exception,
  type Intent,
  type RouteContinuity,
  type Turn,
} from '@handy-os/desk';
import { ROUTER_MODEL, type ModelClient } from '../models/clients';
import { traceRoute } from '../trace-views';
import { continuityOf, fitLanes, isScopingSubject } from './lanes';
import type { NetContext } from './nets/context';
import { namedInFailedReading } from './nets/fallback';
import { regulatedNet } from './nets/r1-regulated';
import { bookingHelpNet } from './nets/r10-booking-help';
import { jobInHandNet } from './nets/r12-job-in-hand';
import { familiesOf, feelingsNet, raiseFeelings, stressUnsaidNet } from './nets/r13-complaint-and-feelings';
import { moneyNet, type RouteHooks } from './nets/r2-money';
import { areasNet } from './nets/r3-areas';
import { changeOfDetailsNet } from './nets/r4-change-of-details';
import { invoiceNet } from './nets/r5-invoice';
import { liveQuoteDatesNet } from './nets/r7-live-quote-dates';
import { openBookingLanes } from './nets/r8-open-booking';
import { askedToUpdate } from '../requote';
import { conversationLines, ROUTER_SYSTEM, threadFor } from './prompt';
import { routerOutputSchema } from './schema';
import { EXCEPTION_GRAVITY, FIXED_LINE_OF_INTENT, type Route, type RouterOutput } from './types';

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
  const gasWords = file.landlordAccount ? withoutGasRecordAsk(turn.body) : turn.body;
  const belts: Belts = {
    regulated: regulatedMatch(gasWords),
    money: moneyQuestionMatch(turn.body),
    complaint: complaintMatch(turn.body),
    refund: refundMatch(turn.body),
    trust_doubt: trustDoubtMatch(turn.body),
    anger: angerMatch(turn.body),
    stress: stressMatch(turn.body),
  };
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
    ...(askedToUpdate(file, turn)
      ? [
          `Pending: we asked her whether to update her quote for a change${
            file.requoteChange?.added.length ? ` adding ${file.requoteChange.added.join('; ')}` : ''
          }. Read whether the marked turn answers that (requoteAnswer).`,
        ]
      : []),
    `Full source input to classify: ${turn.body}`,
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
    system: ROUTER_SYSTEM,
    user,
    schema: routerOutputSchema,
    maxTokens: 1500,
  });
  const reading = res.output
    ? { ...res.output, communication: hooks.communication ?? res.output.communication }
    : null;
  // The fallback route (answer 170), and the route of a turn nobody can classify (X30): Scoping before ready, Service after.
  const unclassified = unclassifiedLane(file.stage);
  let said: Intent | null = reading?.intent ?? null;
  const asks = reading
    ? reading.asks.map((a) => ({
        intent: a.intent,
        asked: a.words.trim() || turn.body.slice(0, 200),
        ...(a.preference !== undefined ? { preference: a.preference } : {}),
        ...(a.priceNegotiation !== undefined ? { priceNegotiation: a.priceNegotiation } : {}),
      }))
    : [];
  if (reading?.communication.kind !== 'all_contact') {
    for (const ask of asks) {
      if (ask.intent === 'stop_messaging') ask.intent = 'change_of_details';
    }
    if (said === 'stop_messaging') said = asks[0]?.intent ?? 'change_of_details';
  }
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
  const ctx: NetContext = { file, turn, belts, reading, asks, nets: [], sendNothing, portal };

  // Step 4, the nets that read the turn, in the page's order.
  regulatedNet(ctx);
  const families = familiesOf(ctx);
  feelingsNet(ctx, families);
  areasNet(ctx);
  changeOfDetailsNet(ctx);
  invoiceNet(ctx);
  liveQuoteDatesNet(ctx, liveFigureRefs);
  bookingHelpNet(ctx);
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
  const { fitted, guessed } = openBookingLanes(ctx, { intent, awaitingConfirm, scoping, unclassified });
  const out: RouterOutput = {
    subjects: fitted.lanes,
    proposedStage: reading?.proposedStage ?? (file.stage === 'first_contact' ? 'scoping' : file.stage),
    party: reading?.party ?? 'customer',
    exception: reading?.exception ?? null,
    turnKind: reading?.turnKind ?? 'other',
  };
  const money = moneyNet(ctx, out, liveFigureRefs, expiredRefs, hooks);
  // A lane a hook put first keeps its place; the subjects it displaced past two are held (X31). A
  // portal action is the quote page's acceptance: Quoting's alone, and nothing on it is held.
  const firstLanes = money.handed.subjects.filter((l) => !fitted.lanes.includes(l));
  const refitted = portal
    ? { lanes: money.handed.subjects.slice(0, MAX_LANES), held: [] }
    : firstLanes.length
      ? fitLanes(file, asks, intent ? firstLanes : [...firstLanes, ...guessed], scoping, turn.body)
      : fitted;
  out.subjects = sendNothing ? [] : refitted.lanes;
  const unnamed = jobInHandNet(ctx, continuity, intent, out, refitted.held);

  // The belts: regulated and money are holds the model cannot unsay. Each adds to what the model
  // read; neither displaces it, so a price question that also asks for a call carries both. Money
  // Quoting took is Quoting's to hold; a portal action raises nothing, as the hook clears it.
  const raised = new Set<Exception>();
  if (!portal) {
    if (belts.regulated) raised.add('regulated');
    if (money.moneyRaised && !money.moneyToQuoting && !money.moneyToService) raised.add('money');
    const stressUnsaid = stressUnsaidNet(ctx, out.exception);
    // The customer said in so many words that it is not gas ("not the boiler or anything gas"): the
    // model's reading of regulated work gives way to it (the sweep's s030, told twice we don't do gas).
    // A landlord asking after their own gas record is answered from it, whatever the model read.
    const gasDenied = regulatedDenied(turn.body) || (gasWords !== turn.body && !belts.regulated);
    const kept = (e: Exception) => !(e === 'regulated' && gasDenied);
    if (out.exception && out.exception !== 'money' && !stressUnsaid && kept(out.exception))
      raised.add(out.exception);
    raiseFeelings(ctx, families, raised);
    // A complaint-family reading or belt already names which of the three it is; the intent alone says only "one of them".
    const familyNamed = !!families.modelFamily || !!families.beltFamily;
    for (const a of asks) {
      const e = FIXED_LINE_OF_INTENT[a.intent];
      if (e && !(e === 'complaint' && familyNamed) && kept(e)) raised.add(e);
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
    ...(reading ? { communication: reading.communication } : {}),
    ...(reading?.scopeAmendment && turn.body.includes(reading.scopeAmendment.words)
      ? { scopeAmendment: reading.scopeAmendment }
      : {}),
    ...(reading?.requoteAnswer ? { requoteAnswer: reading.requoteAnswer } : {}),
    continuity,
    intent,
    asks,
    held: refitted.held,
    ...(unnamed ? { unnamed } : {}),
    exceptions,
    belts,
    nets: sendNothing ? [] : ctx.nets,
    moneyToQuoting: money.moneyToQuoting,
    moneyToService: money.moneyToService,
    ...(money.moneyBeforeQuote && !sendNothing ? { moneyBeforeQuote: true } : {}),
    sendNothing,
    // Never kept from a turn nothing is sent on.
    companyName: (!sendNothing && reading?.companyName?.trim().slice(0, 80).trim()) || null,
    fallback: !reading,
    fallbackNamed,
    call: res.record,
    error: reading ? null : (res.error ?? (res.refused ? 'the model declined the request' : 'no reading')),
  };
}

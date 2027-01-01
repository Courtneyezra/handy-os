/**
 * What the lane router hands the desk (`Route`), the vocabulary it is stored in, and the bookkeeping
 * every net shares: the gravity order of exceptions and the stored net lines (`netLine`, `noteNet`).
 * The vocabulary lives with the record (@handy-os/desk route-types.ts) and is re-exported here.
 */
import {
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
  type CaseFile,
  type Continuity,
  type Exception,
  type HeldAsk,
  type HoldException,
  type Intent,
  type Lane,
  type ModelCallRecord,
  type R13Belt,
  type RouteContinuity,
  type RoutedParty,
  type RouteRecord,
  type RouteTurnKind,
  type Turn,
} from '@handy-os/desk';
import type { CommunicationVerdict, RawRouterOutput } from './schema';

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
export type TurnKind = RouteTurnKind;

/** What the money hooks read and move (`QuotingRouteHook`): the lanes, the exception and the turn kind. */
export interface RouterOutput {
  subjects: Subject[];
  proposedStage: RawRouterOutput['proposedStage'];
  party: RoutedParty;
  exception: Exception | null;
  turnKind: TurnKind;
}

/** Gravest first: the order the desk takes an exception in, so one fixed-line-only reason outranks the rest. Keyed by every exception, so a new one cannot go unranked. */
export const EXCEPTION_GRAVITY: Record<Exception, number> = {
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
  /** The router's own reading, or the intake's where it read the turn (`RouteHooks`). */
  communication?: CommunicationVerdict;
  scopeAmendment?: { words: string; added?: string[]; askedPrice?: boolean; asksOutright?: boolean };
  /** Her answer to the desk's question whether to update her quote, as the reading judged it against the pending change. */
  requoteAnswer?: 'yes' | 'no';
  /** Continue, shift, a further job, or a new job on a conversation with no intent yet. */
  continuity: RouteContinuity;
  /** The intent the router named for this turn; null when it could not classify it (X30) or failed. */
  intent: Intent | null;
  /** Every subject the turn asked about, primary first. */
  asks: Array<{ intent: Intent; asked: string; preference?: boolean; priceNegotiation?: boolean }>;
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
   * The company the person named as theirs on this turn, when they named one: the desk keeps it on
   * their conversation, for Ben's keep-an-eye badge (answer 159) and the customer reading. Null on
   * every other turn, and on the fallback route.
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

/** The three exceptions Ben's own line answers before the conversation stops (answers 21, 89, 179). */
export const COMPLAINT_FAMILY: ReadonlySet<Exception> = new Set<Exception>([
  'complaint',
  'refund',
  'trust_doubt',
]);

/** An intent the catalogue answers with a fixed line raises its exception, so the fixed-line hold does not rest on the model also naming it. */
export const FIXED_LINE_OF_INTENT: Partial<Record<Intent, Exception>> = {
  complaint_refund_trust: 'complaint',
  regulated_work: 'regulated',
};

export function isBeltName(e: string): e is BeltName {
  return (BELT_NAMES as readonly string[]).includes(e);
}

/** The text a belt matched for an exception, for the hold's record; the turn itself when no belt read it. */
export function matchFor(route: Route, exception: Exception, body: string): string {
  if (isBeltName(exception) && route.belts[exception]) return route.belts[exception]!;
  return body.slice(0, 80);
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

/** A customer's words, cut short and quoted, for a stored net line. */
export const quoted = (words: string | null | undefined): string => `"${(words ?? '').trim().slice(0, 60)}"`;

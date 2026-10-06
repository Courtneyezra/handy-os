/**
 * The router's vocabulary, as the conversation record stores it: the exceptions a turn can raise,
 * the kinds of turn, how a turn continues the conversation, and the party it addresses. The router
 * itself (@handy-os/agents) reads a turn into these; they live here because the record, the guards
 * and the internal-strings census are written in them and none of those calls a model.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/router.ts`.
 */
import type { Intent } from './case-file';

export const EXCEPTIONS = [
  'money',
  'complaint',
  'refund',
  'trust_doubt',
  'anger',
  'stress',
  'regulated',
  'date_change',
  'callback',
] as const;
export type Exception = (typeof EXCEPTIONS)[number];
/**
 * The exceptions a deterministic belt re-reads from the turn's own words (lexicon.ts), beside the
 * model's field: R1's regulated work, R2's money, and R13's five (answers 212, 238). A date change and
 * a callback are the router's own reading, with the desk's belts under them noted onto the route.
 */
export const BELT_NAMES = [
  'regulated',
  'money',
  'complaint',
  'refund',
  'trust_doubt',
  'anger',
  'stress',
] as const satisfies readonly Exception[];
export type BeltName = (typeof BELT_NAMES)[number];
/** What each belt matched on the turn, or null: the record beside the model's reading. */
export type Belts = Record<BeltName, string | null>;
/** The five R13 belts, gravest first (answers 212, 238; the page's `§nets` R13). */
export const R13_BELTS = [
  'complaint',
  'refund',
  'trust_doubt',
  'anger',
  'stress',
] as const satisfies readonly BeltName[];
export type R13Belt = (typeof R13_BELTS)[number];
/** Every belt empty: the belts of a route no customer turn was read for. */
export const NO_BELTS: Readonly<Belts> = Object.freeze({
  regulated: null,
  money: null,
  complaint: null,
  refund: null,
  trust_doubt: null,
  anger: null,
  stress: null,
});
/** Everything a hold can be raised for: the router's exceptions plus the reasons a specialist's tools raise (Goal 6, server/comms-v2/service). */
export const HOLD_EXCEPTIONS = [
  ...EXCEPTIONS,
  'date_unconfirmed',
  'no_source',
  'not_converging',
  'change_of_details',
] as const;
export type HoldException = (typeof HOLD_EXCEPTIONS)[number];
export const TURN_KINDS = [
  'enquiry',
  'answer',
  'question',
  'short_pause',
  'promise_of_more',
  'acknowledgement',
  'decline',
  'not_ready',
  'other',
] as const;
/** What kind of turn the router read (never the record's `TurnKind`, which is how a turn arrived). */
export type RouteTurnKind = (typeof TURN_KINDS)[number];

/** At most two lanes a turn (the page's `§routing` step 3; Contract 3). */
export const MAX_LANES = 2;
/** Step 2 as the model reads it: the turn continues the conversation's intent, shifts it, or adds a further job. */
export const CONTINUITIES = ['continue', 'shift', 'further_job'] as const;
export type Continuity = (typeof CONTINUITIES)[number];
/** Step 2 as stored: a conversation with no intent yet is a new job (the page's walk, row 1). */
export type RouteContinuity = Continuity | 'new_job';
/**
 * The party the turn addresses (the page's `§drift` rows 18 and 72, reversed: "the party named in
 * the router's output", answer 26). Tenant and landlord are named and route like anyone else until
 * the landlord service attaches (answer 150).
 */
export const PARTIES = ['customer', 'tenant', 'landlord', 'someone_else'] as const;
export type RoutedParty = (typeof PARTIES)[number];

/** A subject the turn asked about and no lane will answer this turn: held for Ben (X31, Contract 3a). */
export interface HeldAsk {
  intent: Intent;
  /** The customer's words for it. */
  asked: string;
  /**
   * third_subject: both lanes were taken (X31). no_lane: the registry has no lane for the intent
   * (Contract 3a). not_a_customer: a supplier's or a wrong number's part of the turn, listed for Ben
   * (lane-registry.ts `SEND_NOTHING`, answer 147). sales: a sales pitch's part of the turn, on which
   * nothing is sent either (answer 149); a turn made of nothing else, on a file of WhatsApp and SMS
   * pitches alone (`onlySalesMessages`), is not held but listed on the sales list, so its record
   * here is the pitch, not a held item. not_routed: the half no reading named, which R12 could not
   * put back because both lanes were taken or the turn routed no lane at all; `asked` is the subject in the desk's own words, since
   * the customer did not ask for it on this turn.
   */
  why: 'third_subject' | 'no_lane' | 'not_a_customer' | 'sales' | 'not_routed';
}

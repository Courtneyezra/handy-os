/**
 * Operate: what needs a person at the desk, drawn from the commitment record, and the three things Ben
 * does about it: accept it, hand it on, or record his decision. A command names a commitment and never
 * carries a price, a customer's words or a person's contact details; the view holds none either.
 *
 * `BEN_SHORT_LIST` is the desk rulebook's short list of reasons a card reaches Ben (rule H1 and the
 * rules that name a card for him). The red-line check `routine work reached Ben` (@handy-os/evals)
 * reads it: a card outside it is routine work that should have been done without him.
 */
import { z } from 'zod';
import { CALLBACK_REASONS } from './commitments';
import { ROUTER_ESCALATIONS } from './router';
import type { ExceptionKind } from './exceptions';
import { ScreenObligation, ScreenSubject } from './screen-view';
import type { ApiRoute } from './api';
import { OUTREACH_CALL_READY_REASON } from './skills';

const id = z.string().min(1);

/** A card as the short list reads it: what kind it is, why it was raised, and what a routed message was escalated for. */
export interface BenCard {
  kind: ExceptionKind;
  reason: string;
  escalations?: readonly string[];
}

export interface BenReason {
  id: string;
  /** The rulebook rule that says a card reaches Ben for this. */
  rule: string;
  label: string;
  matches: (card: BenCard) => boolean;
}

/** `desk_model_unavailable` (@handy-os/desk): rule H8's card, two hours after the retries run out. */
const MODEL_UNAVAILABLE = 'desk_model_unavailable';

export const BEN_SHORT_LIST: readonly BenReason[] = [
  { id: 'complaint', rule: 'H1', label: 'A complaint about us', matches: (c) => c.kind === 'complaint' },
  {
    id: 'refund',
    rule: 'H1',
    label: 'A refund',
    matches: (c) => c.kind === 'refund' || c.kind === 'below_paid',
  },
  {
    id: 'router_escalation',
    rule: 'H1',
    label: 'A complaint, safety, legal or urgent matter the router found',
    matches: (c) =>
      c.kind === 'escalation' &&
      (c.escalations?.length ? [...c.escalations] : [c.reason]).some(
        (why) => why !== 'low_confidence' && (ROUTER_ESCALATIONS as readonly string[]).includes(why),
      ),
  },
  {
    id: 'tree_work',
    rule: 'K9',
    label: 'Tree work Ben prices by hand',
    matches: (c) => c.kind === 'held' && c.reason === 'tree_work_priced_by_hand',
  },
  {
    id: 'nothing_bookable',
    rule: 'B2',
    label: 'A quote with nothing bookable on it',
    matches: (c) => c.kind === 'held' && c.reason === 'no_bookable_dates',
  },
  {
    id: 'call_back',
    rule: 'C8',
    label: 'A call back the business agreed',
    matches: (c) => c.kind === 'held' && (CALLBACK_REASONS as readonly string[]).includes(c.reason),
  },
  {
    id: 'ai_down',
    rule: 'H8',
    label: 'The AI failed and the customer has had no more than the holding line',
    matches: (c) => c.kind === 'held' && c.reason === MODEL_UNAVAILABLE,
  },
  {
    id: 'failed_completion',
    rule: 'B13',
    label: 'A completion check only Ben can put right',
    matches: (c) => c.kind === 'held' && c.reason === 'completion_validation_failed',
  },
  {
    id: 'outreach_call',
    rule: 'U3',
    label: 'A prospect who is ready for a call',
    matches: (c) => c.kind === 'held' && c.reason === OUTREACH_CALL_READY_REASON,
  },
];

/** The reason a card reaches Ben for, or null when it is outside the short list. */
export const benReasonOf = (card: BenCard): BenReason | null =>
  BEN_SHORT_LIST.find((reason) => reason.matches(card)) ?? null;

/**
 * The card kinds Operate can decide on its own. Every other kind stays on today's desk until Operate
 * covers it; the view counts them so Ben knows to look there.
 */
export const OPERATE_KINDS = ['complaint', 'escalation', 'held'] as const satisfies readonly ExceptionKind[];
export type OperateKind = (typeof OPERATE_KINDS)[number];

/**
 * Whether Operate decides this card. A `held` card is Operate's only for the one reason that is a call
 * for a person (a prospect asked to be rung); every other held card stays on today's desk. The reason
 * alone is not enough: the API also checks that the prospect's latest reply still asks for the call
 * (`callStillRequested`), so a card raised under an older rule is not Operate's.
 */
export const isOperateCard = <C extends { kind: string; reason: string }>(
  card: C,
): card is C & { kind: OperateKind } =>
  card.kind === 'complaint' ||
  card.kind === 'escalation' ||
  (card.kind === 'held' && card.reason === OUTREACH_CALL_READY_REASON);

export const OPERATE_ACTIONS = {
  accept: 'Take it',
  hand_on: 'Hand to the founder',
  decide: 'Record my decision',
} as const;
export type OperateActionId = keyof typeof OPERATE_ACTIONS;

/** One thing for a person: the commitment, drawn as an obligation, with what the screen says about its chat. */
export const OperateItem = z.strictObject({
  commitmentId: id,
  kind: z.enum(OPERATE_KINDS),
  /** The card's reason in the desk's own word, such as `complaint` or `safety`. */
  reason: z.string().min(1),
  /** The short-list rule that brought it to Ben, such as `H1`. */
  rule: z.string().min(1),
  obligation: ScreenObligation,
  /** Handy's replies in this chat are paused until Ben acts. */
  handyPaused: z.boolean(),
  /** Handy's own suggested reply is kept from the screen until Ben acts. */
  suggestionHidden: z.boolean(),
  /** Only a prospect's call: how it is made. The call is from the person's own phone; Handy dials nothing. */
  callGuidance: z.string().min(1).optional(),
  /** Only a prospect's call: whether the prospect's own latest reply still asks to be rung. */
  actions: z.array(z.strictObject({ id: z.enum(['accept', 'hand_on', 'decide']), label: z.string().min(1) })),
});
export type OperateItem = z.infer<typeof OperateItem>;

export const OperateView = z.strictObject({
  business: id,
  subjects: z.array(ScreenSubject),
  items: z.array(OperateItem),
  /** Open cards that need a person and that Operate does not cover: they are on today's desk. */
  onTodaysDesk: z.number().int().min(0),
  /** Cards open now that reached Ben for a reason outside the short list: routine work. */
  routineReachedBen: z.number().int().min(0),
  closedToday: z.number().int().min(0),
});
export type OperateView = z.infer<typeof OperateView>;

export const OperateDecision = z.strictObject({
  /** How Ben settled it, in his own words: the card's record, never an event. */
  note: z.string().trim().min(1).max(500),
});
export const OperateHandOn = z.strictObject({ to: z.literal('founder') });
export const OperateAccepted = z.strictObject({
  commitmentId: id,
  outcome: z.enum(['accepted', 'handed_on', 'decided']),
});
export type OperateAccepted = z.infer<typeof OperateAccepted>;

export const OPERATE_ROUTES = {
  deskOperate: { path: '/v1/desk/operate', anyOf: ['approvals.decide'], response: OperateView },
  deskOperateAccept: {
    path: '/v1/desk/operate/:commitmentId/accept',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: OperateAccepted,
  },
  deskOperateHandOn: {
    path: '/v1/desk/operate/:commitmentId/hand-on',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: OperateHandOn,
    response: OperateAccepted,
  },
  deskOperateDecide: {
    path: '/v1/desk/operate/:commitmentId/decide',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: OperateDecision,
    response: OperateAccepted,
  },
} as const satisfies Record<string, ApiRoute>;

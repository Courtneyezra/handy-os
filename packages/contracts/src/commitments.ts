/**
 * The commitment record: one row per promise or duty of the business that somebody must keep, with
 * who holds it now, the role accountable for it, when it is due, what happens next, and the proof
 * that closed it. It carries the fields of `ScreenObligation` (screen-view.ts), so a screen reads a
 * row without translating it.
 *
 * Holders speak the job owners' vocabulary (`JOB_OWNERS`, skills.ts): a skill, `rules`, or the seat
 * that keeps a card for a person. A commitment about a job is held by that job's recorded owner.
 */
import { z } from 'zod';
import { ROLES } from './roles';
import { EXCEPTION_RESOLUTIONS, type EXCEPTION_KINDS } from './exceptions';
import { JOB_OWNERS } from './skills';
import { OBLIGATION_STATES } from './screen-view';

/**
 * What a commitment is: a card of Ben's queue that asks something of a person, a call the business
 * agreed to make, or an urgent night report that somebody must answer (`night_report`).
 */
export const COMMITMENT_KINDS = ['card', 'callback', 'night_report'] as const;
export type CommitmentKind = (typeof COMMITMENT_KINDS)[number];

/**
 * What a due time is: `agreed` when somebody promised that time (a booked callback's slot),
 * `review_target` when the business sets no promise and the time is its own label for when
 * the desk should look. A review target is never shown or sent as a promise.
 */
export const COMMITMENT_DUE_BASES = ['agreed', 'review_target'] as const;
export type CommitmentDueBasis = (typeof COMMITMENT_DUE_BASES)[number];

export const COMMITMENT_STATES = OBLIGATION_STATES;
export type CommitmentState = (typeof COMMITMENT_STATES)[number];

export const COMMITMENT_ACKNOWLEDGEMENTS = ['none', 'pending', 'acknowledged'] as const;
export type CommitmentAcknowledgement = (typeof COMMITMENT_ACKNOWLEDGEMENTS)[number];

/** The next step a commitment names: a stable id and the label a screen shows. A closed vocabulary, never a person's words. */
export const COMMITMENT_NEXT_ACTIONS = {
  call_back: 'Call the customer back',
  review_quote: 'Review the quote',
  decide_refund: 'Decide the refund',
  check_payment: 'Check the payment',
  resolve_card: 'Resolve the card',
  make_safe: 'Make the home safe',
} as const;
export type CommitmentNextAction = keyof typeof COMMITMENT_NEXT_ACTIONS;
export const COMMITMENT_NEXT_ACTION_IDS = Object.keys(COMMITMENT_NEXT_ACTIONS) as [
  CommitmentNextAction,
  ...CommitmentNextAction[],
];

/** The reasons of the cards Ben's queue raises for an agreed call. */
export const CALLBACK_REASONS = ['call_task', 'callback_booked', 'call_back_now'] as const;

/** The next step of a card, by its kind and reason; a call card's is the call. */
export function commitmentNextAction(
  kind: (typeof EXCEPTION_KINDS)[number],
  reason: string,
): CommitmentNextAction {
  if ((CALLBACK_REASONS as readonly string[]).includes(reason)) return 'call_back';
  if (reason === 'quote_review' || reason === 'quote_not_sent') return 'review_quote';
  if (kind === 'refund' || kind === 'below_paid') return 'decide_refund';
  if (kind === 'unallocated_payment' || kind === 'paid_without_date' || kind === 'receipt_to_check')
    return 'check_payment';
  return 'resolve_card';
}

/** The source key of the commitment folded in from a card: stable, so the same card is the same commitment. */
export const commitmentSource = {
  card: (exceptionId: string) => `card:${exceptionId}`,
  /** The repair an urgent night report opened: one duty for each. */
  job: (jobId: string) => `job:${jobId}`,
} as const;

/**
 * How soon an urgent night report gets its first response: a named person has taken it. Desk rulebook
 * E4, signed by the captain.
 */
export const NIGHT_FIRST_RESPONSE_MINUTES = 10;

/**
 * Why a night report may close with no visit, a closed list so the event record holds no words
 * (desk rulebook E5: Ben records it after he has spoken to the tenant).
 */
export const NIGHT_NO_VISIT_REASONS = [
  'tenant_confirms_safe',
  'problem_stopped',
  'tenant_sorted_it',
] as const;
export type NightNoVisitReason = (typeof NIGHT_NO_VISIT_REASONS)[number];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const id = z.string().min(1);

/** What a commitment is opened from: a record of the system, named by kind and id, never words. */
export const COMMITMENT_SOURCE_PATTERN = new RegExp(`^(?:card|job):${UUID}$`);
/**
 * What closed a commitment: the card's resolution, the night visit that made the home safe, or Ben's
 * close of a night report with no visit and his reason. A record reference, so
 * the append-only event record never holds free text. The database holds the same shape.
 */
export const COMMITMENT_EVIDENCE_PATTERN = new RegExp(
  `^(?:card:${UUID}:resolved:(?:${EXCEPTION_RESOLUTIONS.join('|')})|night_visit:${UUID}:made_safe|job:${UUID}:closed_no_visit:(?:${NIGHT_NO_VISIT_REASONS.join('|')}))$`,
);
export const commitmentEvidence = {
  card: (exceptionId: string, resolution: string) => `card:${exceptionId}:resolved:${resolution}`,
  madeSafe: (visitId: string) => `night_visit:${visitId}:made_safe`,
  closedNoVisit: (jobId: string, reason: NightNoVisitReason) => `job:${jobId}:closed_no_visit:${reason}`,
} as const;

const source = z.string().regex(COMMITMENT_SOURCE_PATTERN);
const evidence = z.string().regex(COMMITMENT_EVIDENCE_PATTERN);

/** What an event about a commitment says: ids and words of the closed vocabularies, never a person's words. */
export const CommitmentOpenedPayload = z.strictObject({
  kind: z.enum(COMMITMENT_KINDS),
  sourceKey: source,
  holder: z.enum(JOB_OWNERS),
  dueAt: z.iso.datetime(),
  dueBasis: z.enum(COMMITMENT_DUE_BASES),
});
export const CommitmentMovedPayload = z.strictObject({
  from: z.enum(COMMITMENT_STATES),
  to: z.enum(COMMITMENT_STATES),
});
export const CommitmentHeldPayload = z.strictObject({
  from: z.enum(JOB_OWNERS),
  to: z.enum(JOB_OWNERS),
  holderPartyId: id.nullable(),
});
export const CommitmentAcknowledgedPayload = z.strictObject({ by: id, holder: z.enum(JOB_OWNERS) });
/**
 * The source's facts changed under an open commitment: the card was reassigned, its reason changed, it
 * moved to another job, or a missed callback's card was replaced by the next one (`sourceKey`), which
 * carries the one commitment, its deadline and its holder on.
 */
export const CommitmentRevisedPayload = z.strictObject({
  accountableRole: z.enum(ROLES).optional(),
  nextAction: z.enum(COMMITMENT_NEXT_ACTION_IDS).optional(),
  jobId: z.uuid().optional(),
  sourceKey: source.optional(),
});
export const CommitmentClosedPayload = z.strictObject({ evidence });

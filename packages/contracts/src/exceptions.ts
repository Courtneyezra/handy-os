/**
 * Ben's exceptions: the one queue of what needs a person, and nothing else.
 *
 * A lane raises one through `raiseException` (@handy-os/desk). The queue ranks by how much is at
 * stake, then by how long it has waited. A refund Ben chooses to give that would take a job's refunds
 * past the business's refund limit (`policy.refund_limit_pence`, £250 until it sets one) is the
 * founder's: Ben sees it and does not decide it. A refund the Handy Guarantee owes because the desk
 * cancelled the job is Ben's at any amount.
 *
 * A payload and a context carry ids and state, never a person's words or a price the handyman must
 * not see. The customer's price stays on the quote; this record says that something needs a person.
 */
import { z } from 'zod';
import { ROUTER_ESCALATIONS } from './router';
import { URGENCY_LEVELS } from './agent-tools';
import { systemActor } from './actors';

/**
 * What can need a person at the desk:
 *
 *   unassigned           the offer chain ran out, and nobody holds the job
 *   outside_guardrails   a handyman changed a quote beyond the steps he may take himself
 *   found_work           extra work a handyman found on site is the operator's to price
 *   complaint            a customer complained
 *   refund               a refund was asked for; one Ben chooses above £250 is the founder's
 *   unallocated_payment  money arrived and is not on a job yet (the checkout lane raises it)
 *   paid_without_date    a job was paid and has no date (the checkout lane raises it)
 *   receipt_to_check     a receipt is waiting to be looked at; it does not hold the job up
 *   message_unsent       a message to the customer could not be delivered
 *   call_to_reconcile    a call is waiting to be reconciled
 *   below_paid           accepted extra work would bring the job below what the customer paid
 *   payout_failed        the bank refused a handyman's payout, or what it sent is not what the ledger holds
 *   escalation           the case router sent a message to Ben before any reply beyond an acknowledgement:
 *                        low confidence, a complaint, safety or legal content, or an urgent job (PRD 2)
 *   payment_failed       a customer's card or bank payment failed after they paid at the checkout, or a
 *                        month of a landlord's plan failed every try of their saved card
 *   anomaly              the money on a job broke a rule no single posting can see (`ANOMALY_CHECKS`)
 *   held                 something else the desk held for a person
 */
export const EXCEPTION_KINDS = [
  'unassigned',
  'outside_guardrails',
  'found_work',
  'complaint',
  'refund',
  'unallocated_payment',
  'paid_without_date',
  'receipt_to_check',
  'message_unsent',
  'call_to_reconcile',
  'below_paid',
  'payout_failed',
  'escalation',
  'payment_failed',
  'anomaly',
  'held',
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

/** Who closes the open cards the desk would no longer raise, so Activity can list them. */
export const STRICT_HANDOFFS_ACTOR = systemActor('strict_handoffs');

/**
 * Held cards that ask nothing of Ben. The desk lists them in Activity under Good to know and never
 * lays one on its pile; one closes with no written word; none holds a job's completion or invoice
 * (HAO-269, "notes are activity").
 */
export const NOTE_HOLD_REASONS = [
  'complaint_with_handyman',
  'regulated_work',
  'lead_flag',
  'late_start',
  'commercial_acceptance_pullback',
  'withheld_call',
  'call_not_fit',
] as const;

/**
 * True for a note. A held card that carries a message to decide (`recovery`, `turnId`) is a card
 * whatever its reason.
 */
export const isNoteItem = (item: {
  kind: string;
  reason?: string | null;
  recovery?: unknown;
  turnId?: unknown;
}): boolean =>
  item.kind === 'held' &&
  (NOTE_HOLD_REASONS as readonly string[]).includes(item.reason ?? '') &&
  !item.recovery &&
  !item.turnId;

/**
 * Who a card is about: cards about one customer fold into one stack, across their jobs and
 * conversations. A card that names no customer folds by its job, then its conversation, then stands
 * alone. Today's stacks and Ask the desk's count of open desk stacks both use this.
 */
export const pileSubject = (item: {
  id: string;
  customerPartyId?: string | undefined;
  conversationId?: string | null | undefined;
  job?: { jobId: string } | null | undefined;
}): string =>
  item.customerPartyId
    ? `customer:${item.customerPartyId}`
    : (item.job?.jobId ?? item.conversationId ?? `card:${item.id}`);

/** The stacks of cards that are not notes, which Today's stacks are built from. Put-aside state is not read here. */
export const pileSize = (
  items: readonly (Parameters<typeof pileSubject>[0] & Parameters<typeof isNoteItem>[0])[],
): number => new Set(items.filter((item) => !isNoteItem(item)).map(pileSubject)).size;

/** Who closes the open call cards today's rules would not raise. Activity lists what it closed. */
export const CALL_CARDS_ACTOR = systemActor('call_card_rules');

/** How the refusal on a `message_unsent` card begins when the message was a notice to the handyman. */
export const HANDYMAN_NOTICE_REFUSAL = 'handyman_notice_';

/** The refusal on the one card for a handyman whose number is not on WhatsApp. */
export const HANDYMAN_NOT_ON_WHATSAPP = `${HANDYMAN_NOTICE_REFUSAL}not_on_whatsapp`;

/**
 * Cards of the retired offers to one handyman at a time: nothing raises them, and an open one is
 * closed by `RETIRED_CARDS_ACTOR`.
 */
export const RETIRED_OFFER_CARD_REASONS = {
  unassigned: ['offers_ran_out', 'offers_expired', 'awaiting_handyman_days'],
  held: ['accepted_offer_review'],
} as const;

/** Who closes the cards today's rules would not raise. Activity lists what it closed. */
export const RETIRED_CARDS_ACTOR = systemActor('retired_cards');

/** Who hands a customer's thread back to the desk when only a retired offer's handyman held it. */
export const RETIRED_OFFER_THREADS_ACTOR = systemActor('retired_offer_threads');

/**
 * Why a job is unassigned: everyone offered it said no or did not answer, there was nobody to offer it
 * to, or its offers ran out of time unanswered as many times as the business allows.
 * `awaiting_handyman_days`: before 18 Nov 2026, a handyman fit the job but had opened no working days,
 * so the offer was held unsent. Nothing raises it now (he accepts by picking his days). The queue
 * watches an open one (`WATCH_UNASSIGNED_REASONS`) until the system closes it with the other retired
 * offer cards (`RETIRED_OFFER_CARD_REASONS`). Nothing raises `no_offers` now either; it stays for the
 * cards already raised.
 */
export const UNASSIGNED_REASONS = [
  'offers_ran_out',
  'nobody_to_offer',
  'offers_expired',
  'awaiting_handyman_days',
  // Customer picks (21 Nov 2026): a paid job past its unclaimed deadline (after a B16 round if
  // offered); a price page with nothing to book on it; a claimed job dropped inside 48 hours.
  // `no_offers` was a job with no handyman's offer at 10 minutes.
  'unclaimed',
  // `unclaimed`, for a job paid as Priority: it is due sooner, and his card says so.
  'unclaimed_priority',
  'no_offers',
  'ben_owns',
  'dropped_claim',
  // A night make-safe visit nobody on call took within their minutes: Ben's phone rings for it.
  'night_visit',
] as const;
export type UnassignedReason = (typeof UNASSIGNED_REASONS)[number];

/**
 * Where a quote on a `quote_not_sent` card stands:
 *
 *   ready          it can be sent as it is
 *   not_gone       it is approved, and its link has not reached the customer
 *   undeliverable  every keyed try Ben's presses can make was refused or failed, and the same version
 *                  is not tried again
 *   no_address     there is no phone number or email address to send it to
 *   nobody_fits    no handyman holds the job and no vetted one covers its trades, accreditations and
 *                  area (`eligibleForJob`, as the price writer asks), so nobody could be booked
 *   sent_back      the handyman sent it back to the desk
 *   work_changed   the job's work changed after it was priced
 *   job_ended      the job is finished or closed
 *   not_their_home a tenant's repair whose tenant no longer rents the home from who would pay
 *   awaiting_days  a tenant's repair whose tenant has not said when they are in: the price waits
 *   sent_not_their_home  the price was sent, and the home has since stopped being the payer's
 *
 * Only `ready` and `not_gone` can be sent; every one can be closed without sending.
 */
export const UNSENT_QUOTE_STATES = [
  'ready',
  'not_gone',
  'undeliverable',
  'no_address',
  'nobody_fits',
  'sent_back',
  'work_changed',
  'job_ended',
  'awaiting_days',
  'not_their_home',
  'sent_not_their_home',
] as const;
export type UnsentQuoteState = (typeof UNSENT_QUOTE_STATES)[number];
export const SENDABLE_UNSENT_QUOTE_STATES: readonly UnsentQuoteState[] = ['ready', 'not_gone'];

/**
 * How much is at stake, highest first. A complaint outranks a receipt. Two of the same urgency
 * are ordered by how long they have waited.
 */
export const EXCEPTION_URGENCY: Record<ExceptionKind, number> = {
  complaint: 90,
  refund: 80,
  unallocated_payment: 70,
  paid_without_date: 70,
  below_paid: 70,
  payout_failed: 70,
  escalation: 85,
  payment_failed: 75,
  anomaly: 70,
  unassigned: 60,
  outside_guardrails: 50,
  // The handyman is on site and the customer has no price yet.
  found_work: 75,
  message_unsent: 40,
  call_to_reconcile: 40,
  held: 30,
  receipt_to_check: 10,
};

/**
 * Why the handyman must see a job before he can quote it. He flags it and Ben decides per job; a paid
 * visit is a later outcome with its threshold still to set (ruling 280).
 */
export const VISIT_REASONS = [
  'extent_unknown',
  'access_unknown',
  'needs_measuring',
  'safety_or_structure',
  'other',
] as const;
export type VisitReason = (typeof VISIT_REASONS)[number];

/**
 * Why Handy's own price is checked before it goes (`quote_review`; `reviewReasons` in
 * @handy-os/domain, which holds the same words).
 */
export const QUOTE_REVIEW_REASONS = [
  'over_money_line',
  'many_lines',
  'two_days',
  'survey_needed',
  'many_jobs',
  'unmeasured_area',
  'tenant_home',
  /** Handy restarted the draft of a customer an earlier fault left waiting: a person reads it before it goes. */
  'restarted',
] as const;
export type QuoteReviewReason = (typeof QUOTE_REVIEW_REASONS)[number];

/** Who the exception is with. `founder` is above Ben's limit; he sees it and does not decide it. */
export const EXCEPTION_ASSIGNEES = ['desk', 'founder'] as const;
export type ExceptionAssignee = (typeof EXCEPTION_ASSIGNEES)[number];

/** How an exception was closed. The word is the outcome, not a sentence. */
export const EXCEPTION_RESOLUTIONS = [
  'assigned',
  'approved',
  'declined',
  'refunded',
  'checked',
  'sent',
  'reconciled',
  'cleared',
  'reversed',
] as const;
export type ExceptionResolution = (typeof EXCEPTION_RESOLUTIONS)[number];

/**
 * Why a refund is given, as the console records it (PRD 23 and 26): every refund carries one. A
 * closed word, so it may sit on the event record; what Ben wrote about it stays in the card's note.
 */
export const REFUND_REASONS = [
  /** The customer asked for it in the conversation, and the desk raised the card. */
  'customer_request',
  'complaint',
  'work_not_done',
  'quality',
  'cancelled',
  'overcharged',
  'goodwill',
  'duplicate_payment',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

/**
 * A card's `refundFailed` when its refund was not tried: another on the same job is still out with
 * the payment provider. Not a failure; it is tried once that one is settled.
 */
export const EARLIER_REFUND_OUTSTANDING = 'earlier_refund_outstanding';

/**
 * A card's `refundFailed` when its refund was not tried: another card on the same job was closed as
 * handled another way after the provider refused its refund, and that refund is not in the books, so
 * nobody here can say what is left to give back. It stays so until that refund is reconciled.
 */
export const EARLIER_REFUND_HANDLED = 'earlier_refund_handled_another_way';

/**
 * A card's `refundFailed` when the provider has not made its refund and it cannot be shown to have
 * refused all of it: one it may still confirm, or one whose answer never came. The refund stays out
 * under the card's key, and trying again asks after the same one, not a new one. Any other reason
 * while a refund is out is a refusal of the whole refund.
 */
export const REFUND_PENDING = 'refund_pending';

/**
 * A card's `refundFailed` when the provider made its refund only in part and will make no more of it:
 * that refund settled as made in part, what went back is posted, and the card moves to a new attempt key
 * for the rest. The one refund failure besides `REFUND_PENDING` that this release writes as a counted
 * failure, and the database lets it move the key only past a refund settled so (migration 0209).
 */
export const REFUND_PARTIAL = 'refund_partial';

/** Why a paid payout is reversed (PRD 25: nothing reverses without a human). A closed word. */
export const PAYOUT_REVERSAL_REASONS = [
  'paid_in_error',
  'wrong_amount',
  'job_refunded',
  'returned_by_bank',
  'duplicate_payout',
] as const;
export type PayoutReversalReason = (typeof PAYOUT_REVERSAL_REASONS)[number];

/**
 * The anomaly checks: rules over a job's money that no single posting can see.
 *
 *   refund_after_payout      the customer was refunded on a job whose handyman has been paid
 *   payout_exceeds_receipts  a handyman was paid more for a job than the customer has paid for it, net of refunds
 *   pay_differs_from_agreed  the current quote version works his pay out differently from the figure he agreed;
 *                            the payout is still made at the agreed figure
 *   agreed_band_unproven     a paid checkout's route band is not on the record (it was opened before each kept
 *                            its own), so his pay was agreed on the band the quote holds now: Ben checks it; it holds neither completion nor the invoice
 */
export const ANOMALY_CHECKS = [
  'refund_after_payout',
  'payout_exceeds_receipts',
  'pay_differs_from_agreed',
  'agreed_band_unproven',
] as const;
export type AnomalyCheck = (typeof ANOMALY_CHECKS)[number];

/** Which payment a `payment_failed` card is about. `plan` is a landlord's monthly fee, out of tries. */
export const FAILED_PAYMENT_STAGES = ['deposit', 'balance', 'plan'] as const;
export type FailedPaymentStage = (typeof FAILED_PAYMENT_STAGES)[number];

/**
 * What the desk itself hands to Ben beside what the router flags (the founder's decision of 18 Nov 2026): the lead agent's
 * escalation of abuse, a minor or an identity doubt, and anger or stress in the customer's words
 * (answer 238). Each is raised as an escalation, ranked as one, never as a generic hold. A refund
 * asked for in a hand-over is told apart from a complaint (the founder, 24 Nov 2026): its own word,
 * ranked just under one.
 */
export const DESK_ESCALATIONS = ['anger', 'stress', 'abuse', 'minor', 'identity', 'refund'] as const;
/** Every reason an escalation card can carry: the router's, then the desk's. */
export const ESCALATIONS = [...ROUTER_ESCALATIONS, ...DESK_ESCALATIONS] as const;
export type Escalation = (typeof ESCALATIONS)[number];

/**
 * The order an escalation's reason is picked in, when the router gave more than one: the most at
 * stake first. Safety and an urgent job rank the card above a complaint, and a refund sits just
 * under a complaint.
 */
export const ESCALATION_RANK = [
  'safety',
  'minor',
  'urgent',
  'legal',
  'abuse',
  'complaint',
  'anger',
  'refund',
  'stress',
  'identity',
  'low_confidence',
] as const satisfies readonly Escalation[];
export const ESCALATION_URGENCY: Record<Escalation, number> = {
  safety: 95,
  minor: 95,
  urgent: 95,
  legal: 88,
  abuse: 88,
  complaint: 88,
  anger: 88,
  refund: 87,
  stress: 85,
  identity: 85,
  low_confidence: 85,
};

/** A reason word: `offers_ran_out`, never a sentence someone wrote. */
export const EXCEPTION_REASON = /^[a-z][a-z0-9_]*$/;

const id = z.uuid();
const minutes = z.number().int().min(0);
const pence = z.number().int().min(0);
const reasonWord = z.string().regex(EXCEPTION_REASON);
/**
 * The refund last asked of the provider on a refund or complaint card, under its idempotency key, as
 * `refundAttempt` in the card's context. `amountPence` is what it asked for, so a retry while its answer
 * has not come asks for that again; absent on one asked before it was kept. A release from before the
 * refund claim reads it to see a refund out and the reason it was asked for, and writes it when it asks
 * for one, strictly: a key it does not know fails its read of the card.
 */
export const REFUND_ATTEMPT = z.strictObject({
  key: z.string(),
  reason: z.enum(REFUND_REASONS),
  amountPence: pence.optional(),
});
export type RefundAttempt = z.infer<typeof REFUND_ATTEMPT>;
/**
 * The card's claim on the same attempt, in its own `refund_claim` column, with the provider references
 * of the payments it asks from, which every retry of it asks from again. Written with the context copy
 * (docs/deploy.md, "Before the held payment refund release"). An attempt with no claim under its key
 * was recorded by a release from before the claim, and names no payments to ask from.
 */
export const REFUND_CLAIM = REFUND_ATTEMPT.extend({
  paymentReferences: z.array(z.string().min(1).max(255)),
});
export type RefundClaim = z.infer<typeof REFUND_CLAIM>;

/** References and state only. The conversation keeps the request and failure evidence. */
export const CommunicationRecovery = z.strictObject({
  communicationReview: z
    .object({
      requiresConfirmation: z.boolean().optional(),
      sourceTurnIds: z.array(z.uuid()).min(1),
      proposedKind: z
        .enum(['none', 'call_only', 'calls_allowed', 'all_contact', 'delivery_status'])
        .nullable(),
      confidence: z.number().min(0).max(1).nullable(),
      threshold: z.number().gt(0).max(1),
      previousControl: z.enum(['desk', 'human', 'handyman']),
      previousRevision: z.string(),
      reviewRevision: z.string().optional(),
    })
    .optional(),
  sourceId: z
    .string()
    .min(1)
    .max(400)
    .regex(/^[a-zA-Z0-9_:./-]+$/),
  failureKind: z.enum([
    'unresolved_hold',
    'model_failure',
    'inbound_exhausted',
    /** A message that never became a turn: its words are on its `inbound_receipts` row. */
    'inbound_not_recorded',
    'delivery_unknown',
    'delivery_failed',
    'customer_waiting',
  ]),
  turnId: id.optional(),
  caseFileId: id.optional(),
  itemId: z.string().min(1).optional(),
  approvalInProgress: z.string().min(1).optional(),
  attempts: z.number().int().positive().optional(),
  failureCode: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
    .optional(),
  nextAction: z.enum(['inspect_and_answer', 'retry_or_take_over', 'reconcile_delivery']),
});
export type CommunicationRecovery = z.infer<typeof CommunicationRecovery>;

/**
 * What Ben needs on the card, by kind. Ids and numbers only: the row they point at holds the rest.
 * The checkout lane fills `unallocated_payment` and `paid_without_date`. A replaced paid version
 * is `held`, with reason `paid_version_replaced`.
 */
export const EXCEPTION_CONTEXT = {
  unassigned: z.strictObject({}),
  found_work: z.strictObject({ extraWorkId: id }),
  outside_guardrails: z.strictObject({
    versionId: id,
    handymanPartyId: id,
    estimatedMinutes: minutes,
    proposedMinutes: minutes,
    /** The server step size and count defining the allowed time range around the estimate. */
    stepMinutes: z.number().int().positive(),
    maxSteps: z.number().int().nonnegative(),
    /** The lines that left his envelope, by key; absent on a card raised before lines were kept. */
    lineKeys: z.array(z.string().min(1).max(80)).max(100).optional(),
  }),
  /**
   * `refundFailed`: why the provider did not confirm the last refund tried on it. `pendingPence`: the
   * amount of a refund the provider may still confirm; a retry asks after that one, for that amount.
   */
  complaint: z.strictObject({
    refundFailed: reasonWord.optional(),
    pendingPence: pence.optional(),
    refundAttempt: REFUND_ATTEMPT.optional(),
  }),
  refund: z.strictObject({
    amountPence: pence,
    refundAttempt: REFUND_ATTEMPT.optional(),
    refundFailed: reasonWord.optional(),
    pendingPence: pence.optional(),
    /**
     * What the customer paid and has not had back, owed because the desk cancelled the job (the Handy
     * Guarantee): refunded, never refused, and its amount worked out again when it is tried. It is
     * Ben's at any amount: the founder's refund limit is for refunds Ben chooses to give, not this one
     * (the founder, 10 Dec 2026), since it returns only what the record says was paid, to the card it
     * came from.
     */
    guarantee: z.literal(true).optional(),
    /**
     * The held payment this refund gives back (the `paymentKey` of its `unallocated_payment` card): money
     * that paid for nothing (rule H14). It goes back from what the job holds unallocated, to that payment
     * alone, and a close that is not a refund puts its money card back.
     */
    heldPaymentKey: z.string().min(1).max(200).optional(),
  }),
  unallocated_payment: z.strictObject({
    amountPence: pence,
    /** An id for the payment, not a sentence about it. */
    paymentKey: z.string().min(1).max(200),
    quoteVersionId: id.optional(),
    needsScopeReview: z.boolean().optional(),
  }),
  paid_without_date: z.strictObject({}),
  receipt_to_check: z.strictObject({
    documentId: id,
    /** Set for a receipt he added on the day: what it was, and what he says he paid. Ben checks it. */
    material: z
      .strictObject({
        name: z.string().trim().min(1).max(80),
        quantity: z.number().int().min(1).max(1_000),
        receiptUnitPence: z.number().int().min(1).max(100_000_000),
      })
      .optional(),
    /** The quote line a day receipt was bought for, when he named one. */
    lineKey: z.string().min(1).max(80).optional(),
    /**
     * What a day receipt cost above what the quote allowed for materials. 0: within the quote, so it
     * was repaid with no check. Above 0: Ben checks it and the customer is asked to approve it.
     */
    overspendPence: pence.optional(),
  }),
  message_unsent: z.strictObject({
    refusal: reasonWord,
    /** On the one card for a handyman whose number is not on WhatsApp: it is about him, not a job. */
    handymanPartyId: id.optional(),
  }),
  call_to_reconcile: z.strictObject({ callId: id }),
  /** The total of the quote the customer was asked to accept, and what they had already paid. */
  below_paid: z.strictObject({ proposedTotalPence: pence, paidPence: pence }),
  /**
   * A payout the weekly run could not finish: `failure` is the bank's word for a refusal
   * (`insufficient_funds`), or `unreconciled` when the bank sent `sentPence` and the ledger posted
   * `postedPence`. `attempts` is how many runs have tried it.
   */
  payout_failed: z.strictObject({
    payoutId: id,
    runId: id,
    attempts: z.number().int().min(1),
    failure: reasonWord,
    sentPence: pence.optional(),
    postedPence: pence.optional(),
  }),
  /** What the router flagged, and the held turn and case it is on. */
  escalation: z.strictObject({
    escalations: z.array(z.enum(ESCALATIONS)).min(1),
    /** On cards raised before the desk handled urgency itself; stored rows still carry it. */
    modelUrgency: z.enum(URGENCY_LEVELS).optional(),
    turnId: id.optional(),
    caseFileId: id.optional(),
    /** The case file's hold item, so releasing that hold closes the card. */
    itemId: z.string().min(1).max(200).optional(),
  }),
  /** `paymentKey`: the provider's id for the payment that failed. */
  payment_failed: z.strictObject({
    stage: z.enum(FAILED_PAYMENT_STAGES),
    amountPence: pence,
    paymentKey: z.string().min(1).max(200),
  }),
  /** `expectedPence` is what the rule allows, `actualPence` what the ledger holds. */
  anomaly: z.strictObject({
    check: z.enum(ANOMALY_CHECKS),
    payoutId: id.optional(),
    expectedPence: pence,
    actualPence: pence,
  }),
  held: z.strictObject({
    /** The home visit a card about a tenant is for (`late_visit`, `late_visit_untold`). */
    homeVisitId: id.optional(),
    /** The prospect a card about outreach is for (`outreach_call_ready`): an id, never their words. */
    prospectPartyId: id.optional(),
    /** The handyman a Gas Safe card is about (`gas_card_check`, `gas_card_lapsed`), and the card. */
    handymanPartyId: id.optional(),
    gasCardId: id.optional(),
    /** The video of what is left to fix that a night visit's handyman filed (`night_visit_more`). */
    nightVisitVideoId: id.optional(),
    economics: z
      .strictObject({
        grandfathered: z.boolean().optional(),
        versionId: id.optional(),
        accountingAssumptionVersion: z.string().optional(),
        netSalesPence: pence.optional(),
        variableCostsPence: pence.optional(),
        contributionPence: z.number().int().optional(),
      })
      .optional(),
    commercialPullback: z
      .strictObject({
        factor: z.enum(['bundle', 'portfolio', 'demand', 'date_product']),
        scaleBps: z.number().int().min(0).max(10000),
        treatmentViewed: z.number().int().nonnegative(),
        treatmentPaid: z.number().int().nonnegative(),
        controlViewed: z.number().int().nonnegative(),
        controlPaid: z.number().int().nonnegative(),
      })
      .optional(),
    recovery: CommunicationRecovery.optional(),
    /** The time the customer asked on a call to be rung, in their words: a note, never booked (`call_fit_uncertain`). */
    ringNote: z.string().min(1).max(120).optional(),
    /**
     * The case file's held item a tree job's card stands for (`tree_work_priced_by_hand`), so closing
     * the card once Ben has priced the job releases that item. Not a communication recovery: the card
     * is a pricing decision, not a reply that failed to go.
     */
    treeHold: z.strictObject({ caseFileId: id, itemId: z.string().min(1) }).optional(),
    /**
     * The desk's models are refusing every call for a reason no retry cures (reason
     * `desk_model_unavailable`): the HTTP status of the refusal (402 out of credit, 401 or 403 a bad
     * key) and how many conversations have a customer waiting on it. Numbers only.
     */
    deskModel: z
      .strictObject({
        status: z.number().int().min(100).max(599),
        conversations: z.number().int().positive(),
      })
      .optional(),
    /**
     * The handyman needs to see the job before he can quote it (`visit_needed`): the draft on his
     * screen, the line it is about when it is one line, and why, as a word.
     */
    visit: z
      .strictObject({
        quoteVersionId: id,
        lineKey: z.string().min(1).max(80).optional(),
        why: z.enum(VISIT_REASONS),
      })
      .optional(),
    /**
     * The customer was told their price was on its way, none has gone and nothing the system does will
     * send it (`quote_wait`): the wait message they were sent, when, and why it cannot go.
     */
    quoteWait: z
      .strictObject({
        turnId: id,
        waitingSince: z.iso.datetime(),
        why: z.enum(UNSENT_QUOTE_STATES).optional(),
      })
      .optional(),
    /**
     * A quote drafted and never sent (`quote_not_sent`): which version, when it was drafted, and who
     * pressed Send on the card, so a link that goes on a later retry is recorded as their decision.
     * `undeliverable`: that Send found the gate will not carry this version's link.
     */
    unsentQuote: z
      .strictObject({
        versionId: id,
        draftedAt: z.iso.datetime(),
        chosenBy: id.optional(),
        undeliverable: z.literal(true).optional(),
      })
      .optional(),
    reviewDueAt: z.iso.datetime().optional(),
    /**
     * On a closed `no_bookable_dates` card: the version has had a day to offer since a person closed
     * it. Written for a tenant's repair, whose card is still raised.
     */
    daysReturned: z.literal(true).optional(),
    /** A price waiting for Ben's check before it goes (`quote_review`): the draft, and why. */
    review: z
      .strictObject({ quoteVersionId: id, reasons: z.array(z.enum(QUOTE_REVIEW_REASONS)).min(1) })
      .optional(),
    completionId: id.optional(),
    failures: z.array(z.string().regex(/^[a-z_]+(?::[0-9a-f-]+)?$/)).optional(),
    /**
     * A callback the customer booked (`callback_booked`): its time and, once they did not answer Ben's
     * call for it, the one follow-up call: when it is due and the call it follows (rule C17).
     */
    callback: z
      .strictObject({
        startsAt: z.iso.datetime(),
        endsAt: z.iso.datetime(),
        followUp: z.strictObject({ dueAt: z.iso.datetime(), afterBridgeId: id }).optional(),
      })
      .optional(),
    /** The booked callback's card this one replaces because its time was missed: the same promise, carried on. */
    replaces: id.optional(),
    /** The call turn a call card is about (a withheld caller, a call on a handyman's job): its words are read from it. */
    callTurnId: id.optional(),
    /**
     * Ben's call to a new lead (reason `call_task`; PRD requirements 5 and 8): when it is due, whether
     * the lead came in out of hours (so it is due the next working morning), the message that opened
     * the case, how many photos or videos came with it, and the names of the form fields filled in.
     * Ids, counts and field names only: the conversation holds the words.
     */
    callTask: z
      .strictObject({
        dueAt: z.iso.datetime(),
        outOfHours: z.boolean(),
        firstTurnId: id.optional(),
        turnIds: z.array(id).optional(),
        mediaCount: z.number().int().min(0),
        formFields: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).max(40),
      })
      .optional(),
  }),
} as const satisfies Record<ExceptionKind, z.ZodType>;
export type ExceptionContext<K extends ExceptionKind = ExceptionKind> = z.infer<
  (typeof EXCEPTION_CONTEXT)[K]
>;

/**
 * How long a draft quote may stand unsent before the desk puts it to Ben (`quote_not_sent`). A draft
 * is normally sent as it is written; this leaves one that waits on the customer's answers time to
 * move.
 */
export const QUOTE_UNSENT_AFTER_HOURS = 48;

/**
 * Ben decides the refunds he chooses to give on a job up to this, all of them together, until the
 * business sets its own limit (`policy.refund_limit_pence`, read by `readRefundLimit` in
 * @handy-os/desk). Beyond it, the founder does. £250. A refund the Handy Guarantee owes because the
 * desk cancelled the job is outside the limit.
 */
export const BEN_REFUND_LIMIT_PENCE = 25_000;
/** The most a business may let Ben refund on a job without the founder: £1,000. */
export const MAX_REFUND_LIMIT_PENCE = 100_000;
export const REFUND_LIMIT_SETTING = 'policy.refund_limit_pence';

/**
 * Who decides a refund Ben chooses to give, of this size, on a job that has had `refundedPence` back
 * already. Past the business's limit on the job, the founder; Ben sees it labelled and does not
 * decide. Not asked of a refund the Handy Guarantee owes, which is Ben's.
 */
export function refundAssignee(
  amountPence: number,
  refundedPence = 0,
  limitPence = BEN_REFUND_LIMIT_PENCE,
): ExceptionAssignee {
  return refundedPence + amountPence > limitPence ? 'founder' : 'desk';
}

/**
 * The public id of an open exception: its kind and the row it is about. Stable until it is
 * resolved; a later one of the same kind about the same row may use the same key.
 */
export const exceptionKey = {
  /** The desk's models are refusing every call: one card a business, however many customers wait on it. */
  deskModelUnavailable: () => 'desk_model_unavailable',
  unassigned: (jobId: string) => `unassigned:${jobId}`,
  outsideGuardrails: (versionId: string) => `outside_guardrails:${versionId}`,
  foundWork: (extraWorkId: string) => `found_work:${extraWorkId}`,
  unallocatedPayment: (paymentKey: string) => `unallocated_payment:${paymentKey}`,
  paidWithoutDate: (jobId: string) => `paid_without_date:${jobId}`,
  /** A signed-off job whose completion check failed: one card per job. */
  completionValidation: (jobId: string) => `completion_validation:${jobId}`,
  complaint: (subjectId: string) => `complaint:${subjectId}`,
  refund: (subjectId: string) => `refund:${subjectId}`,
  receiptToCheck: (documentId: string) => `receipt_to_check:${documentId}`,
  messageUnsent: (key: string) => `message_unsent:${key}`,
  handymanNotOnWhatsApp: (partyId: string) => `message_unsent:handyman_not_on_whatsapp:${partyId}`,
  callToReconcile: (callId: string) => `call_to_reconcile:${callId}`,
  belowPaid: (versionId: string) => `below_paid:${versionId}`,
  payoutFailed: (payoutId: string) => `payout_failed:${payoutId}`,
  /** Ben's call to a new lead (PRD requirement 5): one open task per conversation. */
  callTask: (conversationId: string) => `call_task:${conversationId}`,
  /** A customer still waiting for the price they were told was coming: one card per job. */
  quoteWait: (jobId: string) => `quote_wait:${jobId}`,
  /** The handyman needs to see a job before he quotes it: one card per job. */
  visitNeeded: (jobId: string) => `visit_needed:${jobId}`,
  /** A quote drafted and never sent: one card per quote version, Ben's to send or close. */
  quoteNotSent: (versionId: string) => `quote_not_sent:${versionId}`,
  /** A price waiting for Ben's check before it goes: one card per job. */
  quoteReview: (jobId: string) => `quote_review:${jobId}`,
  /** One card per hold item (or per turn, before a case holds it). */
  escalation: (subjectId: string) => `escalation:${subjectId}`,
  /** One card per job and payment stage: a later failure of the same stage is the same card. */
  paymentFailed: (jobId: string, stage: FailedPaymentStage) => `payment_failed:${jobId}:${stage}`,
  /** A landlord's monthly charge that has run out of tries. */
  planPaymentFailed: (chargeId: string) => `payment_failed:plan:${chargeId}`,
  anomaly: (check: AnomalyCheck, jobId: string) => `anomaly:${check}:${jobId}`,
  /** A booking on a day the handyman's diary has since shut: one card per booking. */
  dateClash: (bookingId: string) => `date_clash:${bookingId}`,
  /** A handyman at the door with no early-start yes after the wait: one card per booking. */
  earlyStartUnanswered: (bookingId: string) => `early_start_unanswered:${bookingId}`,
  /** A visit a late handyman cannot fit and no picker can move: one card per booking and day. */
  lateNoDay: (bookingId: string, day: string) => `late_no_day:${bookingId}:${day}`,
  /** A home visit a late handyman cannot fit, or whose tenant could not be told: one card of each a day. */
  lateVisit: (visitId: string, day: string, why: 'no_fit' | 'untold') =>
    `late_visit:${visitId}:${day}:${why}`,
  /** A home visit's finding Handy gave up pricing: one card per finding. */
  findingUnpriced: (checkId: string) => `finding_unpriced:${checkId}`,
  /** A night make-safe visit whose handyman filed a video of what is left: one card per visit. */
  nightVisitMore: (visitId: string) => `night_visit_more:${visitId}`,
  /** A night make-safe visit sent before its card charge was paid: one card per visit. */
  nightVisitUnpaid: (visitId: string) => `night_visit_unpaid:${visitId}`,
  /** A sent quote whose handyman's diary has no day to offer: one card per quote version. */
  noBookableDates: (versionId: string) => `no_bookable_dates:${versionId}`,
  /** Gas or other regulated work asked about on a conversation: Ben is told once per conversation. */
  regulatedWork: (conversationId: string) => `regulated_work:${conversationId}`,
  /** A handyman's Gas Safe card sent for Ben to check: one card of his queue per card sent. */
  gasCardCheck: (gasCardId: string) => `gas_card_check:${gasCardId}`,
  /** A booked gas day that his lapsed card no longer covers: one per booking, Ben's to reassign. */
  gasCardLapsed: (bookingId: string) => `gas_card_lapsed:${bookingId}`,
  /** Something the lead agent put on Ben's list beside a reply that went: one card per turn. */
  leadFlag: (turnId: string) => `lead_flag:${turnId}`,
  /** A booked customer calling the job off: one card per job, his to settle the deposit (ruling 139). */
  bookingChange: (jobId: string) => `booking_change:${jobId}`,
  bookingCancelled: (jobId: string) => `booking_cancelled:${jobId}`,
  /** A complaint about work done, passed to the handyman who did it: Ben is told once per message. */
  complaintWithHandyman: (turnId: string) => `complaint_with_handyman:${turnId}`,
  /** A paid job still with no full address as its visit nears, or at once on Priority: one per job. */
  addressMissing: (jobId: string) => `address_missing:${jobId}`,
  /** An address the customer gave outside the area their quote was priced for: one open per job. */
  addressOutsideQuote: (jobId: string) => `address_outside_quote:${jobId}`,
} as const;

/**
 * A handyman's money for one piece of work, a job or a home visit, as he and Ben read it, and Ben's
 * record of the bank transfer that paid it. Its own file so ./api and ./api-home-visits both read it.
 */
import { z } from 'zod';

const id = z.uuid();

/** His money only: the approved amount before tax, and what remains owed or has been paid. */
export const JobPayView = z.object({
  approvedPayPence: z.number().int().nonnegative().nullable(),
  /** The pay he agreed to take, before the materials repaid at cost on top of it: what a job's headline says. Absent on a visit. */
  agreedPayPence: z.number().int().nonnegative().nullable().optional(),
  materialsPence: z.number().int().nonnegative(),
  owedPence: z.number().int().nonnegative(),
  paidPence: z.number().int().nonnegative(),
  /** `reversed`: a person undid the paid payout from the console; nothing is owed or paid on it. */
  status: z.enum(['not_approved', 'awaiting_sign_off', 'owed', 'sending', 'paid', 'reversed']),
  paidOn: z.iso.date().nullable(),
  taxDeductionPence: z.number().int().nonnegative().optional(),
  vatPence: z.number().int().nonnegative().optional(),
});
export type JobPayView = z.infer<typeof JobPayView>;

/** Ben's view of one piece of work's payout: what stops it, and the transfer once recorded. */
export const DeskVisitMoneyView = JobPayView.extend({
  payoutId: id.nullable(),
  blockers: z.array(z.string()),
  transferReference: z.string().nullable(),
});
export type DeskVisitMoneyView = z.infer<typeof DeskVisitMoneyView>;

/**
 * A handyman who set off for or arrived at a job and then left it, as Ben's sign-off for the job shows him:
 * the row he agreed to, and the part of it Ben has approved for him, if any. The handyman who finished
 * the job is the job's own payout above, at his own row.
 */
export const LeftJobPartView = z.object({
  contractorPartyId: id,
  handymanName: z.string(),
  /** What he agreed to take: the ceiling of Ben's part. */
  agreedPayPence: z.number().int().nonnegative(),
  /** Ben's part once decided: nothing up to the agreed pay. Null while he has not decided; 0 is a decision to pay nothing. */
  partPence: z.number().int().nonnegative().nullable(),
  /** The payable a part above nothing made; null until approved, and always null for a part of nothing. */
  payoutId: id.nullable(),
  /** What his part still owes him, and what has been paid, as the job's own payout reads. */
  status: z.enum(['not_approved', 'owed', 'sending', 'paid', 'reversed']),
  owedPence: z.number().int().nonnegative(),
  paidPence: z.number().int().nonnegative(),
  paidOn: z.iso.date().nullable(),
  transferReference: z.string().nullable(),
  /** What holds his part now: the job's own, then his own paperwork. */
  blockers: z.array(z.string()),
  /** The job's own holds alone: all that holds a decision to pay nothing, which makes no payable. */
  jobHolds: z.array(z.string()),
});
export type LeftJobPartView = z.infer<typeof LeftJobPartView>;

/**
 * A team day's partner, who did their own lines of the job beside its lead, and their own payout: agreed
 * on those lines alone, approved with the lead's at sign-off, and recorded as its own transfer.
 */
export const PartnerMoneyView = DeskVisitMoneyView.extend({
  contractorPartyId: id,
  handymanName: z.string(),
});
export type PartnerMoneyView = z.infer<typeof PartnerMoneyView>;

/** A job's payout also waits for its customer; a visit has none to wait for. */
export const DeskJobMoneyView = DeskVisitMoneyView.extend({
  customerPaid: z.boolean(),
  /** Handymen who left the job after starting it; absent when none did. */
  leftJob: z.array(LeftJobPartView).optional(),
  /** A team day's partner; absent when the lead did the whole job. */
  partner: PartnerMoneyView.optional(),
});
export type DeskJobMoneyView = z.infer<typeof DeskJobMoneyView>;

/** A finished home visit and its handyman's payment, as Ben pays it. */
export const DeskVisitPayView = z.object({
  visitId: id,
  landlordId: id,
  address: z.string(),
  visitedOn: z.iso.date(),
  handymanName: z.string(),
  money: DeskVisitMoneyView,
});
export type DeskVisitPayView = z.infer<typeof DeskVisitPayView>;

export const ManualPayoutRequest = z.object({
  reference: z.string().trim().min(1).max(200),
  paidOn: z.iso.date(),
  amountPence: z.number().int().positive(),
  verified: z.literal(true),
});
export type ManualPayoutRequest = z.infer<typeof ManualPayoutRequest>;

/** A job's transfer, which may name the payout of a handyman who left it: a visit has one payout and no such selector. */
export const JobManualPayoutRequest = ManualPayoutRequest.extend({ payoutId: id.optional() });
export type JobManualPayoutRequest = z.infer<typeof JobManualPayoutRequest>;

/** Ben's part of the agreed pay for a handyman who left a started job: his own figure, in pence. */
export const LeftJobPartRequest = z.object({
  contractorPartyId: id,
  /** Nothing is a decision to pay nothing; it creates no payable. */
  partPence: z.number().int().nonnegative(),
});
export type LeftJobPartRequest = z.infer<typeof LeftJobPartRequest>;

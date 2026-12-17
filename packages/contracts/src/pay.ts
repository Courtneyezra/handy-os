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

/** A job's payout also waits for its customer; a visit has none to wait for. */
export const DeskJobMoneyView = DeskVisitMoneyView.extend({ customerPaid: z.boolean() });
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

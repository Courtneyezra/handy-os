/**
 * The shared repair contract's first piece: one repair record for each job, what each role may see
 * of it, and who may act on it.
 *
 * The record (`repairs`, keyed by business and job) holds only what the job row cannot: who owns the
 * customer's sign-off and whether the finished-work notice was held back. The price, the day, the
 * handyman and the evidence stay where they are kept and are read live, so there is no second copy
 * of a job to fall behind.
 *
 * Every role reads a view of its own, and each view is a strict schema that has no field for what
 * the role must not see: a tenant's view has no price and a handyman's has no price and no customer
 * phone, so a mistake in the code that fills one fails to parse instead of leaking.
 */
import { z } from 'zod';
import type { Capability } from './roles';

/** What may be done to a repair, each checked live against the person's roles and their link to the home. */
export const REPAIR_ACTIONS = ['approve', 'change', 'cancel', 'see_evidence', 'sign_off'] as const;
export type RepairAction = (typeof REPAIR_ACTIONS)[number];

/** The capability each action asks `can` for. */
export const REPAIR_ACTION_CAPABILITY: Readonly<Record<RepairAction, Capability>> = {
  approve: 'repairs.approve',
  change: 'repairs.change',
  cancel: 'repairs.cancel',
  see_evidence: 'repairs.see_evidence',
  sign_off: 'repairs.sign_off',
};

/**
 * Who owes the customer's sign-off on finished work. `payer` means a person who may sign it off holds
 * it: the job's payer, or the person the desk handed it to, who signs while the person who pays may be
 * someone else. `desk` is Ben's queue, which holds it when that person may not see the evidence (a
 * manager whose access ended) so the duty is never left without an owner.
 */
export const SIGN_OFF_OWNERS = ['payer', 'desk'] as const;
export type SignOffOwner = (typeof SIGN_OFF_OWNERS)[number];

/**
 * Whether the finished-work notice is still to go (`pending`: not held back, which says nothing of
 * whether it was sent, that being the gate's record) or was held back because its recipient had no
 * right to the evidence (`blocked`).
 */
export const FINISHED_NOTICE_STATES = ['pending', 'blocked'] as const;
export type FinishedNoticeState = (typeof FINISHED_NOTICE_STATES)[number];

/** Why a notice was held back. */
export const NOTICE_BLOCK_REASONS = ['no_evidence_rights'] as const;

/** Why the sign-off moved between the desk and a person. */
export const SIGN_OFF_CHANGE_REASONS = ['no_evidence_rights', 'handed_off'] as const;

/**
 * The idempotency-key prefix of the finished-work notice's sends. The gate reads it to hold any try
 * of that notice, by any channel and on a delayed provider fallback, from someone who may not see
 * the evidence.
 */
export const FINISHED_NOTICE_KEY = 'landlord.finished:';

/** The key of the desk's card for a sign-off nobody who may give it holds. */
export const signOffHoldKey = (jobId: string) => `repair.sign_off:${jobId}`;
export const SIGN_OFF_HOLD_REASON = 'sign_off_without_payer';

/** The four ways a repair is read. */
export const REPAIR_VIEWERS = ['manager', 'tenant', 'handyman', 'desk'] as const;
export type RepairViewer = (typeof REPAIR_VIEWERS)[number];

/** What the job row, quote and visit say about a repair, read live; the views are cut from this. */
export interface RepairFacts {
  jobId: string;
  title: string;
  stage: string;
  homeAddress: string;
  /** The first day of the booked visit, when there is one. */
  visitDay: string | null;
  handymanFirstName: string | null;
  /** What the payer is charged; the quote's price, never a handyman's. */
  pricePence: number | null;
  customerPhone: string | null;
  tenantFirstName: string | null;
  evidenceCount: number;
  signOffOwner: SignOffOwner;
  finishedNotice: FinishedNoticeState;
}

const common = {
  jobId: z.uuid(),
  title: z.string(),
  stage: z.string(),
  homeAddress: z.string(),
  visitDay: z.iso.date().nullable(),
};

/** A landlord or manager who may act on the repair: price, evidence count and what they owe. */
export const ManagerRepairView = z.strictObject({
  viewer: z.literal('manager'),
  ...common,
  handymanFirstName: z.string().nullable(),
  pricePence: z.number().int().nonnegative().nullable(),
  /** Null when this person no longer holds the right to see the evidence. */
  evidenceCount: z.number().int().nonnegative().nullable(),
  signOffOwner: z.enum(SIGN_OFF_OWNERS),
});

/** What the tenant at the home is told: the visit, never a price. */
export const TenantRepairView = z.strictObject({
  viewer: z.literal('tenant'),
  ...common,
  handymanFirstName: z.string().nullable(),
});

/** What the handyman needs for the visit: no price and no customer phone. */
export const HandymanRepairView = z.strictObject({
  viewer: z.literal('handyman'),
  ...common,
  tenantFirstName: z.string().nullable(),
});

/** Ben's and the founder's whole view, with the customer's phone. */
export const DeskRepairView = z.strictObject({
  viewer: z.literal('desk'),
  ...common,
  handymanFirstName: z.string().nullable(),
  tenantFirstName: z.string().nullable(),
  pricePence: z.number().int().nonnegative().nullable(),
  customerPhone: z.string().nullable(),
  evidenceCount: z.number().int().nonnegative(),
  signOffOwner: z.enum(SIGN_OFF_OWNERS),
  finishedNotice: z.enum(FINISHED_NOTICE_STATES),
});

export const RepairView = z.discriminatedUnion('viewer', [
  ManagerRepairView,
  TenantRepairView,
  HandymanRepairView,
  DeskRepairView,
]);
export type RepairView = z.infer<typeof RepairView>;

/**
 * Cut one role's view from the facts. The result is parsed by that role's strict schema, so a field
 * the role may not have is refused here, not trusted to the caller.
 */
export function repairView(
  viewer: RepairViewer,
  facts: RepairFacts,
  /** Whether a manager holds the evidence right now, read live by the caller; false shows no count. */
  mayDisclose: boolean,
): RepairView {
  const base = {
    jobId: facts.jobId,
    title: facts.title,
    stage: facts.stage,
    homeAddress: facts.homeAddress,
    visitDay: facts.visitDay,
  };
  switch (viewer) {
    case 'manager':
      return ManagerRepairView.parse({
        viewer,
        ...base,
        handymanFirstName: facts.handymanFirstName,
        pricePence: facts.pricePence,
        evidenceCount: mayDisclose ? facts.evidenceCount : null,
        signOffOwner: facts.signOffOwner,
      });
    case 'tenant':
      return TenantRepairView.parse({ viewer, ...base, handymanFirstName: facts.handymanFirstName });
    case 'handyman':
      return HandymanRepairView.parse({ viewer, ...base, tenantFirstName: facts.tenantFirstName });
    case 'desk':
      return DeskRepairView.parse({
        viewer,
        ...base,
        handymanFirstName: facts.handymanFirstName,
        tenantFirstName: facts.tenantFirstName,
        pricePence: facts.pricePence,
        customerPhone: facts.customerPhone,
        evidenceCount: facts.evidenceCount,
        signOffOwner: facts.signOffOwner,
        finishedNotice: facts.finishedNotice,
      });
  }
}

/**
 * The pay a handyman agreed to take a job at: written once, here, and read from here by the Feed
 * after he takes a job, Work, Day, the desk, his statements and Ben's sign-off.
 *
 * A row is written when the job becomes his (`assignLead`) and again when the customer approves a new
 * quote version while he holds it. It is worked out fresh from the job's approved version by that
 * version's own pay rule (quoting's `payOf`, with the pay tiers in packages/domain), plus the route
 * band the booking charged and the welcome gift's pay. Materials are repaid at cost from receipts
 * outside it, and the time a job really took never moves it: nothing is paid by the hour.
 *
 * Nothing is posted here. A payout is approved at the live row by `signOffJob`; whether it is owed,
 * sending or paid is read from the payout and the ledger, never stored on the row.
 */
import {
  systemActor,
  type Actor,
  type AgreedPayBasis,
  type PayRule,
  type WelcomeGiftGrant,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { raiseAnomaly } from '@handy-os/desk';
import {
  dateRoutePayPence,
  giftPayOf,
  loadCurrentQuoteVersions,
  loadQuoteVersion,
  payOf,
  payRateCardOf,
  payTiersOf,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { loadPaidCheckout } from './checkout';

const { agreedPay, assignments, jobs } = schema;

/** What a version's own pay rule works out for a lead, before it is written. */
export interface WorkedOutPay {
  labourPence: number;
  routeBandPence: number;
  giftPence: number;
  payRule: PayRule;
  payRuleVersion: number;
}

export const totalOf = (pay: Pick<WorkedOutPay, 'labourPence' | 'routeBandPence' | 'giftPence'>): number =>
  pay.labourPence + pay.routeBandPence + pay.giftPence;

/**
 * His pay on an approved version: the lines the customer kept by the version's own rule, the route
 * band, and the gift. Null on a version not approved (unless previewed) or one that names no pay rule. Receipts on the
 * quote's materials are left out of the labour: they are repaid at cost at sign-off.
 */
export function workOutPay(
  version: QuoteVersionView | null | undefined,
  gift: WelcomeGiftGrant | null = null,
  /** A version still waiting on the customer, to tell a handyman what approving it would change. */
  preview = false,
): WorkedOutPay | null {
  if (!version || (version.status !== 'approved' && !preview)) return null;
  const card = payRateCardOf(version.pricing);
  const tiers = payTiersOf(version.pricing);
  const share = (version.pricing as { handymanLabourSharePercent?: unknown } | undefined)
    ?.handymanLabourSharePercent;
  if (!card && !tiers && typeof share !== 'number') return null;
  const routeBandPence = dateRoutePayPence(version.pricing);
  const withoutReceipts = {
    ...version,
    lines: version.lines.map((line) => ({ ...line, materials: [] })),
  } as QuoteVersionView;
  const labourPence = payOf(withoutReceipts, typeof share === 'number' ? share : 0) - routeBandPence;
  if (card)
    return {
      labourPence,
      routeBandPence,
      giftPence: giftPayOf(gift, 0, card),
      payRule: 'rate_card',
      payRuleVersion: 0,
    };
  if (tiers)
    return {
      labourPence,
      routeBandPence,
      giftPence: giftPayOf(gift, 0, null, tiers),
      payRule: 'tiers',
      payRuleVersion: tiers.version,
    };
  return {
    labourPence,
    routeBandPence,
    giftPence: giftPayOf(gift, share as number, null),
    payRule: 'share',
    payRuleVersion: 0,
  };
}

export interface AgreedPayRow {
  id: string;
  assignmentId: string;
  jobId: string;
  contractorPartyId: string;
  quoteVersionId: string;
  labourPence: number;
  routeBandPence: number;
  giftPence: number;
  totalPence: number;
  basis: AgreedPayBasis;
  payRule: PayRule;
  payRuleVersion: number;
  agreedAt: Date;
}

const rowOf = (row: typeof agreedPay.$inferSelect): AgreedPayRow => ({
  id: row.id,
  assignmentId: row.assignmentId,
  jobId: row.jobId,
  contractorPartyId: row.contractorPartyId,
  quoteVersionId: row.quoteVersionId,
  labourPence: row.labourPence,
  routeBandPence: row.routeBandPence,
  giftPence: row.giftPence,
  totalPence: row.labourPence + row.routeBandPence + row.giftPence,
  basis: row.basis,
  payRule: row.payRule,
  payRuleVersion: row.payRuleVersion,
  agreedAt: row.agreedAt,
});

/** The newest row of an assignment, or null: by when it was written, not the clock a caller passed in. */
async function newestRow(scope: BusinessScope, assignmentId: string): Promise<AgreedPayRow | null> {
  const [row] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, assignmentId)))
    .orderBy(desc(agreedPay.createdAt))
    .limit(1);
  return row ? rowOf(row) : null;
}

export interface AgreedPayWritten {
  row: AgreedPayRow;
  /** What he is told: the new figure less the one he held before (the whole figure on his first row). */
  changePence: number;
  /** False when his newest row already says these figures: nothing was written. */
  written: boolean;
}

/**
 * Write a lead's agreed pay from the job's approved version. The one writer: `assignLead` calls it
 * in its transaction, the customer's approval of a new version calls it while a lead holds the job,
 * and the backfill calls it for a lead who held a job before the record existed. Null when the job
 * has no approved version yet; his row is then written when it is approved. A repeat that works out the
 * same labour, route band and gift as his newest row writes nothing; a changed figure on the same version
 * (checkout, an option, a gift) writes a new row, so the history keeps each.
 */
export async function agreePay(
  scope: BusinessScope,
  input: {
    assignmentId: string;
    jobId: string;
    contractorPartyId: string;
    basis: AgreedPayBasis;
    by: Actor;
    at: Date;
    /** The version just approved, when the caller has it; otherwise the job's current one. */
    quoteVersionId?: string;
  },
): Promise<AgreedPayWritten | null> {
  const version = input.quoteVersionId
    ? await loadQuoteVersion(scope, input.quoteVersionId)
    : (await loadCurrentQuoteVersions(scope, [input.jobId])).get(input.jobId);
  const gift = (await loadPaidCheckout(scope, input.jobId))?.welcomeGift ?? null;
  const pay = workOutPay(version, gift);
  if (!version || !pay) return null;
  const before = await newestRow(scope, input.assignmentId);
  // The same version can work out differently once checkout or a payable extra changes it: only a row that
  // already says the same three figures is a repeat.
  if (
    before?.quoteVersionId === version.id &&
    before.labourPence === pay.labourPence &&
    before.routeBandPence === pay.routeBandPence &&
    before.giftPence === pay.giftPence
  )
    return { row: before, changePence: 0, written: false };
  const id = crypto.randomUUID();
  await scope.tx.insert(agreedPay).values({
    id,
    businessId: scope.businessId,
    assignmentId: input.assignmentId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    quoteVersionId: version.id,
    labourPence: pay.labourPence,
    routeBandPence: pay.routeBandPence,
    giftPence: pay.giftPence,
    basis: input.basis,
    payRule: pay.payRule,
    payRuleVersion: pay.payRuleVersion,
    agreedAt: input.at,
  });
  const changePence = totalOf(pay) - (before?.totalPence ?? 0);
  await appendEvent(scope, {
    type: 'pay.agreed',
    actor: input.by,
    subjectId: id,
    payload: {
      jobId: input.jobId,
      assignmentId: input.assignmentId,
      contractorPartyId: input.contractorPartyId,
      quoteVersionId: version.id,
      basis: input.basis,
      payRule: pay.payRule,
      labourPence: pay.labourPence,
      routeBandPence: pay.routeBandPence,
      giftPence: pay.giftPence,
      changePence,
    },
    idempotencyKey: `pay.agreed:${id}`,
    occurredAt: input.at,
    jobId: input.jobId,
    partyId: input.contractorPartyId,
  });
  const [row] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.id, id)));
  return { row: rowOf(row!), changePence, written: true };
}

/**
 * The customer approved a new version while a lead holds the job: his pay is agreed again on it.
 * Nothing happens when nobody holds the job or the version works out to nothing new.
 */
export async function reviseAgreedPay(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date; quoteVersionId?: string },
): Promise<AgreedPayWritten | null> {
  const [lead] = await scope.tx
    .select({ id: assignments.id, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!lead) return null;
  const held = await newestRow(scope, lead.id);
  return agreePay(scope, {
    assignmentId: lead.id,
    jobId: input.jobId,
    contractorPartyId: lead.partyId,
    // The first row after placing him on a job quoted later is the one he takes the job at.
    basis: held ? 'quote_revised' : 'assigned',
    by: input.by,
    at: input.at,
    ...(input.quoteVersionId ? { quoteVersionId: input.quoteVersionId } : {}),
  });
}

/**
 * The one reader: each job's live lead's newest agreed pay row. A job nobody holds, or one whose lead
 * has no row, is absent. A released lead's rows are history and never read here. A handyman's own
 * screen passes his `partyId`: the row is his, or nothing, so a job that has since changed hands never
 * shows him the next lead's figure.
 */
export async function liveAgreedPay(
  scope: BusinessScope,
  jobIds: readonly string[],
  partyId?: string,
): Promise<Map<string, AgreedPayRow>> {
  const out = new Map<string, AgreedPayRow>();
  if (!jobIds.length) return out;
  const rows = await scope.tx
    .select({ row: agreedPay })
    .from(agreedPay)
    .innerJoin(
      assignments,
      and(eq(assignments.businessId, agreedPay.businessId), eq(assignments.id, agreedPay.assignmentId)),
    )
    .where(
      and(
        eq(agreedPay.businessId, scope.businessId),
        inArray(agreedPay.jobId, [...jobIds]),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        ...(partyId ? [eq(agreedPay.contractorPartyId, partyId)] : []),
      ),
    )
    .orderBy(asc(agreedPay.createdAt));
  for (const { row } of rows) out.set(row.jobId, rowOf(row));
  return out;
}

/** A job's live agreed pay, or null. */
export async function liveAgreedPayOf(
  scope: BusinessScope,
  jobId: string,
  partyId?: string,
): Promise<AgreedPayRow | null> {
  return (await liveAgreedPay(scope, [jobId], partyId)).get(jobId) ?? null;
}

/**
 * Sign-off pays the live row. When the current version works out to a different figure, Ben is told
 * on his queue (`pay_differs_from_agreed`); the payout is still the row, and nothing is held back.
 */
export async function flagPayDifferingFromAgreed(
  scope: BusinessScope,
  input: { jobId: string; payoutId?: string; by: Actor; at: Date },
): Promise<boolean> {
  const row = await liveAgreedPayOf(scope, input.jobId);
  if (!row) return false;
  const version = (await loadCurrentQuoteVersions(scope, [input.jobId])).get(input.jobId);
  const gift = (await loadPaidCheckout(scope, input.jobId))?.welcomeGift ?? null;
  const now = workOutPay(version, gift);
  if (!now || totalOf(now) === row.totalPence) return false;
  await raiseAnomaly(scope, {
    jobId: input.jobId,
    check: 'pay_differs_from_agreed',
    expectedPence: row.totalPence,
    actualPence: totalOf(now),
    ...(input.payoutId ? { payoutId: input.payoutId } : {}),
    by: input.by,
    at: input.at,
  });
  return true;
}

/**
 * Once per business: a `backfilled` row for each live lead on a job with an approved version who has
 * none. A second run writes nothing, as a lead with any row is skipped.
 */
export async function backfillAgreedPay(scope: BusinessScope, at: Date): Promise<{ written: number }> {
  const leads = await scope.tx
    .select({ id: assignments.id, jobId: assignments.jobId, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .orderBy(asc(assignments.assignedAt), asc(assignments.id));
  let written = 0;
  for (const lead of leads) {
    // The job's row is held while its lead is read again: a release, a new lead or a revision that
    // landed since the list was read is seen, and a lead who already has a row is left alone.
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, lead.jobId)))
      .for('no key update');
    const [live] = await scope.tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.id, lead.id),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (!live || (await newestRow(scope, lead.id))) continue;
    const result = await agreePay(scope, {
      assignmentId: lead.id,
      jobId: lead.jobId,
      contractorPartyId: lead.partyId,
      basis: 'backfilled',
      by: systemActor('agreed_pay_backfill'),
      at,
    });
    if (result?.written) written += 1;
  }
  return { written };
}

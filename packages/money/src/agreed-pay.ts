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
import { createHash } from 'node:crypto';
import { vatWithin } from '@handy-os/domain';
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
import { and, asc, desc, eq, gt, inArray, isNull, like, max, or, sql } from 'drizzle-orm';
import { loadCheckout, loadPaidCheckout } from './checkout';

const { agreedPay, assignments, checkouts, events, jobs } = schema;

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
  /** A version still waiting on the customer, or one the customer paid for and Ben has replaced since. */
  preview = false,
  /** The route band the settled checkout charged, when it kept its own: it replaces the version's latest choice. */
  routeBand: { bandPence: number; vatPence: number } | null = null,
): WorkedOutPay | null {
  if (!version || (version.status !== 'approved' && !preview)) return null;
  const card = payRateCardOf(version.pricing);
  const tiers = payTiersOf(version.pricing);
  const share = (version.pricing as { handymanLabourSharePercent?: unknown } | undefined)
    ?.handymanLabourSharePercent;
  if (!card && !tiers && typeof share !== 'number') return null;
  const versionBandPence = dateRoutePayPence(version.pricing);
  const routeBandPence = routeBand ? routeBand.bandPence - routeBand.vatPence : versionBandPence;
  const withoutReceipts = {
    ...version,
    lines: version.lines.map((line) => ({ ...line, materials: [] })),
  } as QuoteVersionView;
  const labourPence = payOf(withoutReceipts, typeof share === 'number' ? share : 0) - versionBandPence;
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
  /** 1 for his first row of the assignment, then one more for each: the order the rows were agreed in. */
  revision: number;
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
  revision: row.revision,
  agreedAt: row.agreedAt,
});

/**
 * The newest row of an assignment, or null: by its revision, never a clock. Two rows can share a
 * moment, and a return to an earlier amount is still the newer row.
 */
async function newestRow(scope: BusinessScope, assignmentId: string): Promise<AgreedPayRow | null> {
  const [row] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, assignmentId)))
    .orderBy(desc(agreedPay.revision))
    .limit(1);
  return row ? rowOf(row) : null;
}

/**
 * The route band a checkout charged, from the choice it recorded when it opened, or null for one
 * opened before each checkout kept its own (the version's latest choice then stands).
 */
async function routeBandOf(
  scope: BusinessScope,
  versionId: string,
  checkoutId: string,
  vatRateBps: number,
): Promise<{ bandPence: number; vatPence: number } | null> {
  const [recorded] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.date_route_chosen'),
        eq(events.idempotencyKey, `quote.date_route_chosen:${versionId}:${checkoutId}`),
      ),
    );
  const payload = recorded?.payload as { bandPence: number; vatPence?: number } | undefined;
  if (!payload) return null;
  // An event recorded before VAT was kept on it holds the gross band: its VAT is what the version's kept
  // lines carry inside it, as the writer took it out when it recorded the choice.
  if (payload.vatPence !== undefined) return { bandPence: payload.bandPence, vatPence: payload.vatPence };
  return { bandPence: payload.bandPence, vatPence: vatWithin(payload.bandPence, vatRateBps) };
}

/** Whether the customer accepted more work on the job after this checkout was paid. */
async function acceptedAfterPaying(
  scope: BusinessScope,
  checkoutId: string,
  jobId: string,
): Promise<boolean> {
  const [paidEvent] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'checkout.paid'),
        eq(events.subjectId, checkoutId),
      ),
    );
  if (!paidEvent) return null;
  const [later] = await scope.tx
    .select({ versionId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        gt(events.seq, paidEvent.seq),
        or(
          and(
            eq(events.type, 'quote.version_approved'),
            like(events.idempotencyKey, 'quote.version_accepted:%'),
          ),
          and(
            eq(events.type, 'quote.service_options_chosen'),
            like(events.idempotencyKey, 'quote.service_options_chosen:%:%'),
          ),
        ),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return later?.versionId ?? null;
}

/** The same UUID for the same text: a purchase's record key as the cause of the pay change it made. */
export function uuidOfKey(key: string): string {
  const hex = createHash('sha256').update(key).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The cause of the pay change of one option purchase on a version: the live write, the notice and catch-up all name it. */
export const optionPurchaseCause = (versionId: string, options: readonly string[]): string =>
  uuidOfKey(`quote.service_options_chosen:${versionId}:${options.join(',')}`);

export interface AgreedPayWritten {
  row: AgreedPayRow;
  /** What he is told: the new figure less the one he held before, or less the standing figure the caller read when he had no row yet (the whole figure when it has none). */
  changePence: number;
  /** False when his newest row already says these figures: nothing was written. */
  written: boolean;
}

/**
 * Write a lead's agreed pay. The one writer: `assignLead` calls it in its transaction, the customer's
 * acceptance of work calls it while a lead holds the job, and the backfill calls it for a lead who
 * held a job before the record existed or whose job an older build changed. It works from the
 * job's approved version, or from the version, gift and route band of the checkout that settled. Null
 * when the job has no approved version yet; his row is then written when one is. A repeat that works
 * out the same version, labour, route band and gift as his newest row writes nothing; a changed figure
 * (checkout, an option, a gift) writes the next revision, so the history keeps each.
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
    /** `quoteVersionId` is a version the customer accepted and a later one may have replaced: he agrees to it, not to the one standing now. */
    versionAsAccepted?: boolean;
    /**
     * The checkout that settled: he agrees to what it was paid for, its version (which Ben may have
     * replaced since), its gift and the route band it charged, and not to the quote as it stands now.
     */
    checkoutId?: string;
    /** Agree exactly what `checkoutId` was paid for, whatever was accepted after it: a replay of that payment, not a placement. */
    exactCheckout?: boolean;
    /** The acceptance this write follows (extra work's version, an option addition; a checkout's own id by default): his notice of it reads this write's change. */
    causeId?: string;
    /** What he held before the change when he has no row yet: the standing figure, so a first write is not counted as a raise from nothing. */
    baselinePence?: number;
  },
): Promise<AgreedPayWritten | null> {
  // A job that was paid for is agreed on what was paid for, whoever places the lead (Ben's placements
  // name no checkout); work the customer accepted since names its own version and stands as it is.
  const settled = input.checkoutId
    ? await loadCheckout(scope, input.checkoutId)
    : input.quoteVersionId
      ? null
      : await loadPaidCheckout(scope, input.jobId);
  const paid = settled?.status === 'paid' && settled.jobId === input.jobId ? settled : null;
  // Work the customer accepted after paying (extra work, options added after booking) is part of what a
  // lead placed later agrees to: the version she last accepted, never a desk edit or draft since, with the
  // paid checkout's band and gift.
  const grown =
    paid && !input.quoteVersionId && !input.exactCheckout
      ? await acceptedAfterPaying(scope, paid.id, input.jobId)
      : null;
  const version = paid
    ? await loadQuoteVersion(scope, grown ?? paid.quoteVersionId)
    : input.quoteVersionId
      ? await loadQuoteVersion(scope, input.quoteVersionId)
      : (await loadCurrentQuoteVersions(scope, [input.jobId])).get(input.jobId);
  const gift = paid ? paid.welcomeGift : ((await loadPaidCheckout(scope, input.jobId))?.welcomeGift ?? null);
  const pay = workOutPay(
    version,
    gift,
    paid !== null || input.versionAsAccepted === true,
    paid && version
      ? await routeBandOf(
          scope,
          paid.quoteVersionId,
          paid.id,
          Math.max(
            0,
            ...version.lines.filter((line) => line.status !== 'declined').map((line) => line.vatRateBps),
          ),
        )
      : null,
  );
  if (!version || !pay) return null;
  const causeId = input.causeId ?? paid?.id;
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
  const [latest] = await scope.tx
    .select({ revision: max(agreedPay.revision) })
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, input.assignmentId)));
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
    revision: (latest?.revision ?? 0) + 1,
    agreedAt: input.at,
  });
  const changePence = totalOf(pay) - (before?.totalPence ?? input.baselinePence ?? 0);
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
      ...(causeId ? { causeId } : {}),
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
 * The customer accepted work (extra work, an option added after booking, a paid checkout) while a lead
 * holds the job: his pay is agreed again on it. Nothing happens when nobody holds the job or the
 * figures say nothing new. `firstOnly` is for what the desk or the system approves with no customer
 * acceptance (a draft, a held price, a first approval): it gives a lead with no row his first one and
 * leaves an agreement he already has exactly as it is.
 */
export async function reviseAgreedPay(
  scope: BusinessScope,
  input: {
    jobId: string;
    by: Actor;
    at: Date;
    quoteVersionId?: string;
    checkoutId?: string;
    causeId?: string;
    baselinePence?: number;
    firstOnly?: boolean;
  },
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
  if (held && input.firstOnly) return null;
  return agreePay(scope, {
    assignmentId: lead.id,
    jobId: input.jobId,
    contractorPartyId: lead.partyId,
    // The first row after placing him on a job quoted later is the one he takes the job at.
    basis: held ? 'quote_revised' : 'assigned',
    by: input.by,
    at: input.at,
    ...(input.quoteVersionId ? { quoteVersionId: input.quoteVersionId } : {}),
    ...(input.checkoutId ? { checkoutId: input.checkoutId } : {}),
    ...(input.causeId ? { causeId: input.causeId } : {}),
    ...(input.baselinePence !== undefined ? { baselinePence: input.baselinePence } : {}),
  });
}

/**
 * What the job's standing approved version works out to for a handyman now, or null: the baseline of
 * a lead who has no row yet, read before the change that is about to raise or lower it.
 */
export async function standingPayPence(scope: BusinessScope, jobId: string): Promise<number | null> {
  const version = (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId);
  const gift = (await loadPaidCheckout(scope, jobId))?.welcomeGift ?? null;
  const pay = workOutPay(version, gift);
  return pay ? totalOf(pay) : null;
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
    .orderBy(asc(agreedPay.revision));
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
 * A live lead's row, brought up to what the customer accepted after his newest row was agreed and an
 * older build wrote no row for: a checkout paid, extra work accepted, or options added after booking.
 * Each such acceptance, oldest first, is agreed on the version or checkout it names (never the quote as
 * it stands now), under its own cause so the delayed notice of it can read the change. A desk
 * approval, an option chosen while a checkout opens, and a row nothing followed change nothing, and an
 * agreement that already says the figures is a repeat, so a valid agreement is never repriced.
 */
export async function reconcileAgreedPay(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date },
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
  const base = {
    assignmentId: lead.id,
    jobId: input.jobId,
    contractorPartyId: lead.partyId,
    basis: 'backfilled' as const,
    by: input.by,
    at: input.at,
  };
  if (!held) return agreePay(scope, base);
  // Acceptances are counted from his first row: a later row written by a newer build for a different
  // acceptance must not hide one an older build accepted before it.
  const [firstRow] = await scope.tx
    .select({ id: agreedPay.id })
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, lead.id)))
    .orderBy(asc(agreedPay.revision))
    .limit(1);
  const [recorded] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'pay.agreed'),
        eq(events.subjectId, firstRow!.id),
      ),
    );
  const checkoutIds = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.jobId, input.jobId)));
  const accepted = await scope.tx
    .select({ type: events.type, subjectId: events.subjectId, key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        gt(events.seq, recorded?.seq ?? 0),
        or(
          and(
            eq(events.jobId, input.jobId),
            or(
              // The customer accepting offered extra work; a desk approval is `quote.version_approved:`.
              and(
                eq(events.type, 'quote.version_approved'),
                like(events.idempotencyKey, 'quote.version_accepted:%'),
              ),
              // Options added after booking carry their option list in the key; one chosen as a checkout opens does not.
              and(
                eq(events.type, 'quote.service_options_chosen'),
                like(events.idempotencyKey, 'quote.service_options_chosen:%:%'),
              ),
            ),
          ),
          and(
            eq(events.type, 'checkout.paid'),
            inArray(
              events.subjectId,
              checkoutIds.length ? checkoutIds.map((checkout) => checkout.id) : [crypto.randomUUID()],
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(events.seq));
  // The newest acceptance is what his pay must end up as. When a row already answers it (a newer
  // build's writer, or an earlier pass), the older ones are superseded and nothing is repriced.
  // Options bought after booking all name the version, so each purchase is its own cause, the one the live
  // write and the notice name (`optionPurchaseCause`, from the same record key): one purchase answered never
  // marks another on the same version answered. Older notices that name a random id are not matched.
  const causeOf = (event: { type: string; subjectId: string; key: string }) =>
    event.type === 'quote.service_options_chosen' ? uuidOfKey(event.key) : event.subjectId;
  const answered = new Set(
    (
      await scope.tx
        .select({ cause: sql<string>`${events.payload}->>'causeId'` })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'pay.agreed'),
            eq(events.jobId, input.jobId),
            sql`${events.payload}->>'assignmentId' = ${lead.id}`,
          ),
        )
    ).map((row) => row.cause),
  );
  // Only what follows the newest acceptance a row answers is written: an older one is never appended after a newer row.
  const lastAnswered = accepted.findLastIndex((event) => answered.has(causeOf(event)));
  const pending = accepted.slice(lastAnswered + 1);
  let last: AgreedPayWritten | null = null;
  for (const event of pending) {
    const written = await agreePay(
      scope,
      event.type === 'checkout.paid'
        ? { ...base, checkoutId: event.subjectId, exactCheckout: true }
        : {
            ...base,
            quoteVersionId: event.subjectId,
            causeId: causeOf(event),
            versionAsAccepted: true,
          },
    );
    if (written?.written) last = written;
  }
  return last;
}

/**
 * Once per business: a `backfilled` row for each live lead on a job with an approved version who has
 * none, and a new row for one an older build left behind a change it accepted (`reconcileAgreedPay`).
 * A second run writes nothing that the first already says.
 */
export async function backfillAgreedPay(scope: BusinessScope, at: Date): Promise<{ written: number }> {
  const leads = await scope.tx
    .select({ id: assignments.id, jobId: assignments.jobId })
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
    // landed since the list was read is seen.
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, lead.jobId)))
      .for('no key update');
    const result = await reconcileAgreedPay(scope, {
      jobId: lead.jobId,
      by: systemActor('agreed_pay_backfill'),
      at,
    });
    if (result?.written) written += 1;
  }
  return { written };
}

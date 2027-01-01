/**
 * What the desk keeps of a customer's quotes and money: every quote version that reached them, and
 * every invoice with what has been paid against it. Read-only. A price is only ever read here for the
 * job's own customer: a tenant on a landlord's repair is not that.
 */
import {
  DESK_INVOICE_PDF_PATH,
  systemActor,
  type DeskInvoiceRow,
  type DeskQuoteRow,
  type DeskQuoteState,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { receiptsRefundedOnJob } from '@handy-os/desk';
import { invoiceBalance, invoicePdfTokenOfJob, liveInvoiceId, openingInvoiceIds } from '@handy-os/money';
import { loadPriceLock, quoteFirstArrival, quoteFollowUpsSent } from '@handy-os/quoting';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

const {
  assignments,
  checkouts,
  invoices,
  jobs,
  objectives,
  parties,
  payments,
  quotes,
  quoteVersions,
  turns,
} = schema;

/** A version the cutover wrote carries a price the old app charged, and was never sent from here. */
export const FROM_OLD_APP = systemActor('cutover');

/** The handyman holding each of these jobs, by name. */
export async function leadNames(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, string>> {
  if (!jobIds.length) return new Map();
  const rows = await scope.tx
    .select({ jobId: assignments.jobId, name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, [...jobIds]),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return new Map(rows.map((row) => [row.jobId, row.name]));
}

/**
 * Of these jobs, the ones cancelled. Nothing is left to collect on a cancelled job's invoice, though the
 * invoice stays open in the books: what was paid and refunded on it is shown as it stands, and what was
 * never paid is shown as nothing left.
 */
export async function cancelledOf(scope: BusinessScope, jobIds: readonly string[]): Promise<Set<string>> {
  if (!jobIds.length) return new Set();
  const rows = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, [...jobIds]), eq(jobs.stage, 'cancelled')),
    );
  return new Set(rows.map((row) => row.id));
}

async function titlesOf(scope: BusinessScope, jobIds: readonly string[]): Promise<Map<string, string>> {
  if (!jobIds.length) return new Map();
  const rows = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, [...jobIds])));
  return new Map(rows.map((row) => [row.jobId, row.title]));
}

/**
 * The quote versions of these jobs that reached the customer: sent, opened or paid for, and each
 * price moved over from the old app as one already sent. A draft never sent is not one. Newest quote
 * first, each with its versions together, latest first.
 */
export async function quoteRows(
  scope: BusinessScope,
  jobIds: readonly string[],
  now: Date,
): Promise<DeskQuoteRow[]> {
  if (!jobIds.length) return [];
  const versions = await scope.tx
    .select({
      id: quoteVersions.id,
      jobId: quotes.jobId,
      versionNo: quoteVersions.versionNo,
      status: quoteVersions.status,
      createdBy: quoteVersions.createdBy,
      totalPence: quoteVersions.totalPence,
      depositPence: quoteVersions.depositPence,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), inArray(quotes.jobId, [...jobIds])))
    .orderBy(desc(quotes.createdAt), quotes.id, desc(quoteVersions.versionNo));
  const paid = new Map(
    (
      await scope.tx
        .select({
          versionId: checkouts.quoteVersionId,
          at: checkouts.paidAt,
          amountPence: checkouts.amountPence,
        })
        .from(checkouts)
        .where(
          and(
            eq(checkouts.businessId, scope.businessId),
            inArray(checkouts.jobId, [...jobIds]),
            eq(checkouts.status, 'paid'),
          ),
        )
    ).map((row) => [row.versionId, { at: row.at!.toISOString(), amountPence: row.amountPence }]),
  );
  const titles = await titlesOf(scope, jobIds);
  const handymen = await leadNames(scope, jobIds);
  const invoiceOf = new Map<string, DeskQuoteRow['invoice']>();
  const cancelled = await cancelledOf(scope, jobIds);
  for (const jobId of jobIds) {
    const invoiceId = await liveInvoiceId(scope, jobId);
    if (!invoiceId) continue;
    const [invoice] = await scope.tx
      .select({ number: invoices.number })
      .from(invoices)
      .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoiceId)));
    const balance = await invoiceBalance(scope, invoiceId);
    invoiceOf.set(jobId, {
      number: invoice!.number,
      totalPence: balance.totalGrossPence,
      paidPence: balance.paidPence,
      leftPence: cancelled.has(jobId) ? 0 : balance.outstandingPence,
    });
  }

  const rows: DeskQuoteRow[] = [];
  for (const version of versions) {
    const arrival = await quoteFirstArrival(scope, version.id);
    const lock = await loadPriceLock(scope, version.id, now);
    const payment = paid.get(version.id) ?? null;
    const fromOldApp = version.createdBy === FROM_OLD_APP;
    if (!arrival && !lock.openedAt && !payment && !(fromOldApp && version.status !== 'draft')) continue;
    const [message] = arrival
      ? await scope.tx
          .select({ channel: turns.channel })
          .from(turns)
          .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, arrival.turnId)))
      : [];
    const state: DeskQuoteState = payment
      ? 'paid'
      : version.status === 'declined'
        ? 'declined'
        : version.status === 'superseded'
          ? 'replaced'
          : fromOldApp && !arrival
            ? 'from_old_app'
            : lock.state === 'lapsed'
              ? 'lapsed'
              : lock.openedAt
                ? 'opened'
                : 'not_opened';
    rows.push({
      jobId: version.jobId,
      title: titles.get(version.jobId)!,
      versionId: version.id,
      versionNo: version.versionNo,
      state,
      fromOldApp,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
      sentAt: arrival?.at.toISOString() ?? null,
      channel: message?.channel ?? null,
      openedAt: lock.openedAt?.toISOString() ?? null,
      priceHeldUntil: lock.lockedUntil?.toISOString() ?? null,
      followUps: (await quoteFollowUpsSent(scope, version.jobId, version.id)).size,
      paid: payment,
      handyman: handymen.get(version.jobId) ?? null,
      invoice: invoiceOf.get(version.jobId) ?? null,
    });
  }
  return rows;
}

/**
 * Every invoice made out to this person, or raised on these jobs, with the money received against it.
 * Newest first.
 */
export async function invoiceRows(
  scope: BusinessScope,
  of: { partyId: string } | { jobIds: readonly string[] },
): Promise<DeskInvoiceRow[]> {
  const theirs = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        'partyId' in of ? eq(invoices.customerPartyId, of.partyId) : inArray(invoices.jobId, [...of.jobIds]),
      ),
    )
    .orderBy(desc(invoices.issuedAt), desc(invoices.number));
  if (!theirs.length) return [];
  const ids = theirs.map((invoice) => invoice.id);
  const received = await scope.tx
    .select()
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), inArray(payments.invoiceId, ids)))
    .orderBy(payments.receivedAt);
  const opening = await openingInvoiceIds(scope, ids);
  const titles = await titlesOf(
    scope,
    theirs.map((invoice) => invoice.jobId),
  );
  const cancelled = await cancelledOf(
    scope,
    theirs.map((invoice) => invoice.jobId),
  );

  const rows: DeskInvoiceRow[] = [];
  for (const invoice of theirs) {
    const mine = received.filter((payment) => payment.invoiceId === invoice.id);
    const paidPence = mine.reduce((sum, payment) => sum + payment.amountPence, 0);
    const live = invoice.status !== 'void';
    // A refund and a PDF are kept against the job, whose live invoice they belong to.
    rows.push({
      invoiceId: invoice.id,
      number: invoice.number,
      openingBalance: opening.has(invoice.id),
      jobId: invoice.jobId,
      title: titles.get(invoice.jobId)!,
      issuedAt: invoice.issuedAt.toISOString(),
      status: invoice.status,
      paymentOption: invoice.paymentOption,
      totalPence: invoice.totalGrossPence,
      vatPence: invoice.vatPence,
      discountPence: invoice.discountPence,
      payments: mine.map((payment) => ({
        kind: payment.kind,
        amountPence: payment.amountPence,
        receivedAt: payment.receivedAt.toISOString(),
        provider: payment.provider,
      })),
      paidPence,
      refundedPence: live ? await receiptsRefundedOnJob(scope, invoice.jobId) : 0,
      leftPence: live && !cancelled.has(invoice.jobId) ? invoice.totalGrossPence - paidPence : 0,
      balanceAskedAt: invoice.balancePresentedAt?.toISOString() ?? null,
      balanceDueOn: invoice.balanceDueOn,
      balanceUndeliveredAt: invoice.balanceUndeliveredAt?.toISOString() ?? null,
      pdfPath:
        live && (await invoicePdfTokenOfJob(scope, invoice.jobId))
          ? DESK_INVOICE_PDF_PATH.replace(':invoiceId', invoice.id)
          : null,
    });
  }
  return rows;
}

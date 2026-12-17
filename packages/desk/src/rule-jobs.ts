/**
 * The job a rule-run piece of queued work is about, so Oversee can read a job's rule actions by job
 * (HAO-1117). A payload names a job itself (`jobId`) or the row that has one: the invoice, checkout,
 * booking, claim, offer, extra work, assignment, case file, turn, exception, bridge call, document,
 * quote version, home issue or home check the work is for. Work with no job behind it (the weekly pay
 * run, a plan notice, the reminder sweeps) answers null.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { and, eq } from 'drizzle-orm';

const { assignments, bookings, bridgeCalls, caseFiles, checkouts, documents, exceptions, extraWork } = schema;
const { gapOffers, homeIssues, homeVisitChecks, invoices, jobClaims, nightVisits, quoteVersions, quotes } =
  schema;
const { turns } = schema;

type Keyed = PgTable & { businessId: PgColumn; id: PgColumn };

/** A payload key that holds a row's id, the table the row is in and the column of that row naming the job. */
const BY_ROW: readonly { key: string; table: Keyed; job: PgColumn }[] = [
  { key: 'invoiceId', table: invoices, job: invoices.jobId },
  { key: 'checkoutId', table: checkouts, job: checkouts.jobId },
  { key: 'bookingId', table: bookings, job: bookings.jobId },
  { key: 'claimId', table: jobClaims, job: jobClaims.jobId },
  { key: 'offerId', table: gapOffers, job: gapOffers.jobId },
  { key: 'extraWorkId', table: extraWork, job: extraWork.jobId },
  { key: 'assignmentId', table: assignments, job: assignments.jobId },
  { key: 'caseFileId', table: caseFiles, job: caseFiles.jobId },
  { key: 'turnId', table: turns, job: turns.jobId },
  { key: 'exceptionId', table: exceptions, job: exceptions.jobId },
  { key: 'bridgeId', table: bridgeCalls, job: bridgeCalls.jobId },
  { key: 'documentId', table: documents, job: documents.jobId },
  { key: 'issueId', table: homeIssues, job: homeIssues.jobId },
  { key: 'checkId', table: homeVisitChecks, job: homeVisitChecks.repairJobId },
];

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** The job id the work names, or null where no job exists. */
export async function ruleJobId(
  scope: BusinessScope,
  type: string,
  payload: unknown,
): Promise<string | null> {
  const fields = (payload ?? {}) as Record<string, unknown>;
  const direct = text(fields.jobId);
  if (direct) return direct;
  // A night visit's `visitId` is a visit of its own table; a home visit is no job's.
  const nightVisitId = type.startsWith('night_visit.') ? text(fields.visitId) : null;
  if (nightVisitId) return one(scope, nightVisits, nightVisits.jobId, nightVisitId);
  const versionId = text(fields.versionId);
  if (versionId) {
    const [version] = await scope.tx
      .select({ jobId: quotes.jobId })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, versionId)));
    return version?.jobId ?? null;
  }
  for (const { key, table, job } of BY_ROW) {
    const id = text(fields[key]);
    if (id) return one(scope, table, job, id);
  }
  return null;
}

async function one(scope: BusinessScope, table: Keyed, job: PgColumn, id: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ jobId: job })
    .from(table)
    .where(and(eq(table.businessId, scope.businessId), eq(table.id, id)));
  return (row?.jobId as string | null | undefined) ?? null;
}

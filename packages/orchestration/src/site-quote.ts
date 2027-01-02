/**
 * SITE QUOTES: HandyCam's New quote. A handyman with a customer of one of his booked jobs, at a home on
 * record for them, types work they want done. Sending it makes, in one transaction, a separate new job for
 * that customer and home, his words as its site note with their gas or asbestos classification, and Ben's
 * card: his own price-by-hand card, or a review card with no price where the note names gas work or
 * asbestos (K6), which Handy never prices. Opening the form writes nothing, so no job exists before its
 * classification does. Adding to the job he is on stays Amend job (./found-work).
 *
 * It calls no drafter, agent, engine or price writer: no quote version, queue row, Feed post or
 * message is written, so nothing can be approved, watched, linked or sent.
 */
import { randomUUID } from 'node:crypto';
import { exceptionKey, isUuid, partyActor, SITE_QUOTE_CUSTOMER_DAYS, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { namesAsbestos, namesGasWork, raiseException, serviceAddressOf } from '@handy-os/desk';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { JobCommandError } from './job-progress';
import { readHandycamEnabled } from './settings';

const { assignments, bookings, jobs, objectives, parties, siteQuotes } = schema;

const SITE_QUOTE = systemActor('site_quote');

export type SiteQuoteRow = typeof siteQuotes.$inferSelect;

/** Stages where a job is booked to him and still to do or being done. */
const BOOKED_STAGES = ['accepted', 'scheduled', 'in_progress'] as const;

/**
 * The one policy for whose quote New quote can be, read by the list he sees and by the write that
 * opens it: a customer of a job booked to him (confirmed, not released, still to do or under way) on a
 * day from today to `SITE_QUOTE_CUSTOMER_DAYS` ahead, at a home on record with an address. A tenant's
 * repair is the landlord's job at the tenant's home, so it names no customer's home. One entry for a
 * customer and home, by his earliest day.
 */
export async function bookedCustomerJobs(scope: BusinessScope, partyId: string, now: Date) {
  const today = ukDay(now);
  const last = addDays(today, SITE_QUOTE_CUSTOMER_DAYS - 1);
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      customerPartyId: jobs.customerPartyId,
      propertyId: jobs.propertyId,
      days: bookings.days,
      slot: bookings.slot,
    })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, bookings.businessId),
        eq(assignments.jobId, bookings.jobId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
      ),
    )
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, partyId),
        eq(bookings.status, 'confirmed'),
        inArray(jobs.stage, [...BOOKED_STAGES]),
        isNotNull(jobs.propertyId),
        isNull(jobs.tenantPartyId),
      ),
    );
  const found: Array<{
    jobId: string;
    customerPartyId: string;
    propertyId: string;
    day: string;
    slot: string;
  }> = [];
  const seen = new Set<string>();
  const dated = rows
    .flatMap((row) => {
      const day = [...row.days].sort().find((booked) => booked >= today);
      return day && day <= last && row.propertyId ? [{ ...row, day, propertyId: row.propertyId }] : [];
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.slot.localeCompare(b.slot));
  for (const row of dated) {
    const key = `${row.customerPartyId}:${row.propertyId}`;
    if (seen.has(key) || !(await serviceAddressOf(scope, row.jobId))) continue;
    seen.add(key);
    found.push(row);
  }
  return found;
}

/** The job of his that names a customer, when `bookedCustomerJobs` lists it or another of the same customer and home. */
export async function customerJobOf(scope: BusinessScope, partyId: string, fromJobId: string, now: Date) {
  if (!isUuid(fromJobId)) return null;
  const [from] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, fromJobId)));
  const listed = (await bookedCustomerJobs(scope, partyId, now)).find(
    (row) => row.customerPartyId === from?.customerPartyId && row.propertyId === from?.propertyId,
  );
  return listed
    ? { customerPartyId: listed.customerPartyId, propertyId: listed.propertyId, day: listed.day }
    : null;
}

async function principalMay(scope: BusinessScope, partyId: string) {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal || !can(principal, 'jobs.report_progress'))
    throw new PermissionDeniedError(partyId, 'jobs.report_progress');
}

/**
 * He sends his words for the customer of a job he is booked to this week. The new job at their home, the
 * site note with its regulated classification and Ben's card are written together, so a failure leaves none
 * of them. A customer whose data has been erased is refused, even when the form was opened before the
 * erasure. The same words for the same job sent twice (a double tap) give the first quote back.
 */
export async function sendSiteQuote(
  db: Database,
  context: BusinessContext,
  input: { fromJobId: string; byPartyId: string; description: string },
  now: Date = new Date(),
): Promise<{ jobId: string; siteQuoteId: string }> {
  return withBusiness(db, context, async (scope) => {
    await principalMay(scope, input.byPartyId);
    if (!(await readHandycamEnabled(scope))) throw new JobCommandError('not_found');
    const description = input.description.trim();
    if (!description) throw new JobCommandError('not_found');
    if (!isUuid(input.fromJobId)) throw new JobCommandError('not_found');
    const [from] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.fromJobId)));
    if (!from) throw new JobCommandError('not_found');
    // An erasure of this customer locks their jobs and then their party row (compliance's eligibility).
    // Taking the same locks in the same order makes a submit wait for an erasure under way instead of
    // reading the customer as live, and never deadlock with it. Everything below is read under them.
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          or(eq(jobs.customerPartyId, from.customerPartyId), eq(jobs.tenantPartyId, from.customerPartyId)),
        ),
      )
      .orderBy(jobs.id)
      .for('update');
    const [party] = await scope.tx
      .select({ erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, from.customerPartyId)))
      .for('update');
    if (!party || party.erasedAt) throw new JobCommandError('not_found');
    const customer = await customerJobOf(scope, input.byPartyId, input.fromJobId, now);
    // The source job's customer can change between the first read and this one. The locks are the first
    // customer's, so a different one is refused, never retried: nothing here protects them.
    if (!customer || customer.customerPartyId !== from.customerPartyId)
      throw new JobCommandError('not_found');
    // Two taps at once wait here for each other, so the second finds the first's job and makes none.
    await scope.tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`site_quote:${scope.businessId}:${input.byPartyId}:${customer.customerPartyId}:${customer.propertyId}`}))`,
    );
    const [again] = await scope.tx
      .select({ id: siteQuotes.id, jobId: siteQuotes.jobId })
      .from(siteQuotes)
      .where(
        and(
          eq(siteQuotes.businessId, scope.businessId),
          eq(siteQuotes.fromJobId, input.fromJobId),
          eq(siteQuotes.byPartyId, input.byPartyId),
          eq(siteQuotes.description, description),
        ),
      )
      .limit(1);
    if (again) return { jobId: again.jobId, siteQuoteId: again.id };

    const regulated = namesAsbestos(description) ? 'asbestos' : namesGasWork(description) ? 'gas' : null;
    const by = partyActor(input.byPartyId);
    const objectiveId = randomUUID();
    await scope.tx.insert(objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Quote made on site',
      propertyId: customer.propertyId,
      requestedByPartyId: customer.customerPartyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `objective.created:${objectiveId}`,
      partyId: customer.customerPartyId,
    });
    const jobId = randomUUID();
    await scope.tx.insert(jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: customer.customerPartyId,
      propertyId: customer.propertyId,
      scope: { summary: 'Work a handyman was shown on site' },
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'enquiry' },
      idempotencyKey: `job.created:${jobId}`,
      jobId,
      partyId: customer.customerPartyId,
    });
    const siteQuoteId = randomUUID();
    await scope.tx.insert(siteQuotes).values({
      id: siteQuoteId,
      businessId: scope.businessId,
      jobId,
      fromJobId: input.fromJobId,
      byPartyId: input.byPartyId,
      description,
      regulated,
    });
    await raiseException(scope, {
      jobId,
      kind: 'held',
      reason: regulated ? `site_quote_${regulated}` : 'site_quote_unpriced',
      context: {},
      key: exceptionKey.siteQuote(siteQuoteId),
      by: SITE_QUOTE,
      at: now,
    });
    await appendEvent(scope, {
      type: 'site_quote.briefed',
      actor: by,
      subjectId: siteQuoteId,
      payload: { jobId },
      idempotencyKey: `site_quote.briefed:${siteQuoteId}`,
      jobId,
    });
    return { jobId, siteQuoteId };
  });
}

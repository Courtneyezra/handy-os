/**
 * SITE QUOTES: HandyCam's New quote. A handyman with a customer of one of his jobs, at a home on
 * record for them, types work they want done. New quote makes a separate new job for that customer and
 * home, saves his words on it as a site note and gives Ben the job on his own price-by-hand card, or on a
 * review card with no price where the note names gas work or asbestos (K6), which Handy never prices.
 * Adding to the job he is on stays Amend job (./found-work).
 *
 * It calls no drafter, agent, engine or price writer: no quote version, queue row, Feed post or
 * message is written, so nothing can be approved, watched, linked or sent. The handyman sees the work
 * and that Ben has it, never a price. The statuses are `filming` (waiting for his words) and `with_ben`.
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
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { JobCommandError, lockJob } from './job-progress';
import { readHandycamEnabled } from './settings';

const { assignments, bookings, jobs, objectives, siteQuotes } = schema;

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
 * New quote for the customer of a job he is booked to this week: a new job at their home with its own
 * record, ready for his recording. The same customer and home asked for again while he has not filmed
 * it gives the same job back, so a double tap leaves one.
 */
export async function openSiteQuote(
  db: Database,
  context: BusinessContext,
  input: { fromJobId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<{ jobId: string; siteQuoteId: string }> {
  return withBusiness(db, context, async (scope) => {
    await principalMay(scope, input.byPartyId);
    if (!(await readHandycamEnabled(scope))) throw new JobCommandError('not_found');
    const customer = await customerJobOf(scope, input.byPartyId, input.fromJobId, now);
    if (!customer) throw new JobCommandError('not_found');
    // Two taps at once wait here for each other, so the second finds the first's job and opens none.
    await scope.tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`site_quote:${scope.businessId}:${input.byPartyId}:${customer.customerPartyId}:${customer.propertyId}`}))`,
    );
    const [waiting] = await scope.tx
      .select({ id: siteQuotes.id, jobId: siteQuotes.jobId })
      .from(siteQuotes)
      .innerJoin(jobs, and(eq(jobs.businessId, siteQuotes.businessId), eq(jobs.id, siteQuotes.jobId)))
      .where(
        and(
          eq(siteQuotes.businessId, scope.businessId),
          eq(siteQuotes.byPartyId, input.byPartyId),
          eq(siteQuotes.status, 'filming'),
          eq(jobs.customerPartyId, customer.customerPartyId),
          eq(jobs.propertyId, customer.propertyId),
        ),
      )
      .orderBy(asc(siteQuotes.createdAt))
      .limit(1);
    if (waiting) return { jobId: waiting.jobId, siteQuoteId: waiting.id };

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
      actor: partyActor(input.byPartyId),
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
      actor: partyActor(input.byPartyId),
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
    });
    await appendEvent(scope, {
      type: 'site_quote.opened',
      actor: partyActor(input.byPartyId),
      subjectId: siteQuoteId,
      payload: { jobId, fromJobId: input.fromJobId },
      idempotencyKey: `site_quote.opened:${siteQuoteId}`,
      jobId,
    });
    return { jobId, siteQuoteId };
  });
}

/** The site quote of a job, when `partyId` made it. */
export async function siteQuoteOf(scope: BusinessScope, jobId: string, partyId?: string) {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select()
    .from(siteQuotes)
    .where(
      and(
        eq(siteQuotes.businessId, scope.businessId),
        eq(siteQuotes.jobId, jobId),
        ...(partyId ? [eq(siteQuotes.byPartyId, partyId)] : []),
      ),
    );
  return row ?? null;
}

/**
 * He sends his words about the work. They are saved on the quote as its site note and Ben has the job on
 * his own price-by-hand card. Nothing else is written: no quote version, no queue row, no Feed post and
 * no message. Sent twice, the second tap finds it with Ben already. A job with no quote being made on
 * site is refused.
 */
export async function reportSiteQuote(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; description: string },
  now: Date = new Date(),
): Promise<{ siteQuoteId: string; status: 'with_ben' }> {
  return withBusiness(db, context, async (scope) => {
    await principalMay(scope, input.byPartyId);
    if (!(await readHandycamEnabled(scope))) throw new JobCommandError('not_found');
    await lockJob(scope, input.jobId);
    const row = await siteQuoteOf(scope, input.jobId, input.byPartyId);
    if (!row) throw new JobCommandError('not_found');
    if (row.status !== 'filming') return { siteQuoteId: row.id, status: 'with_ben' };
    const description = input.description.trim();
    if (!description) throw new JobCommandError('not_found');
    const regulated = namesAsbestos(description) ? 'asbestos' : namesGasWork(description) ? 'gas' : null;
    await scope.tx
      .update(siteQuotes)
      .set({ status: 'with_ben', description, regulated })
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, row.id)));
    await raiseException(scope, {
      jobId: row.jobId,
      kind: 'held',
      reason: regulated ? `site_quote_${regulated}` : 'site_quote_unpriced',
      context: {},
      key: exceptionKey.siteQuote(row.id),
      by: SITE_QUOTE,
      at: now,
    });
    await appendEvent(scope, {
      type: 'site_quote.briefed',
      actor: partyActor(input.byPartyId),
      subjectId: row.id,
      payload: { jobId: input.jobId },
      idempotencyKey: `site_quote.briefed:${row.id}`,
      jobId: input.jobId,
    });
    return { siteQuoteId: row.id, status: 'with_ben' };
  });
}

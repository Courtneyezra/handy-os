/**
 * SITE QUOTES: HandyCam's New quote. A handyman with a customer of one of his jobs, at a home on
 * record for them, describes work they want done and Handy makes it a separate new job with its own
 * first quote. Adding to the job he is on stays Amend job (./found-work).
 *
 * He types what is wanted, and never gives a time, a part or a price. The worker drafts the quote
 * (`site_quote.price`) with the drafter the desk uses (`quoting.drafter`). The draft is held for Ben
 * (`holdPricedSiteQuote`) and never sent: no path sends it to the customer, and the price writer refuses
 * every Send of it. Ben has the job unpriced, on his own card, where gas work or asbestos is named, it is
 * tree work (K9), it still has a question to clarify, the draft is under the price floor or Handy could
 * not price it (Q3). The handyman sees the work and where it stands, never a price. The statuses are
 * `filming` (waiting for his words), `pricing`, `priced` (a draft held for Ben) and `with_ben`.
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
  isUuid,
  partyActor,
  SITE_QUOTE_CUSTOMER_DAYS,
  systemActor,
  type SiteQuoteBenReason,
  type SiteQuoteStatus,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { namesAsbestos, namesGasWork, raiseException, serviceAddressOf, treeWorkMatch } from '@handy-os/desk';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import { holdSiteQuoteDraft, loadQuoteForJob } from '@handy-os/quoting';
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

/** Gas work and asbestos are never priced by Handy; tree work is Ben's to price (K9). */
function neverPricedIn(words: string): 'gas' | 'asbestos' | 'tree_work' | null {
  return namesGasWork(words)
    ? 'gas'
    : namesAsbestos(words)
      ? 'asbestos'
      : treeWorkMatch(words)
        ? 'tree_work'
        : null;
}

/** Ben's card for a quote made on site: he prices it by hand, and nothing has gone to the customer. */
async function raiseSiteQuoteCard(scope: BusinessScope, row: Pick<SiteQuoteRow, 'id' | 'jobId'>, now: Date) {
  return raiseException(scope, {
    jobId: row.jobId,
    kind: 'held',
    reason: 'site_quote_unpriced',
    context: {},
    key: exceptionKey.siteQuote(row.id),
    by: SITE_QUOTE,
    at: now,
  });
}

/** Ben has the quote unpriced and none is sent. Answers their card. */
export async function sendSiteQuoteToBen(
  scope: BusinessScope,
  row: Pick<SiteQuoteRow, 'id' | 'jobId'>,
  reason: SiteQuoteBenReason,
  now: Date,
): Promise<string> {
  await scope.tx
    .update(siteQuotes)
    .set({ status: 'with_ben', benReason: reason })
    .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, row.id)));
  // A draft already written stays a draft nobody sends.
  const drafted = (await loadQuoteForJob(scope, row.jobId))?.current;
  if (drafted) await holdSiteQuoteDraft(scope, drafted.id, now);
  const raised = await raiseSiteQuoteCard(scope, row, now);
  await appendEvent(scope, {
    type: 'site_quote.sent_to_operator',
    actor: SITE_QUOTE,
    subjectId: row.id,
    payload: { jobId: row.jobId, reason },
    idempotencyKey: `site_quote.sent_to_operator:${row.id}:${reason}`,
    jobId: row.jobId,
  });
  return raised.id;
}

/**
 * He sends his words about the work. They become the job's brief and Handy is asked to draft the first
 * quote. Sent twice, the second tap finds it with Handy already. A job that no longer has a quote being
 * made on site is refused.
 */
export async function reportSiteQuote(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; description: string },
  now: Date = new Date(),
): Promise<{ siteQuoteId: string; status: 'pricing' | 'with_ben' }> {
  return withBusiness(db, context, async (scope) => {
    await principalMay(scope, input.byPartyId);
    if (!(await readHandycamEnabled(scope))) throw new JobCommandError('not_found');
    await lockJob(scope, input.jobId);
    const row = await siteQuoteOf(scope, input.jobId, input.byPartyId);
    if (!row) throw new JobCommandError('not_found');
    if (row.status !== 'filming')
      return { siteQuoteId: row.id, status: row.status === 'with_ben' ? 'with_ben' : 'pricing' };
    const description = input.description.trim();
    if (!description) throw new JobCommandError('not_found');
    await scope.tx
      .update(siteQuotes)
      .set({ status: 'pricing', description })
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, row.id)));
    await appendEvent(scope, {
      type: 'site_quote.briefed',
      actor: partyActor(input.byPartyId),
      subjectId: row.id,
      payload: { jobId: input.jobId },
      idempotencyKey: `site_quote.briefed:${row.id}`,
      jobId: input.jobId,
    });
    const hold = neverPricedIn(description);
    if (hold) {
      await sendSiteQuoteToBen(scope, row, hold, now);
      return { siteQuoteId: row.id, status: 'with_ben' };
    }
    await enqueueJob(
      scope,
      { type: 'site_quote.price', payload: { siteQuoteId: row.id }, dedupeKey: `site_quote.price:${row.id}` },
      now,
    );
    return { siteQuoteId: row.id, status: 'pricing' };
  });
}

/** What Handy is to draft, or null when this quote no longer waits for a draft. */
export async function siteQuoteToPrice(
  scope: BusinessScope,
  siteQuoteId: string,
): Promise<{ id: string; jobId: string; description: string } | null> {
  if (!isUuid(siteQuoteId)) return null;
  const [row] = await scope.tx
    .select()
    .from(siteQuotes)
    .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, siteQuoteId)));
  if (row?.status !== 'pricing') return null;
  return { id: row.id, jobId: row.jobId, description: row.description ?? '' };
}

/** Handy drafted a quote it will not hold as priced, or pricing failed: Ben has it unpriced. */
export async function holdSiteQuoteForBen(
  db: Database,
  context: BusinessContext,
  input: { siteQuoteId: string; reason: SiteQuoteBenReason },
  now: Date = new Date(),
): Promise<string | null> {
  return withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(siteQuotes)
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, input.siteQuoteId)));
    if (row?.status !== 'pricing') return null;
    return sendSiteQuoteToBen(scope, row, input.reason, now);
  });
}

/**
 * Handy drafted the quote: the draft stays a draft nobody sends, and Ben has it on his card. Nothing is
 * sent. A draft under the price floor is not held as priced: false, and Ben has it unpriced.
 */
export async function holdPricedSiteQuote(
  db: Database,
  context: BusinessContext,
  input: { siteQuoteId: string },
  now: Date = new Date(),
): Promise<boolean> {
  return withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(siteQuotes)
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, input.siteQuoteId)));
    if (row?.status !== 'pricing') return false;
    const drafted = (await loadQuoteForJob(scope, row.jobId))?.current;
    if (!drafted || !['draft', 'revision'].includes(drafted.status)) return false;
    if ((drafted.pricing as { marginCheckPassed?: boolean }).marginCheckPassed === false) return false;
    await holdSiteQuoteDraft(scope, drafted.id, now);
    await scope.tx
      .update(siteQuotes)
      .set({ status: 'priced' satisfies SiteQuoteStatus })
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, row.id)));
    await raiseSiteQuoteCard(scope, row, now);
    await appendEvent(scope, {
      type: 'site_quote.priced',
      actor: SITE_QUOTE,
      subjectId: row.id,
      payload: { jobId: row.jobId, quoteVersionId: drafted.id },
      idempotencyKey: `site_quote.priced:${row.id}`,
      jobId: row.jobId,
    });
    return true;
  });
}

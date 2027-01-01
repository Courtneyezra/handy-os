/**
 * SITE QUOTES: HandyCam's New quote. A handyman with a customer of one of his jobs, at a home on
 * record for them, films work they want done and Handy makes it a separate new job with its own first
 * quote. Adding to the job he is on stays Amend job (./found-work).
 *
 * He films it, saying what is wanted, with words and photos if he likes, and never gives a time, a
 * part or a price. The worker reads the recording (`site_quote.price`), drafts the quote with the drafter
 * the desk uses (`quoting.drafter`) and the price writer stores and sends it on its own quote link
 * through the one gate. Ben gets it, with no quote sent, only where gas work or asbestos is named, it
 * is tree work (K9), it still has a question to clarify or the price writer holds it (Q3). The
 * handyman sees the work and where it stands, never a price.
 *
 * Once it is paid, `handyman.site_quote_owner` decides who is offered the job: `first_offer`, the
 * quoting handyman first for `SITE_QUOTE_FIRST_OFFER_MINUTES` and then every eligible handyman as for
 * any paid job; `as_usual`, everyone at once. The window is read from the record, never a clock of its own
 * (`firstOfferHolder`).
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
  isUuid,
  partyActor,
  SITE_QUOTE_CUSTOMER_DAYS,
  SITE_QUOTE_FIRST_OFFER_MINUTES,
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
import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { requireMedia } from './found-work';
import { JobCommandError, lockJob } from './job-progress';
import { readHandycamEnabled, readSiteQuoteOwner } from './settings';

const { assignments, bookings, jobClaims, jobs, objectives, siteQuotes } = schema;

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
      owner: await readSiteQuoteOwner(scope),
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
 * Whether the handyman may file a recording on this job as its quoting handyman: the job is his site
 * quote, he has not sent his recording yet and nobody leads it. Only this, besides leading a job.
 */
export async function filesSiteQuote(scope: BusinessScope, jobId: string, partyId: string): Promise<boolean> {
  const row = await siteQuoteOf(scope, jobId, partyId);
  return row?.status === 'filming';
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

/** Ben has the quote and none is sent. Answers their card. */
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
  // A draft already written stays with Ben: the ordinary quote watch sends any draft it finds.
  const drafted = (await loadQuoteForJob(scope, row.jobId))?.current;
  if (drafted)
    await holdSiteQuoteDraft(
      scope,
      drafted.id,
      reason === 'gas' || reason === 'asbestos' ? reason : null,
      now,
    );
  const raised = await raiseException(scope, {
    jobId: row.jobId,
    kind: 'held',
    reason: 'site_quote_unpriced',
    context: {},
    key: exceptionKey.siteQuote(row.id),
    by: SITE_QUOTE,
    at: now,
  });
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
 * He sends the recording, his words and photos. They become the job's brief and Handy is asked to
 * price the first quote. Sent twice, the second tap finds it with Handy already.
 */
export async function reportSiteQuote(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    videoId: string;
    description?: string;
    photoIds?: readonly string[];
  },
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
    const photoIds = [...new Set(input.photoIds ?? [])];
    await requireMedia(scope, input.jobId, 'extra_work_video', [input.videoId]);
    await requireMedia(scope, input.jobId, 'extra_work_photo', photoIds);
    const description = input.description?.trim() ?? '';
    await scope.tx
      .update(siteQuotes)
      .set({ status: 'pricing', description, videoId: input.videoId, photoIds })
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

export interface SiteQuoteToPrice {
  id: string;
  jobId: string;
  description: string;
  video: { documentId: string; storageKey: string } | null;
  videoWords: string | null;
  photos: Array<{ documentId: string; storageKey: string }>;
}

/** What Handy is to price, or null when this quote no longer waits for a price. */
export async function siteQuoteToPrice(
  scope: BusinessScope,
  siteQuoteId: string,
): Promise<SiteQuoteToPrice | null> {
  if (!isUuid(siteQuoteId)) return null;
  const [row] = await scope.tx
    .select()
    .from(siteQuotes)
    .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, siteQuoteId)));
  if (row?.status !== 'pricing') return null;
  const ids = [...(row.videoId ? [row.videoId] : []), ...row.photoIds];
  const stored = ids.length
    ? await scope.tx
        .select({ documentId: schema.documents.id, storageKey: schema.documents.storageKey })
        .from(schema.documents)
        .where(
          and(
            eq(schema.documents.businessId, scope.businessId),
            inArray(schema.documents.id, ids),
            isNull(schema.documents.erasedAt),
          ),
        )
    : [];
  return {
    id: row.id,
    jobId: row.jobId,
    description: row.description ?? '',
    video: stored.find((doc) => doc.documentId === row.videoId) ?? null,
    videoWords: row.videoWords,
    photos: stored.filter((doc) => row.photoIds.includes(doc.documentId)),
  };
}

/**
 * Keep what Handy heard and saw on the video with the quote. Where it names gas work, asbestos or tree
 * work, Ben has it now. The card's id, or null.
 */
export async function recordSiteVideoWords(
  db: Database,
  context: BusinessContext,
  input: { siteQuoteId: string; words: string },
  now: Date = new Date(),
): Promise<string | null> {
  return withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(siteQuotes)
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, input.siteQuoteId)));
    if (row?.status !== 'pricing' || row.videoWords !== null) return null;
    await scope.tx
      .update(siteQuotes)
      .set({ videoWords: input.words })
      .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.id, row.id)));
    await appendEvent(scope, {
      type: 'site_quote.video_read',
      actor: SITE_QUOTE,
      subjectId: row.id,
      payload: { jobId: row.jobId },
      idempotencyKey: `site_quote.video_read:${row.id}`,
      jobId: row.jobId,
    });
    // Asbestos counts where the video only shows it too: work beside it can disturb it.
    const said = input.words.split(/\bShown:/)[0] ?? '';
    const hold = namesAsbestos(input.words) ? 'asbestos' : neverPricedIn(`${row.description ?? ''}\n${said}`);
    return hold ? sendSiteQuoteToBen(scope, row, hold, now) : null;
  });
}

/** Handy read gas work or asbestos in a photo, or drafted a quote it will not send: Ben has it. */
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

/** Handy priced the quote and the price writer approved it: its link goes to the customer next, not yet. */
export async function markSiteQuotePriced(
  db: Database,
  context: BusinessContext,
  input: { siteQuoteId: string; quoteVersionId: string },
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .update(siteQuotes)
      .set({ status: 'priced' satisfies SiteQuoteStatus })
      .where(
        and(
          eq(siteQuotes.businessId, scope.businessId),
          eq(siteQuotes.id, input.siteQuoteId),
          eq(siteQuotes.status, 'pricing'),
        ),
      )
      .returning({ id: siteQuotes.id, jobId: siteQuotes.jobId });
    if (!row) return;
    await appendEvent(scope, {
      type: 'site_quote.priced',
      actor: SITE_QUOTE,
      subjectId: row.id,
      payload: { jobId: row.jobId, quoteVersionId: input.quoteVersionId },
      idempotencyKey: `site_quote.priced:${row.id}`,
      jobId: row.jobId,
    });
  });
}

/** The link to the job's first quote reached the customer: the only point at which a site quote is sent. */
export async function markSiteQuoteSent(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; quoteVersionId: string },
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .update(siteQuotes)
      .set({ status: 'sent' satisfies SiteQuoteStatus })
      .where(
        and(
          eq(siteQuotes.businessId, scope.businessId),
          eq(siteQuotes.jobId, input.jobId),
          eq(siteQuotes.status, 'priced'),
        ),
      )
      .returning({ id: siteQuotes.id, jobId: siteQuotes.jobId });
    if (!row) return;
    await appendEvent(scope, {
      type: 'site_quote.sent',
      actor: SITE_QUOTE,
      subjectId: row.id,
      payload: { jobId: row.jobId, quoteVersionId: input.quoteVersionId },
      idempotencyKey: `site_quote.sent:${row.id}`,
      jobId: row.jobId,
    });
  });
}

/** Whether the job is up for claim right now: a claim of it is open. */
export async function jobIsUpForClaim(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: jobClaims.id })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        eq(jobClaims.status, 'open'),
      ),
    )
    .limit(1);
  return !!open;
}

/**
 * The quoting handyman while his first offer stands: the job's owner is `first_offer`, it is paid and
 * up to claim, and less than `SITE_QUOTE_FIRST_OFFER_MINUTES` have passed since it first went up.
 * Null on any other job, with `as_usual`, once the window has closed and where a lead holds the job.
 */
export async function firstOfferHolder(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<{ partyId: string; endsAt: Date } | null> {
  const row = await siteQuoteOf(scope, jobId);
  if (row?.owner !== 'first_offer') return null;
  const claims = await scope.tx
    .select({ openedAt: jobClaims.openedAt, status: jobClaims.status })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        isNotNull(jobClaims.openedAt),
        lte(jobClaims.openedAt, now),
      ),
    )
    .orderBy(asc(jobClaims.openedAt));
  // Offered only while the job is still up for claim: taken, dropped or cancelled, nobody is offered it.
  const first = claims[0];
  if (!first?.openedAt || !claims.some((claim) => claim.status === 'open')) return null;
  const endsAt = new Date(first.openedAt.getTime() + SITE_QUOTE_FIRST_OFFER_MINUTES * 60_000);
  return now < endsAt ? { partyId: row.byPartyId, endsAt } : null;
}

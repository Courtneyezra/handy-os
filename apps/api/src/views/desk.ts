/**
 * The desk's reads: the exceptions queue and the list of open jobs.
 *
 * The queue is made of sources, one per reason a job can need a person. The core tables give two:
 * a job the offer chain ran out on, and a customer's payment that needs a person: one that arrived
 * for a checkout that no longer stood, held unallocated for a refund decision, or one that booked a
 * quote version a later one has since replaced, for the difference to be settled with the customer.
 * A quote outside its guardrails and a held item are the pricing and desk lanes'; each hands `createApp` a source when it exists, and the queue ranks whatever it
 * is given. Nothing here decides anything: it reads what already needs deciding.
 */
import type { DeskJobsView, ExceptionItem, ExceptionsView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { loadJobs, OPEN_STAGES } from './jobs';
import { loadOfferTrails } from './offers';

const { assignments, checkouts, jobs, parties, quoteVersions } = schema;

/** One reason a job can need a person, read for one business. */
export type ExceptionSource = (scope: BusinessScope, now: Date) => Promise<ExceptionItem[]>;

/** A live lead on the job named by the outer query. */
const liveLead = (scope: BusinessScope) =>
  scope.tx
    .select({ one: sql`1` })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, jobs.businessId),
        eq(assignments.jobId, jobs.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );

/**
 * Jobs that went to the operator because the offer chain ran out, and that nobody holds yet. A job
 * still being offered round is not here: it needs no decision.
 */
export const unassignedJobs: ExceptionSource = async (scope) => {
  const waiting = await scope.tx
    .select({ jobId: jobs.id, since: jobs.escalatedToOperatorAt })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        isNotNull(jobs.escalatedToOperatorAt),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
        notExists(liveLead(scope)),
      ),
    );
  const jobIds = waiting.map((row) => row.jobId);
  const records = await loadJobs(scope, jobIds);
  const trails = await loadOfferTrails(scope, jobIds);

  const items: ExceptionItem[] = [];
  for (const { jobId, since } of waiting) {
    const record = records.get(jobId);
    if (!record || !since) continue;
    const trail = trails.get(jobId) ?? [];
    items.push({
      id: `unassigned:${jobId}`,
      kind: 'unassigned',
      job: record.card,
      customerName: record.customerName,
      since: since.toISOString(),
      reason: trail.length ? 'offers_ran_out' : 'nobody_to_offer',
      offers: trail,
    });
  }
  return items;
};

/**
 * Customer payments that need a person. `unallocated_payment`: money that books nothing, because the
 * checkout it was for had been replaced, had outlived its price lock or its quote version, or the
 * job was already paid for; someone decides on a refund. `paid_version_replaced`: money that booked
 * the version the customer paid for, which a later version has since replaced; the booking keeps
 * the price paid, and someone settles the difference with the customer.
 */
export const paymentsToSettle: ExceptionSource = async (scope) => {
  const rows = await scope.tx
    .select({
      checkoutId: checkouts.id,
      jobId: checkouts.jobId,
      unallocatedAt: checkouts.unallocatedAt,
      paidAt: checkouts.paidAt,
      versionStatus: quoteVersions.status,
    })
    .from(checkouts)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, checkouts.businessId), eq(quoteVersions.id, checkouts.quoteVersionId)),
    )
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        or(
          isNotNull(checkouts.unallocatedAt),
          and(eq(checkouts.status, 'paid'), eq(quoteVersions.status, 'superseded')),
        ),
      ),
    );
  const records = await loadJobs(
    scope,
    rows.map((row) => row.jobId),
  );

  const items: ExceptionItem[] = [];
  for (const { checkoutId, jobId, unallocatedAt, paidAt } of rows) {
    const record = records.get(jobId);
    const since = unallocatedAt ?? paidAt;
    if (!record || !since) continue;
    items.push({
      id: `held:${checkoutId}`,
      kind: 'held',
      job: record.card,
      customerName: record.customerName,
      since: since.toISOString(),
      reason: unallocatedAt ? 'unallocated_payment' : 'paid_version_replaced',
    });
  }
  return items;
};

/** What the core tables can say needs a person. The lanes add theirs through `createApp`. */
export const CORE_EXCEPTION_SOURCES: readonly ExceptionSource[] = [unassignedJobs, paymentsToSettle];

/**
 * The exceptions queue, ranked: whatever has waited longest is first, whichever kind it is. Two
 * items that started waiting at the same moment keep a stable order, by id.
 */
export async function exceptionsQueue(
  scope: BusinessScope,
  now: Date,
  sources: readonly ExceptionSource[] = CORE_EXCEPTION_SOURCES,
): Promise<ExceptionsView> {
  const items: ExceptionItem[] = [];
  for (const source of sources) items.push(...(await source(scope, now)));
  items.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  return { items };
}

/** How many jobs the desk's list carries at most. It is a list to look through, not a report. */
const DESK_JOBS_LIMIT = 200;

/** Every open job in the business, newest first, with who holds it. */
export async function deskJobs(scope: BusinessScope): Promise<DeskJobsView> {
  const open = await scope.tx
    .select({ jobId: jobs.id })
    .from(jobs)
    .where(
      and(eq(jobs.businessId, scope.businessId), isNull(jobs.closedAt), inArray(jobs.stage, OPEN_STAGES)),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(DESK_JOBS_LIMIT);
  const jobIds = open.map((row) => row.jobId);
  if (!jobIds.length) return { jobs: [] };
  const records = await loadJobs(scope, jobIds);

  const leads = await scope.tx
    .select({ jobId: assignments.jobId, name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, jobIds),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const leadOf = new Map(leads.map((row) => [row.jobId, row.name]));

  return {
    jobs: jobIds.flatMap((jobId) => {
      const record = records.get(jobId);
      return record
        ? [{ ...record.card, customerName: record.customerName, leadName: leadOf.get(jobId) ?? null }]
        : [];
    }),
  };
}

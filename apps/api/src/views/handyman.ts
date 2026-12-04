/**
 * The handyman's list: the jobs one handyman holds, read from his assignments. New work reaches him
 * on the Feed (customer picks), so `offers` is always empty.
 *
 * A read only. Approving a requote of his job is `approveOrEditQuote`; this list only says which
 * jobs have a draft waiting.
 */
import type { AssignedJobCard, HandymanWorkView, JobStage } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { serviceAddressOf } from '@handy-os/desk';
import { signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import {
  loadCurrentQuoteVersions,
  listHeldQuoteVersions,
  quoteLinkWasSent,
  loadPricingSettings,
} from '@handy-os/quoting';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';
import { loadJobs, OPEN_STAGES } from './jobs';
import { heldExtraVisits } from '@handy-os/scheduling';
import { jobPays } from '../job-money';
import { payOf } from './quotes';

const { assignments, bookings, documents, jobs } = schema;

/**
 * Which of the jobs he holds have a draft quote waiting for him to check, read for one business.
 * `jobsWithDraftQuotes` is the source `createApp` uses. A test can hand a different one.
 */
export type DraftQuoteSource = (
  scope: BusinessScope,
  partyId: string,
  jobIds: readonly string[],
) => Promise<ReadonlySet<string>>;

export const NO_DRAFT_QUOTES: DraftQuoteSource = async () => new Set();

/**
 * Which list a job he holds is on, by its stage. Before it is quoted, it is on his list only while a
 * draft quote waits for him to check.
 */
const LIST_OF: Partial<Record<JobStage, 'toApprove' | 'quoted' | 'booked' | 'completed'>> = {
  enquiry: 'toApprove',
  scoping: 'toApprove',
  chat_scoping: 'toApprove',
  quoted: 'quoted',
  accepted: 'booked',
  scheduled: 'booked',
  in_progress: 'booked',
  verifying: 'booked',
  done: 'completed',
  closed: 'completed',
};

export async function handymanWork(
  scope: BusinessScope,
  partyId: string,
  draftQuotes: DraftQuoteSource,
  photos: ObjectStore | null = null,
  requestUrl: string | null = null,
): Promise<HandymanWorkView> {
  const held = await scope.tx
    .select({ jobId: assignments.jobId, assignedAt: assignments.assignedAt })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
        inArray(jobs.stage, [...OPEN_STAGES, 'done', 'closed']),
      ),
    )
    .orderBy(asc(assignments.assignedAt));

  const records = await loadJobs(
    scope,
    held.map((a) => a.jobId),
  );
  const jobIds = [...records.keys()];
  const pictureRows = jobIds.length
    ? await scope.tx
        .select({
          id: documents.id,
          jobId: documents.jobId,
          kind: documents.kind,
          storageKey: documents.storageKey,
          durability: documents.durability,
        })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.jobId, jobIds),
            eq(documents.kind, 'customer_photo'),
          ),
        )
        .orderBy(asc(documents.createdAt))
    : [];
  const thumbnails = new Map<string, string>();
  for (const picture of pictureRows) {
    if (!picture.jobId || thumbnails.has(picture.jobId)) continue;
    const signed = photos ? await signDocumentRead(photos, picture) : null;
    if (signed) thumbnails.set(picture.jobId, requestUrl ? absoluteObjectUrl(requestUrl, signed) : signed);
  }
  for (const [jobId, record] of records) {
    record.card.thumbnailUrl = thumbnails.get(jobId) ?? null;
  }
  const unquoted = held
    .map((a) => a.jobId)
    .filter((jobId) => {
      const stage = records.get(jobId)?.card.stage;
      return stage !== undefined && LIST_OF[stage] === 'toApprove';
    });
  const preBooking = held
    .map((assignment) => assignment.jobId)
    .filter((jobId) => {
      const stage = records.get(jobId)?.card.stage;
      return stage !== undefined && ['enquiry', 'scoping', 'chat_scoping', 'quoted'].includes(stage);
    });
  const drafted = unquoted.length ? await draftQuotes(scope, partyId, unquoted) : new Set<string>();

  const { settings } = drafted.size ? await loadPricingSettings(scope) : { settings: null };
  const versions = await loadCurrentQuoteVersions(scope, preBooking);
  const heldJobs = new Set((await listHeldQuoteVersions(scope)).map((version) => version.jobId));
  const sentVersions = new Set<string>();
  for (const jobId of preBooking) {
    const version = versions.get(jobId);
    if (version?.status === 'approved' && (await quoteLinkWasSent(scope, version.id)))
      sentVersions.add(version.id);
  }
  const view: HandymanWorkView = {
    offers: [],
    toApprove: [],
    quoted: [],
    booked: [],
    verifying: [],
    completed: [],
    withDesk: [],
  };
  // Customer picks: a job reaches him on the Feed (claims and offers), never as an offer here.
  const pay = await jobPays(
    scope,
    partyId,
    held.map((assignment) => assignment.jobId),
  );
  const confirmed = held.length
    ? await scope.tx
        .select({ jobId: bookings.jobId, day: bookings.firstDay, days: bookings.days, slot: bookings.slot })
        .from(bookings)
        .where(
          and(
            eq(bookings.businessId, scope.businessId),
            eq(bookings.contractorPartyId, partyId),
            eq(bookings.status, 'confirmed'),
            inArray(
              bookings.jobId,
              held.map((assignment) => assignment.jobId),
            ),
          ),
        )
    : [];
  const bookingByJob = new Map(confirmed.map((booking) => [booking.jobId, booking]));
  const later = await heldExtraVisits(scope, partyId);
  for (const assignment of held) {
    const record = records.get(assignment.jobId);
    let list: 'toApprove' | 'quoted' | 'booked' | 'completed' | 'withDesk' | undefined =
      record && LIST_OF[record.card.stage];
    if (!record || !list) continue;
    const version = versions.get(assignment.jobId);
    let quoteAttention: AssignedJobCard['quoteAttention'];
    if (preBooking.includes(assignment.jobId)) {
      if (heldJobs.has(assignment.jobId)) {
        list = 'withDesk';
        quoteAttention = 'held';
      } else if (version?.status === 'approved') {
        list = sentVersions.has(version.id) ? 'quoted' : 'withDesk';
        if (list === 'withDesk') quoteAttention = 'approved_not_sent';
      } else if (list === 'toApprove' && !drafted.has(assignment.jobId)) continue;
    }
    // A draft waiting for him: how many lines it has and what it would pay him, for his home card.
    const draft = list === 'toApprove' && version?.status === 'draft' && settings ? version : null;
    const card: AssignedJobCard = {
      ...record.card,
      customerName: record.customerName,
      ...(quoteAttention ? { quoteAttention } : {}),
      ...(draft
        ? {
            quoteDraft: {
              lineCount: draft.lines.length,
              payPence: payOf(draft, settings!.handymanLabourSharePercent),
            },
          }
        : {}),
      assignedAt: assignment.assignedAt.toISOString(),
      pay: pay.get(assignment.jobId),
      ...(later.some((visit) => visit.jobId === assignment.jobId)
        ? {
            extraVisits: later
              .filter((visit) => visit.jobId === assignment.jobId)
              .map(({ days, slot }) => ({ days, slot })),
          }
        : {}),
      ...(bookingByJob.has(assignment.jobId)
        ? {
            bookingDay: bookingByJob.get(assignment.jobId)!.day,
            bookingDays: bookingByJob.get(assignment.jobId)!.days,
            bookingSlot: bookingByJob.get(assignment.jobId)!.slot,
          }
        : {}),
    };
    // Paid before the address (23 Nov 2026): he is not confirmed to go until she gives it.
    if (list === 'booked' && !(await serviceAddressOf(scope, assignment.jobId))) card.awaitingAddress = true;
    if (record.card.stage === 'verifying') view.verifying!.push(card);
    else view[list]!.push(card);
  }
  return view;
}

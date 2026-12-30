/**
 * The handyman's list: the jobs one handyman holds, read from his assignments. New work reaches him
 * on the Feed (customer picks), so `offers` is always empty.
 *
 * A read only. He does not price or approve a quote: Handy's AI or Ben does, so a job still to be
 * priced is listed as waiting.
 */
import type { AssignedJobCard, HandymanWorkView, JobStage } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  packerSettings,
  readHandBackMinutes,
  signDocumentRead,
  type ObjectStore,
} from '@handy-os/orchestration';
import { loadCurrentQuoteVersions, listHeldQuoteVersions, quoteLinkWasSent } from '@handy-os/quoting';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';
import { agreedDates } from './agreed-work';
import { handymanVisitCards } from './home-visits';
import { loadJobs, OPEN_STAGES } from './jobs';
import { heldExtraVisits } from '@handy-os/scheduling';
import { jobPays } from '../job-money';

const { assignments, bookings, documents, jobs } = schema;

/**
 * Which list a job he holds is on, by its stage. Before it is quoted, it is on his list only once
 * there is a quote for it.
 */
const LIST_OF: Partial<Record<JobStage, 'unquoted' | 'quoted' | 'booked' | 'completed'>> = {
  enquiry: 'unquoted',
  scoping: 'unquoted',
  chat_scoping: 'unquoted',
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
  photos: ObjectStore | null = null,
  requestUrl: string | null = null,
  now: Date = new Date(),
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
  const agreed = await agreedDates(scope, jobIds);
  const preBooking = held
    .map((assignment) => assignment.jobId)
    .filter((jobId) => {
      const stage = records.get(jobId)?.card.stage;
      return stage !== undefined && ['enquiry', 'scoping', 'chat_scoping', 'quoted'].includes(stage);
    });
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
    quoted: [],
    booked: [],
    verifying: [],
    completed: [],
    withDesk: [],
    visits: await handymanVisitCards(scope, partyId, now),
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
    let list: 'unquoted' | 'quoted' | 'booked' | 'completed' | 'withDesk' | undefined =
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
      } else if (list === 'unquoted' && version?.status === 'draft') {
        list = 'withDesk';
        quoteAttention = 'pricing';
      }
    }
    if (list === 'unquoted') continue;
    const card: AssignedJobCard = {
      ...record.card,
      customerName: record.customerName,
      ...(quoteAttention ? { quoteAttention } : {}),
      assignedAt: assignment.assignedAt.toISOString(),
      pay: pay.get(assignment.jobId),
      ...(agreed.has(assignment.jobId) ? { agreedOn: agreed.get(assignment.jobId) } : {}),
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
    if (record.card.stage === 'verifying') view.verifying!.push(card);
    else view[list]!.push(card);
  }
  const packer = await packerSettings(scope);
  if (packer)
    view.jobGuide = {
      strategy: packer.strategy,
      headStartMinutes: packer.headStartMinutes,
      handBackMinutes: await readHandBackMinutes(scope),
      lateHandback: packer.lateHandback,
    };
  return view;
}

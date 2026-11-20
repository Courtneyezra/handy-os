/**
 * The handyman's list: what is in front of one handyman, read from offers and assignments.
 *
 * A read only. Answering an offer is the matching lane's command. Approving the quote is
 * `approveOrEditQuote`; this list only says which jobs have a draft waiting.
 */
import type { AssignedJobCard, HandymanWorkView, JobStage, OfferCard } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { offerClockAt, offerPickDays, signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import {
  loadCurrentQuoteVersions,
  listHeldQuoteVersions,
  quoteLinkWasSent,
  loadPricingSettings,
  onSiteMinutes,
} from '@handy-os/quoting';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';
import { loadJobs, OPEN_STAGES } from './jobs';
import { loadJobBooking } from '@handy-os/scheduling';
import { loadPaidCheckout } from '@handy-os/money';
import { payAmounts, jobPays } from '../job-money';
import { payOf } from './quotes';

const { assignments, bookings, documents, jobs, offers } = schema;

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

const milesOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const reasons = (
  raw: unknown,
): Pick<OfferCard, 'skills' | 'distanceMiles' | 'distanceFromDistrict' | 'outsideRadiusMiles'> => {
  const bag = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const skills = Array.isArray(bag.skills)
    ? bag.skills.filter((s): s is string => typeof s === 'string')
    : [];
  const outside = milesOf(bag.outsideRadiusMiles);
  return {
    skills,
    distanceMiles: milesOf(bag.distanceMiles),
    distanceFromDistrict: bag.distanceFromDistrict === true,
    outsideRadiusMiles: outside && outside > 0 ? outside : null,
  };
};

/** The offer was put in front of him: its `offer.made` event. */
async function pickDaysOf(scope: BusinessScope, jobId: string, now: Date) {
  const { urgency, through, days } = await offerPickDays(scope, jobId, now);
  return { urgency, through, days };
}

const madeEvent = sql`exists (select 1 from ${schema.events} where ${schema.events.businessId} = ${offers.businessId}
  and ${schema.events.subjectId} = ${offers.id} and ${schema.events.type} = 'offer.made')`;

export async function handymanWork(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  draftQuotes: DraftQuoteSource,
  photos: ObjectStore | null = null,
  requestUrl: string | null = null,
): Promise<HandymanWorkView> {
  const open = await scope.tx
    .select({
      offerId: offers.id,
      jobId: offers.jobId,
      offeredAt: offers.offeredAt,
      expiresAt: offers.expiresAt,
      reasons: offers.reasons,
      awaitingDays: offers.awaitingDays,
    })
    .from(offers)
    .innerJoin(jobs, and(eq(jobs.businessId, offers.businessId), eq(jobs.id, offers.jobId)))
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.contractorPartyId, partyId),
        isNull(offers.response),
        // A hold from before 18 Nov 2026 was never sent: it is not his to see.
        or(eq(offers.awaitingDays, false), madeEvent),
        gt(offers.expiresAt, now),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
      ),
    )
    .orderBy(asc(offers.expiresAt));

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

  const records = await loadJobs(scope, [...open.map((o) => o.jobId), ...held.map((a) => a.jobId)]);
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

  const { settings } = open.length || drafted.size ? await loadPricingSettings(scope) : { settings: null };
  const versions = await loadCurrentQuoteVersions(scope, [
    ...open.map((offer) => offer.jobId),
    ...preBooking,
  ]);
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
  for (const offer of open) {
    const record = records.get(offer.jobId);
    if (!record) continue;
    const version = versions.get(offer.jobId);
    const booked = (await loadJobBooking(scope, offer.jobId))?.status === 'confirmed';
    const gift = booked ? (await loadPaidCheckout(scope, offer.jobId))?.welcomeGift : null;
    const payPence = booked
      ? payAmounts(version, [], gift).approvedPayPence
      : version && settings
        ? payOf(version, settings.handymanLabourSharePercent)
        : null;
    if (payPence === null) continue;
    view.offers.push({
      offerId: offer.offerId,
      job: record.card,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      ...offerClockAt(offer, now),
      clockAt: now.toISOString(),
      ...reasons(offer.reasons),
      payPence,
      payMinutes: version
        ? onSiteMinutes(version.lines.filter((line) => line.status !== 'declined')) + (gift?.minutes ?? 0) ||
          null
        : null,
      materialsBackPence: null,
      // He has opened no working days: he accepts by picking his, inside the customer's window.
      ...(offer.awaitingDays && !booked ? { pickDays: await pickDaysOf(scope, offer.jobId, now) } : {}),
    });
  }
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
  return view;
}

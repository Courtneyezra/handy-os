/**
 * The handyman's list: what is in front of one handyman, read from offers and assignments.
 *
 * A read only. Answering an offer and approving a quote are the matching and pricing lanes'
 * commands; nothing here changes a row.
 */
import type { AssignedJobCard, HandymanWorkView, JobStage, OfferCard } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { loadJobs, OPEN_STAGES } from './jobs';

const { assignments, jobs, offers } = schema;

/**
 * Which list a job he holds is on, by its stage. Before it is quoted, the quote is his to check;
 * the pricing lane will narrow that to the jobs that have a draft waiting for him.
 */
const LIST_OF: Partial<Record<JobStage, 'toApprove' | 'quoted' | 'booked'>> = {
  enquiry: 'toApprove',
  scoping: 'toApprove',
  quoted: 'quoted',
  accepted: 'booked',
  scheduled: 'booked',
  in_progress: 'booked',
  verifying: 'booked',
};

const reasons = (raw: unknown): Pick<OfferCard, 'skills' | 'distanceMiles'> => {
  const bag = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const skills = Array.isArray(bag.skills)
    ? bag.skills.filter((s): s is string => typeof s === 'string')
    : [];
  const miles = bag.distanceMiles;
  return {
    skills,
    distanceMiles: typeof miles === 'number' && Number.isFinite(miles) && miles >= 0 ? miles : null,
  };
};

export async function handymanWork(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<HandymanWorkView> {
  const open = await scope.tx
    .select({
      offerId: offers.id,
      jobId: offers.jobId,
      offeredAt: offers.offeredAt,
      expiresAt: offers.expiresAt,
      reasons: offers.reasons,
    })
    .from(offers)
    .innerJoin(jobs, and(eq(jobs.businessId, offers.businessId), eq(jobs.id, offers.jobId)))
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.contractorPartyId, partyId),
        isNull(offers.response),
        gt(offers.expiresAt, now),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
      ),
    )
    .orderBy(asc(offers.expiresAt));

  const held = await scope.tx
    .select({ jobId: assignments.jobId, assignedAt: assignments.assignedAt })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
      ),
    )
    .orderBy(asc(assignments.assignedAt));

  const records = await loadJobs(scope, [...open.map((o) => o.jobId), ...held.map((a) => a.jobId)]);

  const view: HandymanWorkView = { offers: [], toApprove: [], quoted: [], booked: [] };
  for (const offer of open) {
    const record = records.get(offer.jobId);
    if (!record) continue;
    view.offers.push({
      offerId: offer.offerId,
      job: record.card,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      ...reasons(offer.reasons),
    });
  }
  for (const assignment of held) {
    const record = records.get(assignment.jobId);
    const list = record && LIST_OF[record.card.stage];
    if (!record || !list) continue;
    const card: AssignedJobCard = {
      ...record.card,
      customerName: record.customerName,
      assignedAt: assignment.assignedAt.toISOString(),
    };
    view[list].push(card);
  }
  return view;
}

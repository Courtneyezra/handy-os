/**
 * The handyman's list: what is in front of one handyman, read from offers and assignments.
 *
 * A read only. Answering an offer is the matching lane's command. Approving the quote is
 * `approveOrEditQuote`; this list only says which jobs have a draft waiting.
 */
import type { AssignedJobCard, HandymanWorkView, JobStage, OfferCard } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { handymanPayPence, vatWithin } from '@handy-os/domain';
import { offerClockAt } from '@handy-os/orchestration';
import { loadPricingSettings, loadQuoteForJob, type QuoteVersionView } from '@handy-os/quoting';
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { loadJobs, OPEN_STAGES } from './jobs';

const { assignments, jobs, offers } = schema;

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
const LIST_OF: Partial<Record<JobStage, 'toApprove' | 'quoted' | 'booked'>> = {
  enquiry: 'toApprove',
  scoping: 'toApprove',
  quoted: 'quoted',
  accepted: 'booked',
  scheduled: 'booked',
  in_progress: 'booked',
  verifying: 'booked',
};

/**
 * His labour pay, and the cost of the materials he would buy back. Null when this job has no quote
 * yet. The customer's price is not in either figure.
 */
function offerPay(
  version: QuoteVersionView,
  sharePercent: number,
): { payPence: number; materialsBackPence: number } | null {
  const labourPence = version.lines.reduce((sum, line) => sum + line.labourPence, 0);
  const vatPence = version.lines.reduce((sum, line) => sum + vatWithin(line.labourPence, line.vatRateBps), 0);
  const materialsBackPence = version.lines.reduce(
    (sum, line) =>
      sum +
      line.materials.reduce(
        (materials, material) => materials + material.unitCostPence * material.quantity,
        0,
      ),
    0,
  );
  try {
    return {
      payPence: handymanPayPence({ labourPence, vatPence, sharePercent, receiptCostPence: 0 }),
      materialsBackPence,
    };
  } catch {
    return null;
  }
}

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
  draftQuotes: DraftQuoteSource,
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
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
        isNull(jobs.closedAt),
        inArray(jobs.stage, OPEN_STAGES),
      ),
    )
    .orderBy(asc(assignments.assignedAt));

  const records = await loadJobs(scope, [...open.map((o) => o.jobId), ...held.map((a) => a.jobId)]);
  const unquoted = held
    .map((a) => a.jobId)
    .filter((jobId) => {
      const stage = records.get(jobId)?.card.stage;
      return stage !== undefined && LIST_OF[stage] === 'toApprove';
    });
  const drafted = unquoted.length ? await draftQuotes(scope, partyId, unquoted) : new Set<string>();

  const { settings } = open.length ? await loadPricingSettings(scope) : { settings: null };
  const view: HandymanWorkView = { offers: [], toApprove: [], quoted: [], booked: [] };
  for (const offer of open) {
    const record = records.get(offer.jobId);
    if (!record) continue;
    const quote = await loadQuoteForJob(scope, offer.jobId);
    const money =
      quote?.current && settings ? offerPay(quote.current, settings.handymanLabourSharePercent) : null;
    view.offers.push({
      offerId: offer.offerId,
      job: record.card,
      offeredAt: offer.offeredAt.toISOString(),
      expiresAt: offer.expiresAt.toISOString(),
      ...offerClockAt(offer.expiresAt, now),
      clockAt: now.toISOString(),
      ...reasons(offer.reasons),
      payPence: money?.payPence ?? null,
      materialsBackPence: money?.materialsBackPence ?? null,
    });
  }
  for (const assignment of held) {
    const record = records.get(assignment.jobId);
    const list = record && LIST_OF[record.card.stage];
    if (!record || !list || (list === 'toApprove' && !drafted.has(assignment.jobId))) continue;
    const card: AssignedJobCard = {
      ...record.card,
      customerName: record.customerName,
      assignedAt: assignment.assignedAt.toISOString(),
    };
    view[list].push(card);
  }
  return view;
}

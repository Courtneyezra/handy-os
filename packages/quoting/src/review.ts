/**
 * The check before a big or complex price goes (the founder's ruling 159, `reviewReasons` in
 * @handy-os/domain): what a draft is read for, whether a job's price is waiting, and which jobs
 * carry the keep-an-eye badge. Nothing here writes; the hold, a change and the release are the
 * price writer's (`approveForPicks`, `reviseHeldPrice`, `releaseHeldPrice`).
 */
import type { KeepAnEyeReason } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { caseFileOfJob, type CaseFile } from '@handy-os/desk';
import { reviewReasons, type ReviewReason } from '@handy-os/domain';
import { SLOT_CAPACITY_MIN } from '@handy-os/scheduling';
import { and, eq, inArray, or } from 'drizzle-orm';
import { instantFastTrackPrice } from './picks';
import { loadReviewLinePence } from './quote-agent-settings';
import { onSiteMinutes, type QuoteVersionView } from './quotes';

const { caseFiles, jobs, quotes, quoteVersions } = schema;

/** What a version keeps of its check, under `pricing.review`. */
export interface QuoteReview {
  reasons: ReviewReason[];
  heldAt: string;
  /** Set once a person has passed the price; the system may then approve and send it. */
  releasedAt?: string;
  releasedBy?: string;
}

export const reviewOf = (pricing: unknown): QuoteReview | null =>
  (pricing as { review?: QuoteReview } | null)?.review ?? null;

/** A draft held for its check that nobody has passed yet. */
export const awaitsRelease = (version: { status: string; pricing: unknown }): boolean => {
  const review = reviewOf(version.pricing);
  return version.status === 'draft' && !!review && !review.releasedAt;
};

/** Why this version's price is checked before it goes, read from the job as it stands now. */
export async function quoteReviewReasons(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<ReviewReason[]> {
  const [job] = await scope.tx
    .select({ scope: jobs.scope })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)));
  const asked = (job?.scope as { lines?: unknown } | undefined)?.lines;
  const conversation = await caseFileOfJob(scope, version.jobId);
  const lines = version.lines.filter((line) => line.status !== 'declined');
  return reviewReasons({
    pricePence: (await instantFastTrackPrice(scope, version)).totalPence,
    moneyLinePence: await loadReviewLinePence(scope),
    lines,
    onSiteMinutes: onSiteMinutes(lines),
    dayMinutes: SLOT_CAPACITY_MIN.full_day,
    surveyNeeded: (version.pricing as { surveyNeeded?: unknown }).surveyNeeded === true,
    separateJobs: Array.isArray(asked) ? asked.length : 0,
    customerWords: (conversation?.file.turns ?? [])
      .filter((turn) => turn.direction === 'inbound')
      .map((turn) => turn.body),
  });
}

/** Whether the job's price is waiting for its check: nothing of it is offered or sent meanwhile. */
export async function jobAwaitsReview(scope: BusinessScope, jobId: string): Promise<boolean> {
  const drafts = await scope.tx
    .select({ status: quoteVersions.status, pricing: quoteVersions.pricing })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'draft'),
      ),
    );
  return drafts.some(awaitsRelease);
}

/** When a person passed the job's standing price, or null: the picks clocks run from then. */
export async function reviewReleasedAt(scope: BusinessScope, jobId: string): Promise<Date | null> {
  const standing = await scope.tx
    .select({ pricing: quoteVersions.pricing })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        inArray(quoteVersions.status, ['draft', 'approved']),
      ),
    );
  const released = standing.flatMap((version) => reviewOf(version.pricing)?.releasedAt ?? [])[0];
  return released ? new Date(released) : null;
}

const BUSINESS_PROPERTIES: ReadonlySet<string> = new Set(['managing_agent', 'business_premises']);

/**
 * Which of these jobs a person should keep an eye on, and why (ruling 159). Big and complex are
 * read from the job's current price. Commercial is the desk's reading of this job's place (a
 * managing agent or business premises), or a company the customer named in any conversation, so a
 * private landlord counts only by naming one. A job with no reason has no entry.
 */
export async function keepAnEyeOf(
  scope: BusinessScope,
  asked: readonly { jobId: string; customerPartyId: string }[],
  versions: ReadonlyMap<string, QuoteVersionView>,
): Promise<Map<string, KeepAnEyeReason[]>> {
  const out = new Map<string, KeepAnEyeReason[]>();
  if (!asked.length) return out;
  const conversations = await scope.tx
    .select({ jobId: caseFiles.jobId, partyId: caseFiles.partyId, record: caseFiles.record })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        or(
          inArray(
            caseFiles.jobId,
            asked.map((job) => job.jobId),
          ),
          inArray(
            caseFiles.partyId,
            asked.map((job) => job.customerPartyId),
          ),
        ),
      ),
    );
  const businessPlaces = new Set<string>();
  const companies = new Set<string>();
  for (const conversation of conversations) {
    const file = conversation.record as unknown as Pick<CaseFile, 'context' | 'parties'>;
    const place = file.context?.reading?.property.value;
    if (conversation.jobId && place && BUSINESS_PROPERTIES.has(place)) businessPlaces.add(conversation.jobId);
    // Erasure strips a record, so neither block is certain to be there.
    if (file.parties?.some((party) => party.companyName?.trim())) companies.add(conversation.partyId);
  }
  for (const { jobId, customerPartyId } of asked) {
    const version = versions.get(jobId);
    const priced = version
      ? (reviewOf(version.pricing)?.reasons ?? (await quoteReviewReasons(scope, version)))
      : [];
    const reasons: KeepAnEyeReason[] = [];
    if (priced.includes('over_money_line')) reasons.push('big');
    if (priced.some((reason) => reason !== 'over_money_line')) reasons.push('complex');
    if (businessPlaces.has(jobId) || companies.has(customerPartyId)) reasons.push('commercial');
    if (reasons.length) out.set(jobId, reasons);
  }
  return out;
}

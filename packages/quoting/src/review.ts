/**
 * The check before a big or complex price goes (the founder's ruling 159, `reviewReasons` in
 * @handy-os/domain): what a draft is read for, whether a job's price is waiting, and which jobs
 * carry the keep-an-eye badge. Nothing here writes; the hold, a change and a pass are the price
 * writer's (`approveForPicks`, `reviseHeldPrice`, `releaseHeldPrice`, `passUnheldPrice`).
 */
import { QUOTE_REVIEW_REASONS, type KeepAnEyeReason } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { caseFileOfJob, type CaseFile } from '@handy-os/desk';
import { reviewReasons, type ReviewReason } from '@handy-os/domain';
import { liveTenanciesOf, repairLandlordStands } from '@handy-os/identity';
import { SLOT_CAPACITY_MIN } from '@handy-os/scheduling';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { instantFastTrackPrice } from './picks';
import { quoteAsPicked } from './price-writer';
import { loadReviewLinePence } from './quote-agent-settings';
import { longestPickMinutes, type QuoteVersionView } from './quotes';

const { caseFiles, jobs, properties, quotes, quoteVersions } = schema;

/** What a version keeps of its check, under `pricing.review`. */
export interface QuoteReview {
  reasons: ReviewReason[];
  /** When the check was recorded: at the hold, or at the Send that passed a draft never held. */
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

/** What a version is judged on, beside what it carries itself. */
interface ReviewFacts {
  pricePence: number;
  moneyLinePence: number;
  /** The job's scope, whose lines are the separate jobs asked for. */
  jobScope: unknown;
  /** The turns of the job's newest conversation. */
  turns: CaseFile['turns'];
  /** `atTenantsHome` of the job. */
  tenantHome?: boolean;
}

/**
 * Whether the job's customer rents the place it is at: a home they live in now, or an address not yet
 * told apart from it (none on the job, or only the home's postcode). On a tenant's repair, whether
 * the tenant no longer rents the home from the landlord who would pay.
 */
async function atTenantsHome(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
      propertyId: jobs.propertyId,
      postcode: properties.postcode,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return false;
  if (job.tenantPartyId) return !(await repairLandlordStands(scope, jobId));
  const tenancies = await liveTenanciesOf(scope, job.customerPartyId);
  return tenancies.some(
    (tenancy) =>
      !job.propertyId || tenancy.propertyId === job.propertyId || tenancy.postcode === job.postcode,
  );
}

function judge(version: QuoteVersionView, { jobScope, turns, ...price }: ReviewFacts): ReviewReason[] {
  const asked = (jobScope as { lines?: unknown } | null | undefined)?.lines;
  const lines = version.lines.filter((line) => line.status !== 'declined');
  return reviewReasons({
    ...price,
    lines,
    onSiteMinutes: longestPickMinutes(lines, version.alternatives),
    dayMinutes: SLOT_CAPACITY_MIN.full_day,
    surveyNeeded: (version.pricing as { surveyNeeded?: unknown }).surveyNeeded === true,
    separateJobs: Array.isArray(asked) ? asked.length : 0,
    customerWords: turns.filter((turn) => turn.direction === 'inbound').map((turn) => turn.body),
  });
}

/**
 * The version as it stands, with each open either-or option kept in turn, and with every dearer
 * option kept together: what the customer may still keep.
 */
async function picksOf(scope: BusinessScope, version: QuoteVersionView): Promise<QuoteVersionView[]> {
  const picks = [version];
  const dearer: string[] = [];
  for (const option of version.alternatives) {
    const counted = version.lines.find((line) => line.eitherOr === option.eitherOr);
    if (!counted || option.status === 'declined') continue;
    const pick = (await quoteAsPicked(scope, version, [counted.lineKey]))!;
    picks.push(pick);
    if (pick.totalPence > version.totalPence) dearer.push(counted.lineKey);
  }
  if (dearer.length > 1) picks.push((await quoteAsPicked(scope, version, dearer))!);
  return picks;
}

/** Every reason any pick of the version gives, each pick judged at the price `priceOf` reads. */
async function reasonsOfPicks(
  scope: BusinessScope,
  version: QuoteVersionView,
  facts: Omit<ReviewFacts, 'pricePence'>,
  priceOf: (pick: QuoteVersionView) => Promise<number>,
): Promise<ReviewReason[]> {
  const found = new Set<ReviewReason>();
  for (const pick of await picksOf(scope, version))
    for (const reason of judge(pick, { ...facts, pricePence: await priceOf(pick) })) found.add(reason);
  return QUOTE_REVIEW_REASONS.filter((reason) => found.has(reason));
}

/**
 * Why this version's price is checked before it goes, read from the job as it stands now, whichever
 * either-or option the customer keeps. Never the operator's own manual price: they set it, so it is
 * bookable at once.
 */
export async function quoteReviewReasons(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<ReviewReason[]> {
  if ((version.pricing as { manualPreviewKey?: unknown }).manualPreviewKey) return [];
  const [job] = await scope.tx
    .select({ scope: jobs.scope })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)));
  const conversation = await caseFileOfJob(scope, version.jobId);
  const facts = {
    moneyLinePence: await loadReviewLinePence(scope),
    jobScope: job?.scope,
    turns: conversation?.file.turns ?? [],
    tenantHome: await atTenantsHome(scope, version.jobId),
  };
  return reasonsOfPicks(
    scope,
    version,
    facts,
    async (pick) => (await instantFastTrackPrice(scope, pick)).totalPence,
  );
}

/**
 * Why Handy's price for extra work found on site is the operator's to check: every quote's check,
 * read from the extra's own lines and the handyman's words for it.
 */
export async function foundWorkReviewReasons(
  scope: BusinessScope,
  version: QuoteVersionView,
  addedLineKeys: readonly string[],
  words: string,
): Promise<ReviewReason[]> {
  const lines = version.lines.filter((line) => addedLineKeys.includes(line.lineKey));
  return reviewReasons({
    pricePence: lines.reduce((sum, line) => sum + line.linePence, 0),
    moneyLinePence: await loadReviewLinePence(scope),
    lines,
    onSiteMinutes: longestPickMinutes(lines, []),
    dayMinutes: SLOT_CAPACITY_MIN.full_day,
    surveyNeeded: (version.pricing as { surveyNeeded?: unknown }).surveyNeeded === true,
    separateJobs: lines.length,
    customerWords: [words],
    tenantHome: await atTenantsHome(scope, version.jobId),
  });
}

/** The most the customer would pay booking the price now, whichever either-or option they keep. */
export async function dearestPickPence(scope: BusinessScope, version: QuoteVersionView): Promise<number> {
  const prices: number[] = [];
  for (const pick of await picksOf(scope, version))
    prices.push((await instantFastTrackPrice(scope, pick)).totalPence);
  return Math.max(...prices);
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

/** Every landlord counts, naming a company or not: the founder's later answer on ruling 159. */
const COMMERCIAL_PLACES: ReadonlySet<string> = new Set(['landlord', 'managing_agent', 'business_premises']);

/**
 * Which of these jobs a person should keep an eye on, and why (ruling 159). Big and complex are
 * read from the job's current price. Commercial is the desk's reading of this job's place (a
 * landlord, a managing agent or business premises), or a company the customer named in any
 * conversation. A job with no reason has no entry.
 */
export async function keepAnEyeOf(
  scope: BusinessScope,
  asked: readonly { jobId: string; customerPartyId: string }[],
  versions: ReadonlyMap<string, QuoteVersionView>,
): Promise<Map<string, KeepAnEyeReason[]>> {
  const out = new Map<string, KeepAnEyeReason[]>();
  if (!asked.length) return out;
  // Read for all the jobs together: the desk asks about its whole list at once.
  const jobIds = asked.map((job) => job.jobId);
  const moneyLinePence = await loadReviewLinePence(scope);
  const scopes = new Map(
    (
      await scope.tx
        .select({ id: jobs.id, scope: jobs.scope })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)))
    ).map((job) => [job.id, job.scope]),
  );
  // Erasure strips a record, so no part of one is certain to be there.
  const onJobs = await scope.tx
    .select({
      jobId: caseFiles.jobId,
      place: sql<string | null>`${caseFiles.record} #>> '{context,reading,property,value}'`,
      turns: sql<CaseFile['turns'] | null>`${caseFiles.record} -> 'turns'`,
    })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.jobId, jobIds)))
    // Newest first, as `caseFileOfJob` picks a job's conversation.
    .orderBy(desc(caseFiles.isOpen), desc(caseFiles.openedAt), desc(caseFiles.createdAt));
  const turnsOf = new Map<string, CaseFile['turns']>();
  const commercialPlaces = new Set<string>();
  for (const conversation of onJobs) {
    const jobId = conversation.jobId!;
    if (!turnsOf.has(jobId)) turnsOf.set(jobId, conversation.turns ?? []);
    if (conversation.place && COMMERCIAL_PLACES.has(conversation.place)) commercialPlaces.add(jobId);
  }
  const ofCustomers = await scope.tx
    .select({
      partyId: caseFiles.partyId,
      parties: sql<CaseFile['parties'] | null>`${caseFiles.record} -> 'parties'`,
    })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        inArray(
          caseFiles.partyId,
          asked.map((job) => job.customerPartyId),
        ),
      ),
    );
  const companies = new Set(
    ofCustomers
      .filter((conversation) => conversation.parties?.some((party) => party.companyName?.trim()))
      .map((conversation) => conversation.partyId),
  );
  for (const { jobId, customerPartyId } of asked) {
    const version = versions.get(jobId);
    // A held price keeps the verdict it was held on. Any other is judged on its own totals: one that
    // the booking fees took over the line was held.
    const priced = version
      ? (reviewOf(version.pricing)?.reasons ??
        (await reasonsOfPicks(
          scope,
          version,
          { moneyLinePence, jobScope: scopes.get(jobId), turns: turnsOf.get(jobId) ?? [] },
          async (pick) => pick.totalPence,
        )))
      : [];
    const reasons: KeepAnEyeReason[] = [];
    if (priced.includes('over_money_line')) reasons.push('big');
    if (priced.some((reason) => !['over_money_line', 'tenant_home', 'restarted'].includes(reason)))
      reasons.push('complex');
    if (commercialPlaces.has(jobId) || companies.has(customerPartyId) || priced.includes('tenant_home'))
      reasons.push('commercial');
    if (reasons.length) out.set(jobId, reasons);
  }
  return out;
}

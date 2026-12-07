/**
 * What a quote page may say in the customer's own words and from the business's own finished jobs:
 * the deadline they gave, that they have been served before, and how much work the business has
 * finished in the job's postcode district. Words and facts only. Nothing here reads or moves a price,
 * and each part is left out unless the record supports it.
 */
import { LOCAL_PROOF_MIN_JOBS, type QuotePageView } from '@handy-os/contracts';
import { ERASED_WORDS } from '@handy-os/compliance';
import { schema, type BusinessScope } from '@handy-os/db';
import { URGENT_TIMEFRAME_LABEL, WIDENED_TIMEFRAME_LABEL } from '@handy-os/desk';
import { postcodeDistrict } from '@handy-os/domain';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

const { feedPosts, jobs, properties } = schema;

/** The stages a job reaches once its work is finished. */
const FINISHED = ['done', 'closed'] as const;

/** Labels the system wrote or left behind: not words the customer said, so never quoted back as theirs. */
const NOT_THEIR_WORDS: readonly string[] = [
  URGENT_TIMEFRAME_LABEL,
  ...Object.values(WIDENED_TIMEFRAME_LABEL),
  ERASED_WORDS,
];

/** Round down to a step of five, so the page claims "10+" only when ten or more are on record. */
export const localProofCount = (finished: number): number | null =>
  finished < LOCAL_PROOF_MIN_JOBS ? null : finished - (finished % 5);

export async function contextOnPage(
  scope: BusinessScope,
  standing: { jobId: string; customerPartyId: string },
): Promise<Pick<QuotePageView, 'context'>> {
  const mine = eq(jobs.businessId, scope.businessId);
  const [job] = await scope.tx
    .select({ timeframe: jobs.customerTimeframe, tenant: jobs.tenantPartyId, postcode: properties.postcode })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(mine, eq(jobs.id, standing.jobId)));
  if (!job) return {};

  const timeframe = job.timeframe;
  // On a tenant's repair the words are the tenant's, not the landlord's who reads this page.
  const deadline =
    !job.tenant &&
    timeframe &&
    timeframe.urgency &&
    timeframe.urgency !== 'flexible' &&
    !NOT_THEIR_WORDS.includes(timeframe.label)
      ? { label: timeframe.label, urgency: timeframe.urgency, byDate: timeframe.byDate }
      : null;

  const [earlier] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        mine,
        eq(jobs.customerPartyId, standing.customerPartyId),
        ne(jobs.id, standing.jobId),
        inArray(jobs.stage, [...FINISHED]),
      ),
    )
    .limit(1);

  const district = job.postcode ? postcodeDistrict(job.postcode) : null;
  let proof: number | null = null;
  if (district) {
    // The outward half is the postcode without its inward code; stored postcodes may or may not
    // carry the space. A POSIX class, because the sql template reads `\s` as a plain `s`.
    const [done] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(jobs)
      .innerJoin(
        properties,
        and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
      )
      .where(
        and(
          mine,
          inArray(jobs.stage, [...FINISHED]),
          sql`regexp_replace(upper(${properties.postcode}), '[[:space:]]*[0-9][A-Z]{2}$', '') = ${district}`,
        ),
      );
    // Finished jobs brought in from the old records have a post but no job here.
    const [past] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(feedPosts)
      .where(
        and(
          eq(feedPosts.businessId, scope.businessId),
          eq(feedPosts.kind, 'past'),
          eq(feedPosts.district, district),
          isNull(feedPosts.redactedAt),
        ),
      );
    proof = localProofCount((done?.n ?? 0) + (past?.n ?? 0));
  }

  const context = {
    ...(deadline ? { deadline } : {}),
    ...(earlier ? { returning: true as const } : {}),
    ...(district && proof !== null ? { localProof: { district, jobs: proof } } : {}),
  };
  return Object.keys(context).length ? { context } : {};
}

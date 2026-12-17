/**
 * Jobs nobody could take: where to recruit (HAO-876, Part 1, "recruit"). A job counts while its
 * price stands unsent because no approved handyman covers it (`nobody_fits`, `readUnsentQuotes`),
 * once for each sub-category it asks and in its postcode district. A line with no sub-category
 * counts under its category. Names and addresses are never read, only the district.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { postcodeDistrict } from '@handy-os/domain';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { readUnsentQuotes } from './unsent-quotes';

const { jobs, properties, quotes, quoteVersions } = schema;

/** The newest standing drafts read: the count is of the jobs waiting now. */
const DRAFTS_READ = 300;

export interface NobodyCouldTakeRow {
  subCategory: string;
  /** A postcode district such as NG5, or `unplaced` for a job with no postcode. */
  area: string;
  jobs: number;
  /** The jobs counted, so a count can be opened. */
  jobIds: string[];
}

export async function jobsNobodyCouldTake(scope: BusinessScope, now: Date): Promise<NobodyCouldTakeRow[]> {
  const drafts = await scope.tx
    .select({ id: quoteVersions.id, jobId: quotes.jobId, postcode: properties.postcode })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.status, 'draft'),
        isNull(jobs.closedAt),
      ),
    )
    .orderBy(desc(quoteVersions.createdAt))
    .limit(DRAFTS_READ);
  if (!drafts.length) return [];
  const standing = await readUnsentQuotes(
    scope,
    drafts.map((draft) => draft.id),
    now,
  );
  const counts = new Map<string, NobodyCouldTakeRow>();
  const seenJobs = new Set<string>();
  for (const draft of drafts) {
    const entry = standing.get(draft.id);
    if (entry?.state !== 'nobody_fits' || seenJobs.has(draft.jobId)) continue;
    seenJobs.add(draft.jobId);
    const area = (draft.postcode && postcodeDistrict(draft.postcode)) || 'unplaced';
    const subs = new Set(
      entry.version.lines.flatMap((line) =>
        line.subcategories?.length ? line.subcategories : [line.category],
      ),
    );
    for (const subCategory of subs) {
      const key = `${subCategory}\u0000${area}`;
      const row = counts.get(key) ?? { subCategory, area, jobs: 0, jobIds: [] };
      row.jobs += 1;
      row.jobIds.push(draft.jobId);
      counts.set(key, row);
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.jobs - a.jobs || a.subCategory.localeCompare(b.subCategory) || a.area.localeCompare(b.area),
  );
}

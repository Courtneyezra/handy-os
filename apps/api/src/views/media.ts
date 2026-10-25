/**
 * What the customer has shown of a job: the photos and videos she sent, by when each was recorded.
 *
 * A quote priced before any of them arrived was priced from her description alone. The handyman's
 * quote, her quote page and the founder's week each read that from here, and decide nothing else.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';

const { documents } = schema;

/** The documents that are the customer's own pictures of the job. */
export const CUSTOMER_MEDIA_KINDS = ['customer_photo', 'customer_video'] as const;

/** When each of the customer's photos and videos of these jobs was recorded, by job. */
export async function customerMediaTimes(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, Date[]>> {
  const out = new Map<string, Date[]>();
  if (!jobIds.length) return out;
  const rows = await scope.tx
    .select({ jobId: documents.jobId, createdAt: documents.createdAt })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(documents.jobId, [...jobIds]),
        inArray(documents.kind, [...CUSTOMER_MEDIA_KINDS]),
      ),
    );
  for (const row of rows) {
    if (!row.jobId) continue;
    out.set(row.jobId, [...(out.get(row.jobId) ?? []), row.createdAt]);
  }
  return out;
}

/**
 * Whether a quote approved at `approvedAt` was priced without any photo or video, and whether one
 * has arrived since. A quote not yet approved is judged as of now: every one recorded counts.
 */
export async function mediaAtQuote(
  scope: BusinessScope,
  jobId: string,
  approvedAt: Date | null,
): Promise<{ withoutMedia: boolean; mediaSince: boolean }> {
  const times = (await customerMediaTimes(scope, [jobId])).get(jobId) ?? [];
  const before = approvedAt ? times.filter((at) => at <= approvedAt) : times;
  return { withoutMedia: before.length === 0, mediaSince: before.length < times.length };
}

/**
 * What the customer has shown of a job: the photos and videos she sent, by when each was recorded.
 *
 * A quote priced before any of them arrived was priced from her description alone. The handyman's
 * quote, her quote page and the founder's week each read that from here, and decide nothing else.
 */
import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { repairLandlordStands } from '@handy-os/identity';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

const { documents, extraWork, jobs } = schema;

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

/** One of the customer's own photos or videos of a job, as her quote page lists it. */
export interface CustomerMediaFile {
  documentId: string;
  media: 'photo' | 'video';
  storageKey: string;
  durability: string;
}

/**
 * The photos and videos the customer herself sent of this job, oldest first: only her own (on a
 * tenant's repair the tenant's, shown to the landlord who still lets them the home), only this job's, never an erased one, and only once the bytes are in the store. With a
 * `documentId`, that one file, or nothing when it is not one of them.
 */
export async function customerMediaOfJob(
  scope: BusinessScope,
  job: { jobId: string },
  documentId?: string,
): Promise<CustomerMediaFile[]> {
  if (!(await repairLandlordStands(scope, job.jobId))) return [];
  const rows = await scope.tx
    .select({
      documentId: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
    })
    .from(documents)
    .innerJoin(jobs, and(eq(jobs.businessId, documents.businessId), eq(jobs.id, documents.jobId)))
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, job.jobId),
        eq(documents.partyId, jobContactPartyId),
        inArray(documents.kind, [...CUSTOMER_MEDIA_KINDS]),
        eq(documents.durability, 'stored'),
        isNull(documents.erasedAt),
        ...(documentId ? [eq(documents.id, documentId)] : []),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  return rows.map((row) => ({
    documentId: row.documentId,
    media: row.kind === 'customer_video' ? 'video' : 'photo',
    storageKey: row.storageKey,
    durability: row.durability,
  }));
}

/**
 * The handyman's videos of extra work on this job that the customer may watch: only of a change they
 * have been asked about or have answered, never one still being priced, and never an erased one.
 */
export async function extraWorkVideosOfJob(
  scope: BusinessScope,
  jobId: string,
  documentId?: string,
): Promise<{ documentId: string; storageKey: string; durability: string }[]> {
  return scope.tx
    .select({ documentId: documents.id, storageKey: documents.storageKey, durability: documents.durability })
    .from(extraWork)
    .innerJoin(
      documents,
      and(eq(documents.businessId, extraWork.businessId), eq(documents.id, extraWork.videoId)),
    )
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        inArray(extraWork.status, ['proposed', 'accepted', 'declined']),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'extra_work_video'),
        isNull(documents.erasedAt),
        ...(documentId ? [eq(documents.id, documentId)] : []),
      ),
    );
}

/**
 * The handyman's photos of extra work on this job that the customer may see: only of a change they
 * have been asked about or have answered, never of one still being priced, and never an erased one.
 * A voice note is in no list here: it is never played to a customer.
 */
export async function extraWorkPhotosOfJob(
  scope: BusinessScope,
  jobId: string,
  documentId?: string,
): Promise<{ documentId: string; storageKey: string; durability: string }[]> {
  const finds = await scope.tx
    .select({ photoIds: extraWork.photoIds })
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        inArray(extraWork.status, ['proposed', 'accepted', 'declined']),
      ),
    );
  const ids = [...new Set(finds.flatMap((find) => find.photoIds))].filter(
    (id) => !documentId || id === documentId,
  );
  if (!ids.length) return [];
  return scope.tx
    .select({ documentId: documents.id, storageKey: documents.storageKey, durability: documents.durability })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'extra_work_photo'),
        isNull(documents.erasedAt),
        inArray(documents.id, ids),
      ),
    );
}

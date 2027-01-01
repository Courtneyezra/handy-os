/**
 * A phone file for a job. The assignee asks for an upload URL, PUTs the bytes there, then confirms.
 *
 * The document row is created at the ask and says `local_only`: the bytes are not in yet. The URL
 * is bound to the declared type, size and sha256. Confirm asks the store for the object's size
 * first, reads it back only once that is within the kind's limit, checks it is the file that was
 * named, and, when this store is the durable one, flips the row to `stored`. The same file (same
 * job, kind, task and sha256) is one row. Asking again for a `stored` row answers with that stored
 * document and no upload URL, so a retry of the same file succeeds without a second upload.
 *
 * This is the one way a job file is written: the API never takes the bytes, they go to the signed URL.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  FOUND_WORK_VIDEO_MAX_BYTES,
  FOUND_WORK_VOICE_MAX_BYTES,
  isUuid,
  partyActor,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { and, eq, isNull } from 'drizzle-orm';
import { JobCommandError } from './job-progress';
import { filesSiteQuote, siteQuoteOf } from './site-quote';
import { documentStorageKey } from './storage';

const { assignments, documents, jobCompletions, jobs, tasks } = schema;

const PHOTO_TYPE = /^image\/(jpeg|png|webp|gif)$/;
const RECEIPT_TYPE = /^image\/[a-z0-9.+-]+$/;
const VIDEO_TYPE = /^video\/(mp4|quicktime|webm|3gpp)$/;
const VOICE_TYPE = /^audio\/(mp4|x-m4a|aac|mpeg|ogg|webm|wav|x-wav)$/;
const SHA256 = /^[a-f0-9]{64}$/;
const PHOTO_MAX = 8 * 1024 * 1024;
const RECEIPT_MAX = 15_000_000;

export type JobFileKind =
  | 'before'
  | 'after'
  | 'receipt'
  | 'signature'
  | 'price_photo'
  | 'extra_work_photo'
  | 'extra_work_video'
  | 'extra_work_voice';

export interface PreparedJobFile extends SignedUpload {
  documentId: string;
}

export interface StoredJobFile {
  documentId: string;
  durability: 'stored' | 'local_only';
  url: string | null;
}

/**
 * The caller leads this job and may file on it. Throws `not_found` otherwise, before any file is
 * read, so someone who does not hold the job learns nothing about it.
 */
export async function requireJobFileLead(
  db: Database,
  context: BusinessContext,
  jobId: string,
  partyId: string,
  /** The route files capture media, so the handyman quoting the job on site passes too. */
  capture = false,
): Promise<void> {
  if (!isUuid(jobId)) throw new JobCommandError('not_found');
  await withBusiness(db, context, async (scope) => {
    await assertLead(scope, partyId, jobId, capture ? null : 'receipt');
  });
}

export async function prepareJobFile(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    kind: JobFileKind;
    taskId: string | null;
    contentType: string;
    byteLength: number;
    sha256: string;
  },
  store: ObjectStore,
): Promise<PreparedJobFile | StoredJobFile> {
  const contentType = input.contentType.toLowerCase();
  const sha256 = input.sha256.toLowerCase();
  checkFile(input.kind, contentType, input.byteLength, sha256, input.taskId);
  const storageKey = documentStorageKey({
    businessId: context.businessId,
    jobId: input.jobId,
    kind: input.kind,
    taskId: input.taskId,
    sha256,
  });
  return withBusiness(db, context, async (scope) => {
    await assertLead(scope, input.byPartyId, input.jobId, input.kind);
    // A receipt or a price photo backs a quote's material, so it may come before the job is booked.
    if (input.kind !== 'receipt' && input.kind !== 'price_photo') await assertBooked(scope, input.jobId);
    if (input.taskId) await assertTask(scope, input.jobId, input.taskId);
    const [existing] = await scope.tx
      .select({
        id: documents.id,
        kind: documents.kind,
        jobId: documents.jobId,
        durability: documents.durability,
      })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
    const documentId = existing?.id ?? randomUUID();
    if (existing) {
      if (existing.kind !== input.kind || existing.jobId !== input.jobId)
        throw new JobCommandError('invalid');
      if (existing.durability === 'stored')
        return { documentId, durability: 'stored', url: await store.signRead(storageKey) };
    } else {
      await scope.tx.insert(documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind: input.kind,
        storageKey,
        durability: 'local_only',
        contentHash: sha256,
        retentionClass: 'job_record',
        jobId: input.jobId,
        taskId: input.taskId,
        partyId: input.byPartyId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: partyActor(input.byPartyId),
        subjectId: documentId,
        payload: { kind: input.kind },
        idempotencyKey: `document.recorded:${storageKey}`,
        jobId: input.jobId,
      });
    }
    const signed = await store.signUpload({
      storageKey,
      contentType,
      byteLength: input.byteLength,
      sha256,
    });
    return { documentId, ...signed };
  });
}

/**
 * The object is in the store. Flips the row to `stored` only when the store itself is durable. The
 * object is checked between two transactions, so no transaction waits on the store.
 */
export async function confirmJobFile(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; documentId: string },
  store: ObjectStore,
): Promise<StoredJobFile> {
  if (!isUuid(input.documentId)) throw new JobCommandError('not_found');
  const row = await withBusiness(db, context, async (scope) => {
    await assertLead(scope, input.byPartyId, input.jobId, null);
    const [found] = await scope.tx
      .select({
        id: documents.id,
        kind: documents.kind,
        jobId: documents.jobId,
        storageKey: documents.storageKey,
        contentHash: documents.contentHash,
        durability: documents.durability,
      })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
    if (!found || found.jobId !== input.jobId) throw new JobCommandError('not_found');
    await assertLead(scope, input.byPartyId, input.jobId, found.kind);
    return found;
  });
  if (!isJobFileKind(row.kind)) throw new JobCommandError('invalid');
  if (!row.contentHash) throw new JobCommandError('not_uploaded');
  const head = await store.head(row.storageKey);
  if (!head) throw new JobCommandError('not_uploaded');
  checkFile(row.kind, head.contentType, head.byteLength, row.contentHash, null);
  const object = await store.get(row.storageKey);
  if (!object || object.bytes.byteLength !== head.byteLength) throw new JobCommandError('not_uploaded');
  const hash = createHash('sha256').update(object.bytes).digest('hex');
  if (hash !== row.contentHash) throw new JobCommandError('not_uploaded');
  return withBusiness(db, context, async (scope) => {
    await assertLead(scope, input.byPartyId, input.jobId, row.kind);
    let durability = row.durability;
    if (store.durability === 'stored' && row.durability !== 'stored') {
      const [flipped] = await scope.tx
        .update(documents)
        .set({ durability: 'stored' })
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.id, row.id),
            eq(documents.durability, 'local_only'),
          ),
        )
        .returning({ id: documents.id });
      if (flipped) {
        await appendEvent(scope, {
          type: 'document.stored',
          actor: partyActor(input.byPartyId),
          subjectId: row.id,
          payload: { durability: 'stored' },
          idempotencyKey: `document.stored:${row.id}`,
          jobId: input.jobId,
        });
      }
      durability = 'stored';
    }
    if (row.kind === 'before' || row.kind === 'after') await recheckCompletion(scope, input.jobId, row.id);
    return { documentId: row.id, durability, url: await store.signRead(row.storageKey) };
  });
}

/** A signed-off job whose completion check failed is checked again when one of its photos arrives. */
async function recheckCompletion(scope: BusinessScope, jobId: string, documentId: string) {
  const [completion] = await scope.tx
    .select({ status: jobCompletions.validationStatus, signedAt: jobCompletions.customerSignedAt })
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, jobId)));
  if (completion?.status !== 'failed' || !completion.signedAt) return;
  await enqueueJob(scope, {
    type: 'invoice.present',
    payload: { jobId },
    dedupeKey: `invoice.present:completion_recheck:${documentId}`,
  });
}

function isJobFileKind(kind: string): kind is JobFileKind {
  return (
    kind === 'before' ||
    kind === 'after' ||
    kind === 'receipt' ||
    kind === 'signature' ||
    kind === 'price_photo' ||
    kind === 'extra_work_photo' ||
    kind === 'extra_work_video' ||
    kind === 'extra_work_voice'
  );
}

function checkFile(
  kind: JobFileKind,
  contentType: string,
  byteLength: number,
  sha256: string,
  taskId: string | null,
): void {
  if (!Number.isInteger(byteLength) || byteLength <= 0) throw new JobCommandError('invalid');
  if (!SHA256.test(sha256)) throw new JobCommandError('invalid');
  const receipt = kind === 'receipt' || kind === 'price_photo';
  const video = kind === 'extra_work_video';
  const voice = kind === 'extra_work_voice';
  const type = video ? VIDEO_TYPE : voice ? VOICE_TYPE : receipt ? RECEIPT_TYPE : PHOTO_TYPE;
  if (!type.test(contentType)) throw new JobCommandError('invalid');
  const max = video
    ? FOUND_WORK_VIDEO_MAX_BYTES
    : voice
      ? FOUND_WORK_VOICE_MAX_BYTES
      : receipt
        ? RECEIPT_MAX
        : PHOTO_MAX;
  if (byteLength > max) throw new JobCommandError('too_large');
  // A photo or video of extra work is of work that has no task yet.
  if (receipt || video || voice || kind === 'signature' || kind === 'extra_work_photo') {
    if (taskId) throw new JobCommandError('invalid');
  } else if (taskId && !isUuid(taskId)) {
    throw new JobCommandError('invalid');
  }
}

/** The two kinds the handyman quoting a job on site may file before anyone leads it: his recording and photos. */
const CAPTURE_KINDS: readonly string[] = ['extra_work_video', 'extra_work_photo'];

/**
 * `kind` null: a file whose kind is checked once it is read, so only capture media may follow. Besides its
 * leader, the handyman quoting a job on site may file his capture media on it and nothing else.
 */
async function assertLead(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  kind: string | null,
): Promise<void> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (
    !principal ||
    (!can(principal, 'jobs.report_progress') && !can(principal, 'quotes.approve_within_guardrails'))
  ) {
    throw new PermissionDeniedError(partyId, 'jobs.report_progress');
  }
  const [lead] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (lead) return;
  if ((kind === null || CAPTURE_KINDS.includes(kind)) && (await filesSiteQuote(scope, jobId, partyId)))
    return;
  throw new JobCommandError('not_found');
}

async function assertBooked(scope: BusinessScope, jobId: string): Promise<void> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.stage === 'done' || job.stage === 'closed' || job.stage === 'cancelled')
    throw new JobCommandError('out_of_order');
  const { bookings } = schema;
  const [booking] = await scope.tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        eq(bookings.status, 'confirmed'),
      ),
    );
  if (booking) return;
  const site = await siteQuoteOf(scope, jobId);
  if (site?.status === 'filming') return;
  // A night make-safe visit is never booked in the diary: the handyman's accepted visit is the booking.
  const { nightVisits } = schema;
  const [night] = await scope.tx
    .select({ status: nightVisits.status })
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.visitJobId, jobId)));
  if (night?.status !== 'accepted' && night?.status !== 'reached') throw new JobCommandError('not_booked');
}

async function assertTask(scope: BusinessScope, jobId: string, taskId: string): Promise<void> {
  const [task] = await scope.tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.id, taskId), eq(tasks.jobId, jobId)));
  if (!task) throw new JobCommandError('invalid');
}

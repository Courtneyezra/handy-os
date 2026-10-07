/**
 * From booked to done: the handyman's taps, the photos, the completion gate, and extra work found
 * on site.
 *
 * A tap is recorded here and the customer is told afterwards, through the scheduling notices (SMS,
 * the one gate). The price of extra work is written only by the price writer. Accepting it extends
 * the job's invoice through the money package, so the balance asked is the balance the customer is
 * shown. A date moves only through `rewalkBooking`. The customer's acceptance and that move are one
 * transaction, so a diary that cannot take the work leaves the quote unaccepted.
 *
 * EXTRA_WORK: inside his time steps the customer is asked, and the quote that stands is replaced
 * only when they accept. Outside those steps it is held for the operator first; what the operator
 * approves is then asked of the customer the same way. Finishing the job withdraws what nobody
 * answered. COMPLETION_SIGNOFF is applied by `completionGate` before anything is stored as finished.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { GateDeps } from '@handy-os/comms';
import {
  isUuid,
  partyActor,
  type Actor,
  type Capability,
  type JobCategory,
  type JobStage,
  type ProgressStep,
} from '@handy-os/contracts';
import {
  appendEvent,
  DuplicateEventError,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseBelowPaid } from '@handy-os/desk';
import { completionGate, formatPence } from '@handy-os/domain';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import { extendInvoice } from '@handy-os/money';
import {
  acceptOfferedWithin,
  approveOrEditQuote,
  createQuoteLink,
  decideHeldQuote,
  declineOfferedWithin,
  loadQuoteForJob,
  loadQuoteVersion,
  onSiteMinutes,
  StaleQuoteVersionError,
  withdrawOfferWithin,
  type QuoteVersionView,
} from '@handy-os/quoting';
import {
  BookingNotConfirmedError,
  loadJobBooking,
  NoDayError,
  rewalkBooking,
  sendJobNotice,
  ukDateWords,
} from '@handy-os/scheduling';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { documentStorageKey, type ObjectStore } from './storage';

const { assignments, documents, extraWork, jobCompletions, jobs, parties, tasks } = schema;

const FINISHED = new Set<JobStage>(['done', 'closed', 'cancelled']);
const ALREADY_WORKING = new Set<JobStage>(['in_progress', 'verifying']);
const IMAGE_TYPE = /^image\/(jpeg|png|webp|gif)$/;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export class JobCommandError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'not_booked'
      | 'out_of_order'
      | 'not_ready'
      | 'no_day'
      | 'waiting_for_operator'
      | 'quote_not_approved'
      | 'invalid'
      | 'too_large'
      | 'not_uploaded'
      | 'notices_not_configured',
    readonly failures: string[] = [],
  ) {
    super(code);
    this.name = 'JobCommandError';
  }
}

export interface ProgressResult {
  step: 'on_my_way' | 'arrived' | 'complete';
  words: string;
}

export interface PhotoResult {
  documentId: string;
  url: string | null;
}

export interface ExtraWorkResult {
  extraWorkId: string;
  status: 'proposed' | 'held' | 'accepted' | 'declined';
  lineKey: string;
  /** Set once the customer has accepted and the task exists. */
  taskId?: string;
  day?: string;
  dateChanged?: boolean;
}

interface Assigned {
  customerPartyId: string;
  handymanName: string;
  stage: JobStage;
  progressStep: ProgressStep | null;
  bookingId: string | null;
  bookingMinutes: number | null;
}

const blankToNull = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const progressWords = (name: string, step: ProgressResult['step']): string => {
  if (step === 'on_my_way') return `${name} is on the way.`;
  if (step === 'arrived') return `${name} has arrived.`;
  return `${name} has finished the work.`;
};

async function assignedJob(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  capability: Capability,
): Promise<Assigned> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal || !can(principal, capability)) throw new PermissionDeniedError(partyId, capability);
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
  if (!lead) throw new JobCommandError('not_found');
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      stage: jobs.stage,
      progressStep: jobs.progressStep,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobCommandError('not_found');
  const booking = await loadJobBooking(scope, jobId);
  const confirmed = booking?.status === 'confirmed' ? booking : null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return {
    customerPartyId: job.customerPartyId,
    handymanName: handyman?.name ?? 'Your handyman',
    stage: job.stage,
    progressStep: job.progressStep,
    bookingId: confirmed?.id ?? null,
    bookingMinutes: confirmed?.minutes ?? null,
  };
}

/**
 * Completing the job and accepting extra work take the job first, and only then a quote version: one
 * waits for the other, and sees what it did. An accept on a finished job adds nothing; a completion
 * after an accept counts the new task.
 */
async function lockJob(scope: BusinessScope, jobId: string): Promise<void> {
  if (!isUuid(jobId)) return;
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
}

function requireBooked(
  job: Assigned,
): asserts job is Assigned & { bookingId: string; bookingMinutes: number } {
  if (FINISHED.has(job.stage)) throw new JobCommandError('out_of_order');
  if (!job.bookingId || job.bookingMinutes == null) throw new JobCommandError('not_booked');
}

async function send(
  db: Database,
  context: BusinessContext,
  notice: Parameters<typeof sendJobNotice>[2],
  deps: GateDeps,
) {
  await sendJobNotice(db, context, notice, deps);
}

async function markInProgress(
  scope: BusinessScope,
  jobId: string,
  job: Assigned,
  actor: Actor,
): Promise<void> {
  const patch: { progressStep: ProgressStep; stage?: JobStage } = { progressStep: job.progressStep! };
  if (!ALREADY_WORKING.has(job.stage)) patch.stage = 'in_progress';
  await scope.tx
    .update(jobs)
    .set(patch)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  await appendEvent(scope, {
    type: 'job.progress_reported',
    actor,
    subjectId: jobId,
    payload: { step: job.progressStep! },
    idempotencyKey: `progress:${jobId}:${job.progressStep}`,
    jobId,
  });
  if (patch.stage) {
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor,
      subjectId: jobId,
      payload: { from: job.stage, to: 'in_progress' },
      idempotencyKey: `job.stage_changed:${jobId}:in_progress`,
      jobId,
    });
  }
}

/**
 * The handyman taps on my way or arrived. The same tap again sends nothing new. Out of order is
 * refused. The customer is told after the tap is recorded.
 */
export async function reportProgress(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; step: 'on_my_way' | 'arrived' },
  notices?: GateDeps | null,
): Promise<ProgressResult> {
  const plan = await withBusiness(db, context, async (scope) => {
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    const words = progressWords(job.handymanName, input.step);
    if (job.progressStep === input.step) return { words, toPartyId: job.customerPartyId };
    if (input.step === 'on_my_way' && job.progressStep !== null) throw new JobCommandError('out_of_order');
    if (input.step === 'arrived' && job.progressStep !== 'on_my_way')
      throw new JobCommandError('out_of_order');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const actor = partyActor(input.byPartyId);
    await markInProgress(scope, input.jobId, { ...job, progressStep: input.step }, actor);
    return { words, toPartyId: job.customerPartyId };
  });
  if (!notices) throw new JobCommandError('notices_not_configured');
  await send(
    db,
    context,
    {
      toPartyId: plan.toPartyId,
      jobId: input.jobId,
      body: plan.words,
      idempotencyKey: `progress:${input.jobId}:${input.step}`,
    },
    notices,
  );
  return { step: input.step, words: plan.words };
}

function checkImage(contentType: string, bytes: Uint8Array): void {
  if (!IMAGE_TYPE.test(contentType)) throw new JobCommandError('invalid');
  if (bytes.byteLength === 0) throw new JobCommandError('invalid');
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new JobCommandError('too_large');
}

/**
 * A before or after photo of a task, kept in the store and pointed at by a document row. The same
 * bytes for the same task and phase are recorded once.
 */
export async function recordTaskPhoto(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    taskId: string | null;
    phase: 'before' | 'after';
    contentType: string;
    bytes: Uint8Array;
  },
  store: ObjectStore,
): Promise<PhotoResult> {
  checkImage(input.contentType, input.bytes);
  const contentHash = createHash('sha256').update(input.bytes).digest('hex');
  const storageKey = documentStorageKey({
    businessId: context.businessId,
    jobId: input.jobId,
    kind: input.phase,
    taskId: input.taskId,
    sha256: contentHash,
  });
  await store.put(storageKey, input.bytes, input.contentType);
  const record = async (scope: BusinessScope): Promise<PhotoResult> => {
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    if (input.taskId) {
      const [task] = await scope.tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(
            eq(tasks.businessId, scope.businessId),
            eq(tasks.id, input.taskId),
            eq(tasks.jobId, input.jobId),
          ),
        );
      if (!task) throw new JobCommandError('invalid');
    }
    const [existing] = await scope.tx
      .select({ id: documents.id, storageKey: documents.storageKey })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.jobId, input.jobId),
          eq(documents.kind, input.phase),
          eq(documents.contentHash, contentHash),
          input.taskId ? eq(documents.taskId, input.taskId) : isNull(documents.taskId),
        ),
      );
    if (existing) return { documentId: existing.id, url: await store.signRead(existing.storageKey) };

    const documentId = randomUUID();
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: input.phase,
      storageKey,
      durability: store.durability,
      contentHash,
      retentionClass: 'job_record',
      jobId: input.jobId,
      taskId: input.taskId,
      partyId: input.byPartyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: partyActor(input.byPartyId),
      subjectId: documentId,
      payload: { kind: input.phase },
      idempotencyKey: `document.recorded:${storageKey}`,
      jobId: input.jobId,
    });
    return { documentId, url: await store.signRead(storageKey) };
  };
  try {
    return await withBusiness(db, context, record);
  } catch (error) {
    if (!(error instanceof DuplicateEventError)) throw error;
    return withBusiness(db, context, record);
  }
}

export interface CompleteInput {
  jobId: string;
  byPartyId: string;
  verdict: 'happy' | 'not_happy' | null;
  reason: string | null;
  signature: { contentType: string; bytes: Uint8Array } | { documentId: string } | null;
  nothingToReport: boolean;
  snags: string | null;
  extras: string | null;
  accessNotes: string | null;
}

/** Finish the job. The gate runs before the signature is kept and before the customer is told. */
export async function completeJob(
  db: Database,
  context: BusinessContext,
  input: CompleteInput,
  store: ObjectStore,
  notices?: GateDeps | null,
): Promise<ProgressResult> {
  const plan = await withBusiness(db, context, async (scope) => {
    await lockJob(scope, input.jobId);
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    const words = progressWords(job.handymanName, 'complete');
    if (job.progressStep === 'complete' || job.stage === 'done')
      return { words, toPartyId: job.customerPartyId, send: true as const };
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');

    const unanswered = await openExtra(scope, input.jobId);
    if (unanswered)
      await withdrawOfferWithin(scope, { versionId: unanswered.quoteVersionId, byPartyId: input.byPartyId });

    const taskRows = await scope.tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, input.jobId)));
    const pictures = await scope.tx
      .select({
        taskId: documents.taskId,
        kind: documents.kind,
        storageKey: documents.storageKey,
        contentHash: documents.contentHash,
      })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.jobId, input.jobId),
          inArray(documents.kind, ['before', 'after']),
        ),
      );
    const uploadedPictures = [];
    for (const picture of pictures) {
      const object = await store.get(picture.storageKey);
      if (object && createHash('sha256').update(object.bytes).digest('hex') === picture.contentHash)
        uploadedPictures.push(picture);
    }
    const reason = blankToNull(input.reason);
    const actor = partyActor(input.byPartyId);
    let signatureDocumentId: string | null = null;
    let signed = false;
    if (input.signature && 'documentId' in input.signature) {
      const [existing] = await scope.tx
        .select({
          id: documents.id,
          storageKey: documents.storageKey,
          kind: documents.kind,
          contentHash: documents.contentHash,
        })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.id, input.signature.documentId),
            eq(documents.jobId, input.jobId),
          ),
        );
      if (!existing || existing.kind !== 'signature') throw new JobCommandError('invalid');
      const object = await store.get(existing.storageKey);
      if (!object || createHash('sha256').update(object.bytes).digest('hex') !== existing.contentHash)
        throw new JobCommandError('not_uploaded');
      signatureDocumentId = existing.id;
      signed = true;
    } else if (input.signature && input.signature.bytes.byteLength > 0) {
      signed = true;
    }
    const gate = completionGate({
      taskIds: taskRows.map((task) => task.id),
      photos: uploadedPictures.map((picture) => ({
        taskId: picture.taskId,
        phase: picture.kind === 'before' ? 'before' : 'after',
      })),
      signOff: { signature: signed, verdict: input.verdict, reason },
      leftover: {
        nothingToReport: input.nothingToReport,
        snags: blankToNull(input.snags),
        extras: blankToNull(input.extras),
        accessNotes: blankToNull(input.accessNotes),
      },
    });
    if (!gate.ready) throw new JobCommandError('not_ready', gate.failures);
    if (!notices) throw new JobCommandError('notices_not_configured');

    if (input.signature && !('documentId' in input.signature) && signed) {
      checkImage(input.signature.contentType, input.signature.bytes);
      const contentHash = createHash('sha256').update(input.signature.bytes).digest('hex');
      const storageKey = documentStorageKey({
        businessId: scope.businessId,
        jobId: input.jobId,
        kind: 'signature',
        taskId: null,
        sha256: contentHash,
      });
      await store.put(storageKey, input.signature.bytes, input.signature.contentType);
      signatureDocumentId = randomUUID();
      await scope.tx.insert(documents).values({
        id: signatureDocumentId,
        businessId: scope.businessId,
        kind: 'signature',
        storageKey,
        durability: store.durability,
        contentHash,
        retentionClass: 'job_record',
        jobId: input.jobId,
        taskId: null,
        partyId: input.byPartyId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor,
        subjectId: signatureDocumentId,
        payload: { kind: 'signature' },
        idempotencyKey: `document.recorded:${storageKey}`,
        jobId: input.jobId,
      });
    }

    const completionId = randomUUID();
    const now = new Date();
    await scope.tx.insert(jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId: input.jobId,
      verdict: input.verdict,
      reason,
      signatureDocumentId,
      nothingToReport: input.nothingToReport,
      snags: blankToNull(input.snags),
      extras: blankToNull(input.extras),
      accessNotes: blankToNull(input.accessNotes),
      completedBy: actor,
      completedAt: now,
    });
    await appendEvent(scope, {
      type: 'job.completed',
      actor,
      subjectId: completionId,
      payload: { jobId: input.jobId, signOff: input.verdict ?? 'signature' },
      idempotencyKey: `job.completed:${input.jobId}`,
      jobId: input.jobId,
    });
    await scope.tx
      .update(jobs)
      .set({ stage: 'done', progressStep: 'complete', closedAt: now })
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    await appendEvent(scope, {
      type: 'job.progress_reported',
      actor,
      subjectId: input.jobId,
      payload: { step: 'complete' },
      idempotencyKey: `progress:${input.jobId}:complete`,
      jobId: input.jobId,
    });
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor,
      subjectId: input.jobId,
      payload: { from: job.stage, to: 'done' },
      idempotencyKey: `job.stage_changed:${input.jobId}:done`,
      jobId: input.jobId,
    });
    return { words, toPartyId: job.customerPartyId, send: true as const };
  });
  if (!notices) throw new JobCommandError('notices_not_configured');
  await send(
    db,
    context,
    {
      toPartyId: plan.toPartyId,
      jobId: input.jobId,
      body: plan.words,
      idempotencyKey: `progress:${input.jobId}:complete`,
    },
    notices,
  );
  return { step: 'complete', words: plan.words };
}

interface ExtraLine {
  title: string;
  category: JobCategory;
  minutes: number;
  materials?: ReadonlyArray<{ skuCode: string; quantity: number }>;
  /** An existing line whose time he is changing. Outside the band, the offer is held. */
  changes?: ReadonlyArray<{ lineKey: string; minutes: number }>;
}

async function openExtra(scope: BusinessScope, jobId: string) {
  const [row] = await scope.tx
    .select()
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        inArray(extraWork.status, ['proposed', 'held']),
      ),
    );
  return row ?? null;
}

async function jobPeople(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobCommandError('not_found');
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId, name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return { customerPartyId: job.customerPartyId, stage: job.stage, lead: lead ?? null };
}

const proposedWords = (
  name: string,
  offer: { title: string; pricePence: number; otherWorkChanged: boolean; totalPence: number },
): string =>
  `${name} has found extra work: ${offer.title}, ${formatPence(offer.pricePence)}` +
  (offer.otherWorkChanged ? ', and the other work has been updated' : '') +
  `; new job total ${formatPence(offer.totalPence)}. It waits for you to accept it before he starts. ` +
  'Accept or decline it here:';

/** What extra work is texted with: the gate, and the address the job's quote link opens at. */
export type ExtraWorkNotices = GateDeps & {
  /** The link that is sent for a quote link's token: the customer accepts or declines on its page. */
  quoteLinkUrl(token: string): string;
};

export interface ExtraWorkOffer {
  extraWorkId: string;
  title: string;
  /** The new lines' own price, never a difference of totals. */
  pricePence: number;
  /** He also changed the time of a line that stood, or took one away. */
  otherWorkChanged: boolean;
  /** The job as it would stand once accepted. */
  version: QuoteVersionView;
  totalPence: number;
}

/**
 * The offer behind an open row: the price of the new lines themselves, whether the lines that stood
 * were changed too, and the new total.
 */
async function offerOf(
  scope: BusinessScope,
  jobId: string,
  row: { id: string; lineKey: string; quoteVersionId: string },
): Promise<ExtraWorkOffer> {
  const offered = await loadQuoteVersion(scope, row.quoteVersionId);
  const standing = (await loadQuoteForJob(scope, jobId))?.current;
  if (!offered || !standing) throw new JobCommandError('not_found');
  const before = new Map(standing.lines.map((line) => [line.lineKey, line]));
  const added = offered.lines.filter((line) => !before.has(line.lineKey));
  const kept = offered.lines.filter((line) => before.has(line.lineKey));
  return {
    extraWorkId: row.id,
    title: offered.lines.find((line) => line.lineKey === row.lineKey)?.description ?? 'Extra work',
    pricePence: added.reduce((sum, line) => sum + line.linePence, 0),
    otherWorkChanged:
      kept.length !== standing.lines.length ||
      kept.some((line) => before.get(line.lineKey)?.minutes !== line.minutes),
    version: offered,
    totalPence: offered.totalPence,
  };
}

/** The extra work waiting for the customer's answer, as their quote page shows it. Null when none is. */
export async function pendingExtraWork(scope: BusinessScope, jobId: string): Promise<ExtraWorkOffer | null> {
  const row = await openExtra(scope, jobId);
  return row?.status === 'proposed' ? offerOf(scope, jobId, row) : null;
}

/** Whether the customer has accepted extra work on this job since they paid for it. */
export async function hasAcceptedExtraWork(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: extraWork.id })
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        eq(extraWork.status, 'accepted'),
      ),
    )
    .limit(1);
  return row !== undefined;
}

interface StandingExtra {
  extraWorkId: string;
  status: 'proposed' | 'held';
  lineKey: string;
  /** What the customer is asked, while the proposal waits for them, and the quote link they answer on. */
  notice: { toPartyId: string; words: string; token: string } | null;
}

/** An open proposal, and what the customer is told of it. */
async function standingExtra(
  scope: BusinessScope,
  jobId: string,
  row: { id: string; status: string; lineKey: string; quoteVersionId: string },
  by: Actor,
): Promise<StandingExtra> {
  const status = row.status === 'held' ? 'held' : 'proposed';
  const answer = { extraWorkId: row.id, status, lineKey: row.lineKey } as const;
  if (status === 'held') return { ...answer, notice: null };
  const offer = await offerOf(scope, jobId, row);
  const people = await jobPeople(scope, jobId);
  const link = await createQuoteLink(scope, { quoteId: offer.version.quoteId, by });
  return {
    ...answer,
    notice: {
      toPartyId: people.customerPartyId,
      words: proposedWords(people.lead?.name ?? 'Your handyman', offer),
      token: link.token,
    },
  };
}

/** Ask the customer, once per proposal, with the link to the page they answer on. */
async function askCustomer(
  db: Database,
  context: BusinessContext,
  jobId: string,
  extra: StandingExtra,
  notices: ExtraWorkNotices | null | undefined,
): Promise<ExtraWorkResult> {
  if (extra.notice) {
    if (!notices) throw new JobCommandError('notices_not_configured');
    await send(
      db,
      context,
      {
        toPartyId: extra.notice.toPartyId,
        jobId,
        body: `${extra.notice.words} ${notices.quoteLinkUrl(extra.notice.token)}`,
        idempotencyKey: `extra.proposed:${extra.extraWorkId}`,
      },
      notices,
    );
  }
  return { extraWorkId: extra.extraWorkId, status: extra.status, lineKey: extra.lineKey };
}

/**
 * The handyman re-quotes work he found on site. Inside his time steps the customer is asked and
 * the standing quote is not replaced. Outside them the operator is asked first, and the customer
 * once the operator approves it. The answer carries no price: the price is in the customer's message.
 */
export async function proposeExtraWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; line: ExtraLine },
  notices?: ExtraWorkNotices | null,
): Promise<ExtraWorkResult> {
  const preview = await withBusiness(db, context, async (scope) => {
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'quotes.approve_within_guardrails');
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');
    const open = await openExtra(scope, input.jobId);
    if (open) return { open: await standingExtra(scope, input.jobId, open, partyActor(input.byPartyId)) };
    const quote = await loadQuoteForJob(scope, input.jobId);
    if (!quote?.current || quote.current.status !== 'approved')
      throw new JobCommandError('quote_not_approved');
    return { open: null, versionId: quote.current.id, bookedMinutes: job.bookingMinutes };
  });
  if (preview.open) return askCustomer(db, context, input.jobId, preview.open, notices);

  const lineKey = `extra-${randomUUID()}`;
  const decision = await approveOrEditQuote(db, context, {
    versionId: preview.versionId,
    byPartyId: input.byPartyId,
    kind: 'extra_work',
    edit: {
      lines: [
        ...(input.line.changes ?? []).map((change) => ({ lineKey: change.lineKey, minutes: change.minutes })),
        {
          lineKey,
          add: { title: input.line.title, category: input.line.category, minutes: input.line.minutes },
          ...(input.line.materials ? { materials: input.line.materials } : {}),
        },
      ],
    },
  });
  const extraWorkId = randomUUID();
  const saved = await withBusiness(db, context, async (scope) => {
    const again = await openExtra(scope, input.jobId);
    if (again) return standingExtra(scope, input.jobId, again, partyActor(input.byPartyId));
    const version = await loadQuoteVersion(scope, decision.versionId);
    // Another proposal made at the same moment has already replaced this one.
    if (version?.status !== 'offered' && version?.status !== 'held')
      throw new JobCommandError('out_of_order');
    const standing: 'proposed' | 'held' = version.status === 'offered' ? 'proposed' : 'held';
    const row = {
      id: extraWorkId,
      businessId: scope.businessId,
      jobId: input.jobId,
      quoteVersionId: decision.versionId,
      status: standing,
      lineKey,
      minutes: input.line.minutes,
      bookedMinutes: preview.bookedMinutes,
    };
    await scope.tx.insert(extraWork).values(row);
    await appendEvent(scope, {
      type: 'extra.work_proposed',
      actor: partyActor(input.byPartyId),
      subjectId: extraWorkId,
      payload: { jobId: input.jobId, quoteVersionId: decision.versionId, standing },
      idempotencyKey: `extra.work_proposed:${extraWorkId}`,
      jobId: input.jobId,
    });
    return standingExtra(scope, input.jobId, row, partyActor(input.byPartyId));
  });
  return askCustomer(db, context, input.jobId, saved, notices);
}

/**
 * The operator decides extra work held outside the handyman's time steps. Approved, it is asked of
 * the customer like any other proposal: the operator's word alone replaces nothing. Declined, it is
 * closed and the booking stands. Asked again once approved, the customer is asked again.
 */
export async function decideHeldExtraWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    decision: 'approve' | 'decline';
    /** The held version the decision is for. Another open proposal is refused, and nothing changes. */
    quoteVersionId?: string;
  },
  notices?: ExtraWorkNotices | null,
): Promise<ExtraWorkResult> {
  const open = await withBusiness(db, context, async (scope) => {
    const principal = isUuid(input.byPartyId) ? await loadPrincipal(scope, input.byPartyId) : null;
    if (!principal || !can(principal, 'approvals.decide'))
      throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
    const row = await openExtra(scope, input.jobId);
    if (!row) throw new JobCommandError('not_found');
    if (input.quoteVersionId !== undefined && row.quoteVersionId !== input.quoteVersionId)
      throw new JobCommandError('out_of_order');
    return row;
  });
  if (open.status === 'held') {
    if (input.decision === 'approve' && !notices) throw new JobCommandError('notices_not_configured');
    await decideHeldQuote(db, context, {
      versionId: open.quoteVersionId,
      byPartyId: input.byPartyId,
      decision: input.decision,
    });
    if (input.decision === 'decline')
      return { extraWorkId: open.id, status: 'declined', lineKey: open.lineKey };
  } else if (input.decision === 'decline') {
    throw new JobCommandError('out_of_order');
  }
  const offered = await withBusiness(db, context, async (scope) => {
    const row = await openExtra(scope, input.jobId);
    if (row?.id !== open.id || row.status !== 'proposed') throw new JobCommandError('not_found');
    return standingExtra(scope, input.jobId, row, partyActor(input.byPartyId));
  });
  return askCustomer(db, context, input.jobId, offered, notices);
}

/**
 * The job's extra work, latest first. An answer that names a proposal is for that one only: when the
 * latest is another, it is refused, so a customer never answers work they were not shown.
 */
async function latestExtra(scope: BusinessScope, jobId: string, named: string | undefined) {
  const rows = await scope.tx
    .select()
    .from(extraWork)
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.jobId, jobId)))
    .orderBy(desc(extraWork.createdAt));
  if (named !== undefined && rows[0]?.id !== named) throw new JobCommandError('out_of_order');
  return rows;
}

/**
 * The job's own customer, or an operator in their place. The customer is who the job names, not a
 * role: they answer on their quote page, whose link is the credential, and hold no login.
 */
async function authoriseCustomer(scope: BusinessScope, partyId: string, jobId: string): Promise<void> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal) throw new PermissionDeniedError(partyId, 'quotes.accept');
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobCommandError('not_found');
  if (can(principal, 'approvals.decide')) return;
  if (job.customerPartyId === partyId) return;
  throw new JobCommandError('not_found');
}

/**
 * Accepting the extra work was refused because its total is below what the customer has paid. In its
 * own transaction, after that refusal, Ben gets one card for the proposal the customer was asked to
 * accept. Nothing is accepted and no money moves. Null when no proposal is waiting.
 */
export async function raiseExtraWorkBelowPaid(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId?: string },
  refused: { proposedTotalPence: number; paidPence: number },
) {
  return withBusiness(db, context, async (scope) => {
    const rows = await latestExtra(scope, input.jobId, input.extraWorkId);
    const open = rows[0]?.status === 'proposed' ? rows[0] : null;
    if (!open) return null;
    return raiseBelowPaid(scope, {
      jobId: input.jobId,
      versionId: open.quoteVersionId,
      proposedTotalPence: refused.proposedTotalPence,
      paidPence: refused.paidPence,
      by: partyActor(input.byPartyId),
    });
  });
}

/**
 * The customer accepts the extra work. The diary is re-walked first, in the same transaction as
 * the acceptance: if no day can take it, the quote stays as it was. Accepting adds the quote's
 * lines, VAT on each one, to the job's invoice, so the balance asked of the provider is the balance
 * the customer is shown. His pay stays his share of the labour net of VAT, and is written when the
 * job is signed off. The handyman's answer is not this function; he does not see the price here either.
 */
export async function acceptExtraWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId?: string },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const answer = async (scope: BusinessScope) => {
    await lockJob(scope, input.jobId);
    await authoriseCustomer(scope, input.byPartyId, input.jobId);
    const rows = await latestExtra(scope, input.jobId, input.extraWorkId);
    const open = rows.find((row) => row.status === 'proposed' || row.status === 'held');
    const accepted = rows[0]?.status === 'accepted' ? rows[0] : null;
    if (accepted?.taskId) {
      const booking = await loadJobBooking(scope, input.jobId);
      if (!booking || booking.status !== 'confirmed') throw new JobCommandError('not_booked');
      return {
        write: false as const,
        extraWorkId: accepted.id,
        lineKey: accepted.lineKey,
        taskId: accepted.taskId,
        day: booking.firstDay,
        dateChanged: false,
        toPartyId: '',
        handymanName: '',
        title: '',
      };
    }
    if (open?.status === 'held') throw new JobCommandError('waiting_for_operator');
    if (!open || open.status !== 'proposed') throw new JobCommandError('not_found');
    if (!notices) throw new JobCommandError('notices_not_configured');

    const { customerPartyId, stage, lead } = await jobPeople(scope, input.jobId);
    // Extra work is accepted before it is done: a finished job's booking is not moved.
    if (FINISHED.has(stage)) throw new JobCommandError('out_of_order');
    const booking = await loadJobBooking(scope, input.jobId);
    if (!booking || booking.status !== 'confirmed') throw new JobCommandError('not_booked');
    const offered = await loadQuoteVersion(scope, open.quoteVersionId);
    const standing = (await loadQuoteForJob(scope, input.jobId))?.current;
    if (!lead || !offered || !standing) throw new JobCommandError('not_found');
    const title = offered.lines.find((line) => line.lineKey === open.lineKey)?.description ?? 'Extra work';
    // The booking grows by everything the offer changes: the new line and any line he re-timed.
    const minutes = open.bookedMinutes + onSiteMinutes(offered.lines) - onSiteMinutes(standing.lines);
    const actor = partyActor(input.byPartyId);
    const moved = await rewalkBooking(
      scope,
      { bookingId: booking.id, minutes: Math.max(1, minutes), by: actor, cause: open.id },
      new Date(),
    ).catch((error: unknown) => {
      if (error instanceof NoDayError) throw new JobCommandError('no_day');
      if (error instanceof BookingNotConfirmedError) throw new JobCommandError('not_booked');
      throw error;
    });
    await acceptOfferedWithin(scope, { versionId: open.quoteVersionId, byPartyId: input.byPartyId });
    const taskId = randomUUID();
    await scope.tx.insert(tasks).values({
      id: taskId,
      businessId: scope.businessId,
      jobId: input.jobId,
      title,
      assigneePartyId: lead.partyId,
      capability: 'human',
      estimatedMinutes: open.minutes,
      status: 'pending',
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor,
      subjectId: taskId,
      payload: { jobId: input.jobId },
      idempotencyKey: `task.created:extra:${open.id}`,
      jobId: input.jobId,
    });
    const answered = await scope.tx
      .update(extraWork)
      .set({ status: 'accepted', taskId, acceptedBy: input.byPartyId })
      .where(
        and(
          eq(extraWork.businessId, scope.businessId),
          eq(extraWork.id, open.id),
          eq(extraWork.status, 'proposed'),
        ),
      )
      .returning({ id: extraWork.id });
    if (answered.length === 0) throw new JobCommandError('out_of_order');
    await appendEvent(scope, {
      type: 'extra.work_accepted',
      actor,
      subjectId: open.id,
      payload: { quoteVersionId: open.quoteVersionId, taskId },
      idempotencyKey: `extra.work_accepted:${open.id}`,
      jobId: input.jobId,
    });
    await extendInvoice(scope, {
      jobId: input.jobId,
      lines: offered.lines.map((line) => ({
        category: line.category,
        labourPence: line.labourPence,
        materialsPence: line.materialsPence,
        adjustmentPence: line.adjustmentPence,
        vatRateBps: line.vatRateBps,
      })),
      totalPence: offered.totalPence,
      by: actor,
      extraWorkId: open.id,
    });
    return {
      write: true as const,
      extraWorkId: open.id,
      lineKey: open.lineKey,
      taskId,
      day: moved.day,
      dateChanged: moved.dateChanged,
      toPartyId: customerPartyId,
      handymanName: lead.name,
      title,
      bookingId: booking.id,
    };
  };
  const plan = await withBusiness(db, context, answer).catch((error: unknown) => {
    // Answered at the same moment as another answer or a withdrawal: read again, and the first stands.
    if (!(error instanceof DuplicateEventError || error instanceof StaleQuoteVersionError)) throw error;
    return withBusiness(db, context, answer);
  });

  if (plan.write) {
    if (!notices) throw new JobCommandError('notices_not_configured');
    await send(
      db,
      context,
      {
        toPartyId: plan.toPartyId,
        jobId: input.jobId,
        body: `${plan.handymanName} will do the extra work (${plan.title}).`,
        idempotencyKey: `extra.accepted:${plan.extraWorkId}`,
      },
      notices,
    );
    if (plan.write && plan.dateChanged) {
      await send(
        db,
        context,
        {
          toPartyId: plan.toPartyId,
          jobId: input.jobId,
          body: `Your booking with ${plan.handymanName} is now ${ukDateWords(plan.day)}.`,
          idempotencyKey: `booking.moved.notice:${plan.bookingId}:${plan.day}`,
        },
        notices,
      );
    }
  }
  return {
    extraWorkId: plan.extraWorkId,
    status: 'accepted',
    lineKey: plan.lineKey,
    taskId: plan.taskId,
    day: plan.day,
    dateChanged: plan.dateChanged,
  };
}

/** The customer declines the extra work. The booking they already have stands. */
export async function declineExtraWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId?: string },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const answer = async (scope: BusinessScope) => {
    await authoriseCustomer(scope, input.byPartyId, input.jobId);
    const rows = await latestExtra(scope, input.jobId, input.extraWorkId);
    const open = rows.find((row) => row.status === 'proposed' || row.status === 'held');
    const declined = rows[0]?.status === 'declined' ? rows[0] : null;
    if (open?.status === 'held') throw new JobCommandError('waiting_for_operator');
    if (declined)
      return {
        write: false as const,
        extraWorkId: declined.id,
        lineKey: declined.lineKey,
        toPartyId: '',
        name: '',
      };
    if (!open || open.status !== 'proposed') throw new JobCommandError('not_found');
    if (!notices) throw new JobCommandError('notices_not_configured');
    await declineOfferedWithin(scope, { versionId: open.quoteVersionId, byPartyId: input.byPartyId });
    const answered = await scope.tx
      .update(extraWork)
      .set({ status: 'declined' })
      .where(
        and(
          eq(extraWork.businessId, scope.businessId),
          eq(extraWork.id, open.id),
          eq(extraWork.status, 'proposed'),
        ),
      )
      .returning({ id: extraWork.id });
    if (answered.length === 0) throw new JobCommandError('out_of_order');
    await appendEvent(scope, {
      type: 'extra.work_declined',
      actor: partyActor(input.byPartyId),
      subjectId: open.id,
      payload: { quoteVersionId: open.quoteVersionId },
      idempotencyKey: `extra.work_declined:${open.id}`,
      jobId: input.jobId,
    });
    const { customerPartyId, lead } = await jobPeople(scope, input.jobId);
    return {
      write: true as const,
      extraWorkId: open.id,
      lineKey: open.lineKey,
      toPartyId: customerPartyId,
      name: lead?.name ?? 'Your handyman',
    };
  };
  const plan = await withBusiness(db, context, answer).catch((error: unknown) => {
    // Answered at the same moment as another answer or a withdrawal: read again, and the first stands.
    if (!(error instanceof DuplicateEventError || error instanceof StaleQuoteVersionError)) throw error;
    return withBusiness(db, context, answer);
  });
  if (plan.write) {
    if (!notices) throw new JobCommandError('notices_not_configured');
    await send(
      db,
      context,
      {
        toPartyId: plan.toPartyId,
        jobId: input.jobId,
        body: `The extra work was not added. Your booking with ${plan.name} still stands.`,
        idempotencyKey: `extra.declined.notice:${plan.extraWorkId}`,
      },
      notices,
    );
  }
  return { extraWorkId: plan.extraWorkId, status: 'declined', lineKey: plan.lineKey };
}

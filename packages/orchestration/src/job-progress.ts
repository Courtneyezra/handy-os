/**
 * From booked to done: the handyman's taps, the photos, the completion gate, and extra work found
 * on site.
 *
 * A tap is recorded here and the customer is told afterwards, through the scheduling notices (SMS,
 * the one gate). The price of extra work is written only by the price writer. A date moves only
 * through `rewalkBooking`. The customer's acceptance and that move are one transaction, so a diary
 * that cannot take the work leaves the quote unaccepted.
 *
 * EXTRA_WORK: inside his time steps the customer is asked, and the quote that stands is replaced
 * only when they accept. Outside those steps it is held for the operator and the customer is not
 * asked. COMPLETION_SIGNOFF is applied by `completionGate` before anything is stored as finished.
 */
import { randomUUID } from 'node:crypto';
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
import { completionGate, formatPence } from '@handy-os/domain';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import {
  acceptOfferedWithin,
  approveOrEditQuote,
  declineOfferedWithin,
  loadQuoteForJob,
  loadQuoteVersion,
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
import type { ObjectStore } from './storage';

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
  const stored = await store.put({
    businessId: context.businessId,
    bytes: input.bytes,
    contentType: input.contentType,
  });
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
          eq(documents.contentHash, stored.contentHash),
          input.taskId ? eq(documents.taskId, input.taskId) : isNull(documents.taskId),
        ),
      );
    if (existing) return { documentId: existing.id, url: store.readUrl(existing.storageKey) };

    const documentId = randomUUID();
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: input.phase,
      storageKey: stored.storageKey,
      durability: 'stored',
      contentHash: stored.contentHash,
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
      idempotencyKey: `document.recorded:${input.jobId}:${input.taskId ?? 'job'}:${input.phase}:${stored.contentHash}`,
      jobId: input.jobId,
    });
    return { documentId, url: store.readUrl(stored.storageKey) };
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
  signature: { contentType: string; bytes: Uint8Array } | null;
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
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    const words = progressWords(job.handymanName, 'complete');
    if (job.progressStep === 'complete' || job.stage === 'done')
      return { words, toPartyId: job.customerPartyId, send: true as const };
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');

    const taskRows = await scope.tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, input.jobId)));
    const pictures = await scope.tx
      .select({ taskId: documents.taskId, kind: documents.kind })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.jobId, input.jobId),
          inArray(documents.kind, ['before', 'after']),
        ),
      );
    const reason = blankToNull(input.reason);
    const signature = input.signature != null && input.signature.bytes.byteLength > 0;
    const gate = completionGate({
      taskIds: taskRows.map((task) => task.id),
      photos: pictures.map((picture) => ({
        taskId: picture.taskId,
        phase: picture.kind === 'before' ? 'before' : 'after',
      })),
      signOff: { signature, verdict: input.verdict, reason },
      leftover: {
        nothingToReport: input.nothingToReport,
        snags: blankToNull(input.snags),
        extras: blankToNull(input.extras),
        accessNotes: blankToNull(input.accessNotes),
      },
    });
    if (!gate.ready) throw new JobCommandError('not_ready', gate.failures);
    if (!notices) throw new JobCommandError('notices_not_configured');

    const actor = partyActor(input.byPartyId);
    let signatureDocumentId: string | null = null;
    if (input.signature && signature) {
      checkImage(input.signature.contentType, input.signature.bytes);
      const stored = await store.put({
        businessId: scope.businessId,
        bytes: input.signature.bytes,
        contentType: input.signature.contentType,
      });
      signatureDocumentId = randomUUID();
      await scope.tx.insert(documents).values({
        id: signatureDocumentId,
        businessId: scope.businessId,
        kind: 'signature',
        storageKey: stored.storageKey,
        durability: 'stored',
        contentHash: stored.contentHash,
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
        idempotencyKey: `document.recorded:signature:${input.jobId}:${stored.contentHash}`,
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

/**
 * The handyman re-quotes work he found on site. Inside his time steps the customer is asked and
 * the standing quote is not replaced. Outside them the operator is asked and the customer is not.
 * The answer carries no price: the price is in the customer's message.
 */
export async function proposeExtraWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; line: ExtraLine },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const preview = await withBusiness(db, context, async (scope) => {
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'quotes.approve_within_guardrails');
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');
    const open = await openExtra(scope, input.jobId);
    if (open) {
      const version = await loadQuoteVersion(scope, open.quoteVersionId);
      const title =
        version?.lines.find((line) => line.lineKey === open.lineKey)?.description ?? input.line.title;
      return {
        existing: true as const,
        extraWorkId: open.id,
        status: open.status as 'proposed' | 'held',
        lineKey: open.lineKey,
        toPartyId: job.customerPartyId,
        handymanName: job.handymanName,
        title,
        totalPence: version?.totalPence ?? 0,
        versionId: '',
        bookedMinutes: job.bookingMinutes,
      };
    }
    const quote = await loadQuoteForJob(scope, input.jobId);
    if (!quote?.current || quote.current.status !== 'approved')
      throw new JobCommandError('quote_not_approved');
    return {
      existing: false as const,
      extraWorkId: '',
      status: 'proposed' as const,
      lineKey: '',
      toPartyId: job.customerPartyId,
      handymanName: job.handymanName,
      title: input.line.title,
      totalPence: 0,
      versionId: quote.current.id,
      bookedMinutes: job.bookingMinutes,
    };
  });

  if (preview.existing) {
    if (preview.status === 'proposed') {
      if (!notices) throw new JobCommandError('notices_not_configured');
      await send(
        db,
        context,
        {
          toPartyId: preview.toPartyId,
          jobId: input.jobId,
          body: proposedWords(preview.handymanName, preview.title, preview.totalPence),
          idempotencyKey: `extra.proposed:${preview.extraWorkId}`,
        },
        notices,
      );
    }
    return { extraWorkId: preview.extraWorkId, status: preview.status, lineKey: preview.lineKey };
  }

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
  if (decision.status !== 'offered' && decision.status !== 'held') throw new JobCommandError('invalid');
  const standing: 'proposed' | 'held' = decision.status === 'offered' ? 'proposed' : 'held';
  const extraWorkId = randomUUID();
  const saved = await withBusiness(db, context, async (scope) => {
    const again = await openExtra(scope, input.jobId);
    if (again)
      return {
        extraWorkId: again.id,
        status: again.status as 'proposed' | 'held',
        lineKey: again.lineKey,
      };
    await scope.tx.insert(extraWork).values({
      id: extraWorkId,
      businessId: scope.businessId,
      jobId: input.jobId,
      quoteVersionId: decision.versionId,
      status: standing,
      lineKey,
      minutes: input.line.minutes,
      bookedMinutes: preview.bookedMinutes,
    });
    await appendEvent(scope, {
      type: 'extra.work_proposed',
      actor: partyActor(input.byPartyId),
      subjectId: extraWorkId,
      payload: { jobId: input.jobId, quoteVersionId: decision.versionId, standing },
      idempotencyKey: `extra.work_proposed:${extraWorkId}`,
      jobId: input.jobId,
    });
    return { extraWorkId, status: standing, lineKey };
  });
  if (saved.status === 'proposed') {
    if (!notices) throw new JobCommandError('notices_not_configured');
    await send(
      db,
      context,
      {
        toPartyId: preview.toPartyId,
        jobId: input.jobId,
        body: proposedWords(preview.handymanName, input.line.title, decision.totalPence),
        idempotencyKey: `extra.proposed:${saved.extraWorkId}`,
      },
      notices,
    );
  }
  return saved;
}

const proposedWords = (name: string, title: string, totalPence: number): string =>
  `${name} has found extra work (${title}) at ${formatPence(totalPence)}. It waits for you to accept it before he starts.`;

async function latestExtra(scope: BusinessScope, jobId: string) {
  return scope.tx
    .select()
    .from(extraWork)
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.jobId, jobId)))
    .orderBy(desc(extraWork.createdAt));
}

async function authoriseCustomer(scope: BusinessScope, partyId: string, jobId: string): Promise<void> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal) throw new PermissionDeniedError(partyId, 'quotes.accept');
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobCommandError('not_found');
  if (can(principal, 'approvals.decide')) return;
  if (can(principal, 'quotes.accept') && job.customerPartyId === partyId) return;
  throw new JobCommandError('not_found');
}

/**
 * The customer accepts the extra work. The diary is re-walked first, in the same transaction as
 * the acceptance: if no day can take it, the quote stays as it was. The handyman's answer is not
 * this function; he does not see the price here either.
 */
export async function acceptExtraWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const plan = await withBusiness(db, context, async (scope) => {
    await authoriseCustomer(scope, input.byPartyId, input.jobId);
    const rows = await latestExtra(scope, input.jobId);
    const open = rows.find((row) => row.status === 'proposed' || row.status === 'held');
    const accepted = rows.find((row) => row.status === 'accepted');
    if (!open && accepted?.taskId) {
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

    const booking = await loadJobBooking(scope, input.jobId);
    if (!booking || booking.status !== 'confirmed') throw new JobCommandError('not_booked');
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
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
          eq(assignments.jobId, input.jobId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (!job || !lead) throw new JobCommandError('not_found');
    const version = await loadQuoteVersion(scope, open.quoteVersionId);
    const title = version?.lines.find((line) => line.lineKey === open.lineKey)?.description ?? 'Extra work';
    const actor = partyActor(input.byPartyId);
    const moved = await rewalkBooking(
      scope,
      { bookingId: booking.id, minutes: open.bookedMinutes + open.minutes, by: actor },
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
    await scope.tx
      .update(extraWork)
      .set({ status: 'accepted', taskId, acceptedBy: input.byPartyId })
      .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, open.id)));
    await appendEvent(scope, {
      type: 'extra.work_accepted',
      actor,
      subjectId: open.id,
      payload: { quoteVersionId: open.quoteVersionId, taskId },
      idempotencyKey: `extra.work_accepted:${open.id}`,
      jobId: input.jobId,
    });
    return {
      write: true as const,
      extraWorkId: open.id,
      lineKey: open.lineKey,
      taskId,
      day: moved.day,
      dateChanged: moved.dateChanged,
      toPartyId: job.customerPartyId,
      handymanName: lead.name,
      title,
      bookingId: booking.id,
    };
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
  input: { jobId: string; byPartyId: string },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const plan = await withBusiness(db, context, async (scope) => {
    await authoriseCustomer(scope, input.byPartyId, input.jobId);
    const rows = await latestExtra(scope, input.jobId);
    const open = rows.find((row) => row.status === 'proposed' || row.status === 'held');
    const declined = rows.find((row) => row.status === 'declined');
    if (open?.status === 'held') throw new JobCommandError('waiting_for_operator');
    if (!open && declined)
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
    await scope.tx
      .update(extraWork)
      .set({ status: 'declined' })
      .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, open.id)));
    await appendEvent(scope, {
      type: 'extra.work_declined',
      actor: partyActor(input.byPartyId),
      subjectId: open.id,
      payload: { quoteVersionId: open.quoteVersionId },
      idempotencyKey: `extra.work_declined:${open.id}`,
      jobId: input.jobId,
    });
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    const [lead] = await scope.tx
      .select({ name: parties.displayName })
      .from(assignments)
      .innerJoin(
        parties,
        and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
      )
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, input.jobId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    return {
      write: true as const,
      extraWorkId: open.id,
      lineKey: open.lineKey,
      toPartyId: job?.customerPartyId ?? '',
      name: lead?.name ?? 'Your handyman',
    };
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

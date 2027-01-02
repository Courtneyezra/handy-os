import { customerInputSequence, nudgeHandyman } from '@handy-os/comms';
/**
 * From booked to done: the handyman's taps, the photos, the completion gate, and extra work found
 * on site.
 *
 * A tap is recorded here and the customer is told afterwards, through the scheduling notices (the one
 * gate: SMS, but for the ask about extra or changed work, which goes on WhatsApp). The price of extra
 * work is written only by the price writer. Accepting it extends the job's invoice through the money
 * package, so the balance asked is the balance the customer is shown. Extra work never moves the visit under way: scheduling's `placeExtraWork` keeps it there or
 * gives the extra alone a later day, which the customer is shown before they answer. The acceptance
 * and the diary are one transaction, so a diary that cannot take the work leaves the quote unaccepted.
 *
 * EXTRA_WORK: the customer is asked, and the quote that stands is replaced only when they accept.
 * Work a handyman describes is priced first (./found-work). A receipt above what the quote allowed is
 * proposed here at the receipt's price. Extra work held for the operator is asked of the customer
 * the same way once approved. Finishing the job withdraws what nobody answered. COMPLETION_SIGNOFF is
 * applied by `completionGate` before anything is stored as finished.
 */
import { serviceAddressOf } from '@handy-os/desk';
import { randomUUID } from 'node:crypto';
import type { GateDeps } from '@handy-os/comms';
import {
  EXTRA_WORK_ASK_TEMPLATE,
  greetingFirstName,
  exceptionKey,
  isUuid,
  OPEN_EXTRA_WORK_STATUSES,
  type FoundWorkChangeKind,
  partyActor,
  type Actor,
  type Capability,
  type JobCategory,
  type JobStage,
  type ProgressStep,
} from '@handy-os/contracts';
import {
  jobContactPartyId,
  appendEvent,
  DuplicateEventError,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseBelowPaid, resolveException, transitionJobStage } from '@handy-os/desk';
import { completionGate, formatPence } from '@handy-os/domain';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import { extendInvoice, invoiceAgainstQuotePence, invoiceBalance, type QuotedLine } from '@handy-os/money';
import {
  acceptOfferedWithin,
  approveOrEditQuote,
  createQuoteLink,
  decideHeldQuote,
  declineOfferedWithin,
  loadQuoteForJob,
  loadQuoteVersion,
  onSiteMinutes,
  serviceOptionOfLine,
  StaleQuoteVersionError,
  withdrawOfferWithin,
  type QuoteLineView,
  type QuoteVersionView,
} from '@handy-os/quoting';
import {
  arrivalWords,
  BookingNotConfirmedError,
  closeBookingMove,
  growVisit,
  loadJobBooking,
  lockDiary,
  lockedBooking,
  openMoveOf,
  placeExtraWork,
  sendJobAsk,
  sendJobNotice,
  ukDateWords,
  diaryMinutes,
  extraVisitsOfJob,
  type SlotType,
} from '@handy-os/scheduling';
import { and, desc, eq, getTableColumns, inArray, isNull, ne, isNotNull } from 'drizzle-orm';
import { documentUploaded, type ObjectStore } from './storage';
import { earlyStartYesNeeded, holdStartForYes, type HeldAtDoor } from './door-yes';

const { assignments, documents, extraWork, jobCompletions, jobs, parties, quoteVersions, tasks } = schema;

const FINISHED = new Set<JobStage>(['done', 'closed', 'cancelled']);
const ALREADY_WORKING = new Set<JobStage>(['in_progress', 'verifying']);

export class JobCommandError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'not_booked'
      | 'out_of_order'
      | 'not_ready'
      | 'no_day'
      | 'visit_changed'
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
  /** I'm here was held: the customer has not yet asked us to start inside her 14 days. */
  waitingForYes?: true;
}

export interface ExtraWorkResult {
  extraWorkId: string;
  status: 'proposed' | 'held' | 'accepted' | 'declined';
  lineKey: string;
  /** Set once the customer has accepted: the first new task, or null when work only came off. */
  taskId?: string | null;
  /** The job's booked day, which accepting never changes. */
  day?: string;
  /** The first day of the later visit only the extra work was given; null when it stays with a visit already there. */
  laterDay?: string | null;
}

interface Assigned {
  /** His lead assignment: a job given back and taken again has its taps again, under the new one. */
  assignmentId: string;
  /** Who the visit is arranged with: the tenant on a tenant's repair. */
  customerPartyId: string;
  tenantsRepair: boolean;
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

const progressWords = (job: Assigned, step: ProgressResult['step']): string => {
  if (step === 'on_my_way') return `${job.handymanName} is on the way.`;
  if (step === 'arrived') return `${job.handymanName} has arrived.`;
  // A tenant signs nothing off, so they are asked how it went instead.
  if (job.tenantsRepair) return `${job.handymanName} has finished. Is everything working properly now?`;
  return `${job.handymanName} has finished the work.`;
};

export async function assignedJob(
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
      customerPartyId: jobContactPartyId,
      tenantPartyId: jobs.tenantPartyId,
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
    assignmentId: lead.id,
    customerPartyId: job.customerPartyId,
    tenantsRepair: !!job.tenantPartyId,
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
export async function lockJob(scope: BusinessScope, jobId: string): Promise<void> {
  if (!isUuid(jobId)) return;
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
}

export function requireBooked(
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
  now: Date,
): Promise<void> {
  const step = job.progressStep!;
  if (ALREADY_WORKING.has(job.stage)) {
    await scope.tx
      .update(jobs)
      .set({ progressStep: step })
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  } else {
    // The first tap starts the work: the stage moves with the tap, through the one stage writer.
    await transitionJobStage(scope, {
      jobId,
      to: 'in_progress',
      by: actor,
      evidence: `progress:${step}`,
      columns: { progressStep: step },
    });
  }
  await appendEvent(scope, {
    type: 'job.progress_reported',
    actor,
    subjectId: jobId,
    payload: { step },
    idempotencyKey: `progress:${jobId}:${step}:${job.assignmentId}`,
    jobId,
    // When he tapped, on the process's clock: arrived to complete is the job's real time (the Feed).
    occurredAt: now,
  });
}

/**
 * The handyman giving back a job he set off for or arrived at takes his tap with him: the job stays
 * in progress, and whoever takes it next taps on my way and arrived for himself. `key` names the
 * giving back, so a retry clears once. Nothing to clear before his first tap.
 */
export async function clearProgress(
  scope: BusinessScope,
  input: { jobId: string; step: ProgressStep | null; key: string; by: Actor },
  now: Date,
): Promise<void> {
  const { step } = input;
  if (step !== 'on_my_way' && step !== 'arrived') return;
  await scope.tx
    .update(jobs)
    .set({ progressStep: null })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  await appendEvent(scope, {
    type: 'job.progress_cleared',
    actor: input.by,
    subjectId: input.jobId,
    payload: { step },
    idempotencyKey: `job.progress_cleared:${input.key}`,
    jobId: input.jobId,
    occurredAt: now,
  });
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
  const plan = await withBusiness<{
    words: string;
    preparedThrough: Awaited<ReturnType<typeof customerInputSequence>>;
    toPartyId: string;
    assignmentId: string;
    held?: HeldAtDoor;
  }>(db, context, async (scope) => {
    // The job before its booking, the order a date change takes them in: the other way round deadlocks.
    await lockJob(scope, input.jobId);
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    if (!(await serviceAddressOf(scope, input.jobId)))
      throw new JobCommandError('not_ready', ['A full service address is needed before the visit.']);
    const words = progressWords(job, input.step);
    if (job.progressStep === input.step)
      return {
        words,
        preparedThrough: await customerInputSequence(scope, job.customerPartyId),
        toPartyId: job.customerPartyId,
        assignmentId: job.assignmentId,
      };
    if (input.step === 'on_my_way' && job.progressStep !== null) throw new JobCommandError('out_of_order');
    if (input.step === 'arrived' && job.progressStep !== 'on_my_way')
      throw new JobCommandError('out_of_order');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const actor = partyActor(input.byPartyId);
    const now = notices.now?.() ?? new Date();
    if (input.step === 'arrived') {
      // Work may not start inside the 14 days without her yes: ask her once and hold his start.
      const needed = await earlyStartYesNeeded(scope, input.jobId);
      if (needed) {
        const held = await holdStartForYes(scope, { jobId: input.jobId, bookingId: needed.bookingId }, now);
        return {
          held,
          words: held.words,
          preparedThrough: await customerInputSequence(scope, job.customerPartyId),
          toPartyId: job.customerPartyId,
          assignmentId: job.assignmentId,
        };
      }
      await resolveException(scope, {
        key: exceptionKey.earlyStartUnanswered(job.bookingId),
        resolution: 'cleared',
        by: actor,
        at: now,
      });
    }
    // He is setting off after all: a day the customer was asked to change for his lateness is kept.
    const booking = await lockedBooking(scope, job.bookingId);
    if (openMoveOf(booking)?.reason === 'running_late')
      await closeBookingMove(scope, { booking, outcome: 'visit_kept', by: actor }, now);
    await markInProgress(scope, input.jobId, { ...job, progressStep: input.step }, actor, now);
    return {
      words,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
      toPartyId: job.customerPartyId,
      assignmentId: job.assignmentId,
    };
  });
  if (!notices) throw new JobCommandError('notices_not_configured');
  if (plan.held) {
    await plan.held.send(db, context, notices);
    return { step: 'on_my_way', words: plan.words, waitingForYes: true };
  }
  await send(
    db,
    context,
    {
      toPartyId: plan.toPartyId,
      preparedThrough: plan.preparedThrough,
      jobId: input.jobId,
      body: plan.words,
      // As the tap's own: the next handyman's on my way is news to her, the same one's again is not.
      idempotencyKey: `progress:${input.jobId}:${input.step}:${plan.assignmentId}`,
    },
    notices,
  );
  return { step: input.step, words: plan.words };
}

export interface CompleteInput {
  jobId: string;
  byPartyId: string;
  verdict: 'happy' | 'not_happy' | null;
  reason: string | null;
  signature: { documentId: string } | null;
  nothingToReport: boolean;
  snags: string | null;
  extras: string | null;
  accessNotes: string | null;
}

/** Record handyman sign-off after the evidence gate; independent customer validation is still required. */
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
    const words = progressWords(job, 'complete');
    if (job.progressStep === 'complete' || job.stage === 'done')
      return {
        words,
        preparedThrough: await customerInputSequence(scope, job.customerPartyId),
        toPartyId: job.customerPartyId,
        send: true as const,
      };
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');

    await withdrawUnansweredExtra(scope, input.jobId, input.byPartyId);

    const taskRows = await scope.tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.businessId, scope.businessId),
          eq(tasks.jobId, input.jobId),
          ne(tasks.status, 'cancelled'),
        ),
      );
    const pictures = await scope.tx
      .select({
        taskId: documents.taskId,
        kind: documents.kind,
        storageKey: documents.storageKey,
        contentHash: documents.contentHash,
        durability: documents.durability,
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
      if (await documentUploaded(store, picture)) uploadedPictures.push(picture);
    }
    const reason = blankToNull(input.reason);
    const actor = partyActor(input.byPartyId);
    let signatureDocumentId: string | null = null;
    let signed = false;
    if (input.signature) {
      const [existing] = await scope.tx
        .select({
          id: documents.id,
          storageKey: documents.storageKey,
          kind: documents.kind,
          contentHash: documents.contentHash,
          durability: documents.durability,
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
      if (!(await documentUploaded(store, existing))) throw new JobCommandError('not_uploaded');
      signatureDocumentId = existing.id;
      signed = true;
    }
    const gate = completionGate({
      taskIds: taskRows.map((task) => task.id),
      photos: uploadedPictures.map((picture) => ({
        taskId: picture.taskId,
        phase: picture.kind === 'before' ? 'before' : 'after',
      })),
      signOff: { signature: signed, verdict: input.verdict ?? 'happy', reason },
      leftover: {
        nothingToReport: input.nothingToReport,
        snags: blankToNull(input.snags),
        extras: blankToNull(input.extras),
        accessNotes: blankToNull(input.accessNotes),
      },
    });
    if (!gate.ready) throw new JobCommandError('not_ready', gate.failures);
    if (!notices) throw new JobCommandError('notices_not_configured');

    const completionId = randomUUID();
    const now = new Date();
    await scope.tx.insert(jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId: input.jobId,
      verdict: input.verdict ?? 'happy',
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
      type: 'job.handyman_signed_off',
      actor,
      subjectId: completionId,
      payload: { jobId: input.jobId },
      idempotencyKey: `job.handyman_signed_off:${input.jobId}`,
      jobId: input.jobId,
    });
    await transitionJobStage(scope, {
      jobId: input.jobId,
      to: 'verifying',
      by: actor,
      evidence: `job.handyman_signed_off:${completionId}`,
      columns: { progressStep: 'complete' },
    });
    await appendEvent(scope, {
      type: 'job.progress_reported',
      actor,
      subjectId: input.jobId,
      payload: { step: 'complete' },
      idempotencyKey: `progress:${input.jobId}:complete`,
      jobId: input.jobId,
      occurredAt: now,
    });
    // The finished job goes to the handymen's Feed, apart from this request (orchestration feed.ts).
    await enqueueJob(scope, {
      type: 'feed.post_job',
      payload: { jobId: input.jobId },
      dedupeKey: `feed.post_job:${input.jobId}`,
    });
    // The words below go to the tenant; the landlord is the one who has to confirm and pay.
    if (job.tenantsRepair)
      await enqueueJob(scope, {
        type: 'landlord.finished_notice',
        payload: { jobId: input.jobId },
        dedupeKey: `landlord.finished_notice:${input.jobId}`,
      });
    return {
      words,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
      toPartyId: job.customerPartyId,
      send: true as const,
    };
  });
  if (!notices) throw new JobCommandError('notices_not_configured');
  await send(
    db,
    context,
    {
      toPartyId: plan.toPartyId,
      preparedThrough: plan.preparedThrough,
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
  materials?: ReadonlyArray<
    | { skuCode: string; quantity: number }
    | { name: string; quantity: number; receiptUnitPence: number; receiptDocumentId: string }
  >;
  /** An existing line whose time he is changing. The time is his to set. */
  changes?: ReadonlyArray<{ lineKey: string; minutes: number }>;
  /** He passes the extra line to the operator: the offer is held, and the customer is not asked yet. */
  sendToBen?: true;
}

/** The job's unanswered extra work, priced or not. A job has one at most. */
export async function openExtra(scope: BusinessScope, jobId: string) {
  const [row] = await scope.tx
    .select()
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        inArray(extraWork.status, [...OPEN_EXTRA_WORK_STATUSES]),
      ),
    );
  return row ?? null;
}

interface RowPrice {
  quoteVersionId: string | null;
  lineKey: string | null;
}

/** A row with its price. One still waiting for a price has none to show, decide or accept. */
function withPrice<T extends RowPrice>(row: T): T & { quoteVersionId: string; lineKey: string } {
  if (row.quoteVersionId === null || row.lineKey === null) throw new JobCommandError('not_found');
  return row as T & { quoteVersionId: string; lineKey: string };
}

/** Extra work nobody answered, closed because the job is finished. */
async function withdrawUnansweredExtra(scope: BusinessScope, jobId: string, byPartyId: string) {
  const open = await openExtra(scope, jobId);
  if (!open) return;
  if (open.quoteVersionId) {
    await withdrawOfferWithin(scope, { versionId: open.quoteVersionId, byPartyId });
    return;
  }
  const by = partyActor(byPartyId);
  await scope.tx
    .update(extraWork)
    .set({ status: 'withdrawn' })
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, open.id)));
  await appendEvent(scope, {
    type: 'extra.work_withdrawn',
    actor: by,
    subjectId: open.id,
    payload: {},
    idempotencyKey: `extra.work_withdrawn:${open.id}`,
    jobId,
  });
  await resolveException(scope, { key: exceptionKey.foundWork(open.id), resolution: 'cleared', by });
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

/** Whether a proposal changes or takes off agreed work, and does not only add to it. */
const altersAgreed = (offer: Pick<ExtraWorkOffer, 'changes'>): boolean =>
  offer.changes.some((change) => change.change !== 'added');

const movedBy = (pence: number): string =>
  pence === 0
    ? 'the price stays the same'
    : `the price goes ${pence > 0 ? 'up' : 'down'} by ${formatPence(Math.abs(pence))}`;

const proposedWords = (
  name: string,
  offer: Pick<
    ExtraWorkOffer,
    'title' | 'pricePence' | 'changes' | 'otherWorkChanged' | 'totalPence' | 'later' | 'noDay'
  >,
): string =>
  (altersAgreed(offer)
    ? `${name} suggests a change to the agreed work: ${offer.title}; ${movedBy(offer.pricePence)}`
    : `${name} has found extra work: ${offer.title}, ${formatPence(offer.pricePence)}`) +
  (offer.otherWorkChanged ? ', and the other work has been updated' : '') +
  `; new job total ${formatPence(offer.totalPence)}. It waits for you to accept it before he starts. ` +
  (offer.later
    ? `It does not fit the visit already booked, so only the extra work would be done on ${ukDateWords(offer.later.day)}, ${arrivalWords(offer.later.slot)}. `
    : '') +
  (offer.noDay ? 'There is no free day for it in the next four weeks yet. ' : '') +
  'Accept or decline it here:';

/** What extra work is texted with: the gate, and the address the job's quote link opens at. */
export type ExtraWorkNotices = GateDeps & {
  /** The link that is sent for a quote link's token: the customer accepts or declines on its page. */
  quoteLinkUrl(token: string): string;
};

/** One thing a proposal does to the job: adds a line, redoes an agreed one, or takes one off. */
export interface QuoteChange {
  change: FoundWorkChangeKind;
  /** The new line, or the agreed one that comes off. */
  line: QuoteLineView;
  /** The agreed line a changed one redoes. */
  was?: QuoteLineView;
}

/**
 * What a proposed version does to the one that stands. `replaced` names, for a new line that redoes
 * an agreed one, the key it redoes.
 */
export function changesOf(
  offered: QuoteVersionView,
  standing: QuoteVersionView,
  replaced: Readonly<Record<string, string>> = {},
): QuoteChange[] {
  const stood = new Set(standing.lines.map((line) => line.lineKey));
  const stays = new Set(offered.lines.map((line) => line.lineKey));
  const off = new Map(
    standing.lines
      .filter((line) => line.status !== 'declined' && !stays.has(line.lineKey))
      .map((line) => [line.lineKey, line]),
  );
  const fresh = offered.lines
    .filter((line) => !stood.has(line.lineKey))
    .map((line): QuoteChange => {
      const was = off.get(replaced[line.lineKey] ?? '');
      if (!was) return { change: 'added', line };
      off.delete(was.lineKey);
      return { change: 'changed', line, was };
    });
  return [...fresh, ...[...off.values()].map((line): QuoteChange => ({ change: 'removed', line }))];
}

/** What a change moves the price by. */
export const changePence = ({ change, line, was }: QuoteChange): number =>
  change === 'removed' ? -line.linePence : line.linePence - (was?.linePence ?? 0);

export interface ExtraWorkOffer {
  extraWorkId: string;
  title: string;
  /** What the price changes by: the new lines' own price less the agreed lines that come off. */
  pricePence: number;
  /** `lineKey` is the quote line the change is about, so a page can tell two lines of one name apart. */
  changes: Array<{
    change: FoundWorkChangeKind;
    title: string;
    was?: string;
    pricePence: number;
    lineKey?: string;
  }>;
  /** The handyman's video of the work. */
  videoId: string | null;
  /** His photos of it. */
  photoIds: string[];
  /** He also changed the time of a line that stood. */
  otherWorkChanged: boolean;
  /** The job as it would stand once accepted. */
  version: QuoteVersionView;
  totalPence: number;
  /** The days only the extra work would be given. Null when it stays with a visit the job has. */
  later: { day: string; slot: SlotType } | null;
  /** No day ahead can take it, so it cannot be accepted as things stand. */
  noDay: boolean;
}

/**
 * How much more of the diary the extra work asks for. The job is sized whole from the lines kept, as
 * any booking from a quote is, so a materials trip that now has room counts in full, and time booked
 * beyond the standing quote's own, such as a gift's, stays. Never less than the extra work's own
 * minutes: where the trip rule stops the job at its half day he is still there for them, and they
 * must fit the day like any other.
 */
async function addedMinutes(
  scope: BusinessScope,
  jobId: string,
  offered: QuoteVersionView,
  standing: QuoteVersionView,
): Promise<number> {
  const booking = await loadJobBooking(scope, jobId);
  const booked = (await extraVisitsOfJob(scope, jobId)).reduce(
    (sum, visit) => sum + visit.minutes,
    booking?.minutes ?? 0,
  );
  const kept = offered.lines.filter((line) => line.status !== 'declined');
  const stood = standing.lines.filter((line) => line.status !== 'declined');
  const beyond = booked - (await diaryMinutes(scope, onSiteMinutes(stood), stood));
  const grown = (await diaryMinutes(scope, onSiteMinutes(kept) + beyond, kept)) - booked;
  return Math.max(grown, onSiteMinutes(kept) - onSiteMinutes(stood));
}

/** The proposal's name: the work it adds or redoes, then the agreed work it takes off. */
function titleOf(changes: readonly QuoteChange[], offered: QuoteVersionView, lineKey: string): string {
  const done = changes.filter((c) => c.change !== 'removed').map((c) => c.line.description);
  const off = changes.filter((c) => c.change === 'removed').map((c) => c.line.description);
  return (
    [done.join(', '), off.length ? `${done.length ? 'taking' : 'Taking'} off ${off.join(', ')}` : '']
      .filter(Boolean)
      .join(', and ') ||
    (offered.lines.find((line) => line.lineKey === lineKey)?.description ?? 'Extra work')
  );
}

interface OfferRow {
  id: string;
  lineKey: string;
  quoteVersionId: string;
  replacedLines?: Record<string, string>;
  videoId?: string | null;
  photoIds?: string[];
}

/**
 * The offer behind an open row: what it changes and by how much, whether the lines that stood were
 * re-timed too, the new total, and when new work would be done as the diary stands now.
 */
async function offerOf(
  scope: BusinessScope,
  jobId: string,
  row: OfferRow,
  now: Date,
): Promise<ExtraWorkOffer> {
  const offered = await loadQuoteVersion(scope, row.quoteVersionId);
  const standing = (await loadQuoteForJob(scope, jobId))?.current;
  if (!offered || !standing) throw new JobCommandError('not_found');
  const before = new Map(standing.lines.map((line) => [line.lineKey, line]));
  const kept = offered.lines.filter((line) => before.has(line.lineKey));
  const changes = changesOf(offered, standing, row.replacedLines);
  const booking = await loadJobBooking(scope, jobId);
  const minutes = booking?.status === 'confirmed' ? await addedMinutes(scope, jobId, offered, standing) : 0;
  // Work that takes no more time leaves the diary as it is: nothing is placed.
  const place = minutes > 0 ? await placeExtraWork(scope, { jobId, minutes }, now) : undefined;
  return {
    extraWorkId: row.id,
    title: titleOf(changes, offered, row.lineKey),
    pricePence: changes.reduce((sum, change) => sum + changePence(change), 0),
    changes: shownChanges(changes).map((shown, index) => ({
      ...shown,
      lineKey: changes[index]!.line.lineKey,
    })),
    videoId: row.videoId ?? null,
    photoIds: row.photoIds ?? [],
    otherWorkChanged: kept.some((line) => before.get(line.lineKey)?.minutes !== line.minutes),
    version: offered,
    // All in: the invoice keeps its fee lines (the evening fee, a window credit, a late fee) and any line staff added outside the quote, which the quote's own total does not carry, and keeps off a line staff took off, which it does; the paid page's balance reads the same sum.
    totalPence:
      offered.totalPence -
      (await endedWindowPence(scope, jobId, offered)) +
      (await invoiceAgainstQuotePence(scope, jobId, quotedLinesOf(offered))),
    later: place?.kind === 'later' ? { day: place.day, slot: place.slot } : null,
    noDay: place === null,
  };
}

/** The changes as the customer reads them: each by name, with what it moves the price by. */
const shownChanges = (changes: readonly QuoteChange[]): ExtraWorkOffer['changes'] =>
  changes.map((c) => ({
    change: c.change,
    title: c.line.description,
    ...(c.was ? { was: c.was.description } : {}),
    pricePence: changePence(c),
  }));

const answerOf = (
  changes: readonly QuoteChange[],
  title: string,
  now: Date,
): NonNullable<(typeof extraWork.$inferSelect)['answer']> => ({
  at: now.toISOString(),
  title,
  pricePence: changes.reduce((sum, change) => sum + changePence(change), 0),
  changes: shownChanges(changes),
});

/** The changes the customer has answered on this job, oldest first, as they were shown them. */
export async function answeredExtraWork(scope: BusinessScope, jobId: string) {
  const rows = await scope.tx
    .select({
      id: extraWork.id,
      status: extraWork.status,
      videoId: extraWork.videoId,
      photoIds: extraWork.photoIds,
      answer: extraWork.answer,
    })
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.jobId, jobId),
        inArray(extraWork.status, ['accepted', 'declined']),
        isNotNull(extraWork.answer),
      ),
    );
  return rows
    .map((row) => ({
      extraWorkId: row.id,
      outcome: row.status === 'accepted' ? ('accepted' as const) : ('declined' as const),
      videoId: row.videoId,
      photoIds: row.photoIds,
      ...row.answer!,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The extra work waiting for the customer's answer, as their quote page shows it. Null when none is. */
export async function pendingExtraWork(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<ExtraWorkOffer | null> {
  const row = await openExtra(scope, jobId);
  return row?.status === 'proposed' ? offerOf(scope, jobId, withPrice(row), now) : null;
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

/** What the customer of a paid job owes in all, has paid, and has left to pay. */
export interface PaidJobMoney {
  totalPence: number;
  paidPence: number;
  balancePence: number;
  /** The invoice's own balance: the balance payment link asks for this, which can differ from `balancePence`. */
  outstandingPence: number;
  /** The job's approved version when accepted extra work has made it the job as it now stands; else null. */
  extended: QuoteVersionView | null;
}

/** A version's lines the customer has not declined, as money prices them, each with its key. */
export const quotedLinesOf = (version: QuoteVersionView): QuotedLine[] =>
  version.lines
    .filter((line) => line.status !== 'declined')
    .map((line) => ({
      category: line.category,
      labourPence: line.labourPence,
      materialsPence: line.materialsPence,
      adjustmentPence: line.adjustmentPence,
      vatRateBps: line.vatRateBps,
      option: serviceOptionOfLine(line) ?? undefined,
      lineKey: line.lineKey,
    }));

/** What a version still counts for a paid arrival window the customer has since given up for an evening. */
async function endedWindowPence(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
): Promise<number> {
  const [paid] = await scope.tx
    .select({ arrival: schema.checkouts.arrival })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    );
  if (!paid || paid.arrival?.kind === 'window') return 0;
  return version.lines
    .filter((line) => line.status !== 'declined' && serviceOptionOfLine(line) === 'arrival_window')
    .reduce((sum, line) => sum + line.linePence, 0);
}

/**
 * A paid job's money as the customer's quote page and the desk both state it: what her invoice comes
 * to, what she has paid against it and what is left. Once she has accepted extra work it is the job's
 * approved version, with the fees and staff-added lines already on the invoice and without the lines
 * staff took off it, less what she has paid.
 */
export async function paidJobMoney(
  scope: BusinessScope,
  input: { jobId: string; invoiceId: string; standing: QuoteVersionView | null },
): Promise<PaidJobMoney> {
  const invoice = await invoiceBalance(scope, input.invoiceId);
  const extended = (await hasAcceptedExtraWork(scope, input.jobId)) ? input.standing : null;
  // A window a move into an evening ended is off the invoice, so a version still carrying it at its sold price is short of it.
  const endedWindow = extended ? await endedWindowPence(scope, input.jobId, extended) : 0;
  const totalPence = extended
    ? extended.totalPence -
      endedWindow +
      (await invoiceAgainstQuotePence(scope, input.jobId, quotedLinesOf(extended)))
    : invoice.totalGrossPence;
  return {
    totalPence,
    paidPence: invoice.paidPence,
    balancePence: extended ? Math.max(0, totalPence - invoice.paidPence) : invoice.outstandingPence,
    outstandingPence: invoice.outstandingPence,
    extended,
  };
}

interface StandingExtra {
  extraWorkId: string;
  status: 'proposed' | 'held';
  lineKey: string;
  /**
   * What the customer is asked, while the proposal waits for them, and the quote link they answer on.
   * The two names fill the template that goes once their WhatsApp window has shut.
   */
  notice: {
    preparedThrough: number;
    toPartyId: string;
    customerFirstName: string;
    handymanFirstName: string;
    words: string;
    token: string;
  } | null;
}

/** An open proposal, and what the customer is told of it. Anything not yet with them reads as held. */
export async function standingExtra(
  scope: BusinessScope,
  jobId: string,
  row: { id: string; status: string } & RowPrice,
  by: Actor,
  now: Date,
): Promise<StandingExtra> {
  const status = row.status === 'proposed' ? 'proposed' : 'held';
  const answer = { extraWorkId: row.id, status, lineKey: row.lineKey ?? '' } as const;
  if (status === 'held') return { ...answer, notice: null };
  const offer = await offerOf(scope, jobId, withPrice(row), now);
  const people = await jobPeople(scope, jobId);
  const link = await createQuoteLink(scope, { quoteId: offer.version.quoteId, by });
  return {
    ...answer,
    notice: {
      toPartyId: people.customerPartyId,
      customerFirstName: await firstNameOf(scope, people.customerPartyId),
      handymanFirstName: greetingFirstName(people.lead?.name ?? '') || 'your handyman',
      preparedThrough: await customerInputSequence(scope, people.customerPartyId),
      words: proposedWords(people.lead?.name ?? 'Your handyman', offer),
      token: link.token,
    },
  };
}

/** The party's first name, or nothing where there is none to greet by. */
async function firstNameOf(scope: BusinessScope, partyId: string): Promise<string> {
  const [party] = await scope.tx
    .select({ name: parties.displayName, erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return (party && !party.erasedAt && greetingFirstName(party.name)) || '';
}

/** Ask the customer, once per proposal, with the link to the page they answer on. */
export async function askCustomer(
  db: Database,
  context: BusinessContext,
  jobId: string,
  extra: StandingExtra,
  notices: ExtraWorkNotices | null | undefined,
): Promise<ExtraWorkResult> {
  if (extra.notice) {
    if (!notices) throw new JobCommandError('notices_not_configured');
    await sendJobAsk(
      db,
      context,
      {
        toPartyId: extra.notice.toPartyId,
        preparedThrough: extra.notice.preparedThrough,
        jobId,
        body: `${extra.notice.words} ${notices.quoteLinkUrl(extra.notice.token)}`,
        idempotencyKey: `extra.proposed:${extra.extraWorkId}`,
      },
      {
        id: EXTRA_WORK_ASK_TEMPLATE,
        variables: {
          '1': extra.notice.customerFirstName,
          '2': extra.notice.handymanFirstName,
          '3': extra.notice.token,
        },
      },
      notices,
    );
  }
  return { extraWorkId: extra.extraWorkId, status: extra.status, lineKey: extra.lineKey };
}

/**
 * The handyman re-quotes work he found on site. The customer is asked and the standing quote is
 * not replaced. When he sends the extra line to the operator, the operator is asked first, and the
 * customer once the operator approves it. The answer carries no price: the price is in the customer's message.
 */
export async function proposeExtraWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    line: ExtraLine;
    /**
     * Materials alone, no time: a receipt above what the quote allowed, put to the customer before
     * the work continues. Its line key says so (`materials-`), and it may carry no minutes.
     */
    materialsOnly?: boolean;
  },
  notices?: ExtraWorkNotices | null,
): Promise<ExtraWorkResult> {
  if (!input.materialsOnly && input.line.minutes < 1) throw new JobCommandError('out_of_order');
  const at = () => notices?.now?.() ?? new Date();
  const preview = await withBusiness(db, context, async (scope) => {
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');
    const open = await openExtra(scope, input.jobId);
    if (open)
      return { open: await standingExtra(scope, input.jobId, open, partyActor(input.byPartyId), at()) };
    const quote = await loadQuoteForJob(scope, input.jobId);
    if (!quote?.current || quote.current.status !== 'approved')
      throw new JobCommandError('quote_not_approved');
    return { open: null, versionId: quote.current.id, bookedMinutes: job.bookingMinutes };
  });
  if (preview.open) return askCustomer(db, context, input.jobId, preview.open, notices);

  const lineKey = `${input.materialsOnly ? 'materials' : 'extra'}-${randomUUID()}`;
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
    ...(input.line.sendToBen ? { sentToOperator: [lineKey] } : {}),
  });
  const extraWorkId = randomUUID();
  const saved = await withBusiness(db, context, async (scope) => {
    const again = await openExtra(scope, input.jobId);
    if (again) return standingExtra(scope, input.jobId, again, partyActor(input.byPartyId), at());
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
    return standingExtra(scope, input.jobId, row, partyActor(input.byPartyId), at());
  });
  return askCustomer(db, context, input.jobId, saved, notices);
}

/**
 * The operator decides extra work the handyman sent over, which is held. Approved, it is asked of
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
    return withPrice(row);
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
    return standingExtra(
      scope,
      input.jobId,
      row,
      partyActor(input.byPartyId),
      notices?.now?.() ?? new Date(),
    );
  });
  return askCustomer(db, context, input.jobId, offered, notices);
}

/**
 * The job's extra work, latest first. An answer that names a proposal is for that one only: when the
 * latest is another, it is refused, so a customer never answers work they were not shown.
 */
async function latestExtra(scope: BusinessScope, jobId: string, named: string | undefined) {
  const rows = await scope.tx
    .select(getTableColumns(extraWork))
    .from(extraWork)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, extraWork.businessId), eq(quoteVersions.id, extraWork.quoteVersionId)),
    )
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.jobId, jobId)))
    // A job has one quote; its version number orders proposals even when creation times tie.
    .orderBy(desc(quoteVersions.versionNo));
  if (named !== undefined && rows[0]?.id !== named) throw new JobCommandError('out_of_order');
  return rows.map(withPrice);
}

const isUnanswered = (row: { status: string }) =>
  (OPEN_EXTRA_WORK_STATUSES as readonly string[]).includes(row.status);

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

/** The tasks of agreed work that is not to be done as agreed. One still to do is cancelled for each line. */
async function cancelTasksOf(
  scope: BusinessScope,
  jobId: string,
  lines: readonly QuoteLineView[],
  cause: { extraWorkId: string; by: Actor },
) {
  for (const line of lines) {
    const [task] = await scope.tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.businessId, scope.businessId),
          eq(tasks.jobId, jobId),
          eq(tasks.title, line.description),
          inArray(tasks.status, ['pending', 'blocked', 'in_progress']),
        ),
      )
      .orderBy(tasks.createdAt, tasks.id)
      .limit(1);
    if (!task) continue;
    await scope.tx
      .update(tasks)
      .set({ status: 'cancelled' })
      .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.id, task.id)));
    await appendEvent(scope, {
      type: 'task.cancelled',
      actor: cause.by,
      subjectId: task.id,
      payload: { jobId, extraWorkId: cause.extraWorkId },
      idempotencyKey: `task.cancelled:${task.id}`,
      jobId,
    });
  }
}

/**
 * The customer accepts the extra work. The diary is written first, in the same transaction as the
 * acceptance: if no day can take it, the quote stays as it was. The visit under way keeps its day
 * and start; extra it cannot hold gets a later visit of its own. Accepting adds the quote's
 * lines, VAT on each one, to the job's invoice, so the balance asked of the provider is the balance
 * the customer is shown. His pay stays his share of the labour net of VAT, and is written when the
 * job is signed off. The handyman's answer is not this function; he does not see the price here either.
 */
export async function acceptExtraWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    extraWorkId?: string;
    /**
     * The later visit the person answering was shown, or null when they were shown none. The diary
     * may have changed since: another answer is refused. Left out, nothing was shown to hold it to.
     */
    shownLater?: { day: string; slot: SlotType } | null;
  },
  notices?: GateDeps | null,
): Promise<ExtraWorkResult> {
  const answer = async (scope: BusinessScope) => {
    await lockJob(scope, input.jobId);
    await authoriseCustomer(scope, input.byPartyId, input.jobId);
    const rows = await latestExtra(scope, input.jobId, input.extraWorkId);
    const open = rows.find(isUnanswered);
    const accepted = rows[0]?.status === 'accepted' ? rows[0] : null;
    if (accepted) {
      const booking = await loadJobBooking(scope, input.jobId);
      if (!booking || booking.status !== 'confirmed') throw new JobCommandError('not_booked');
      return {
        write: false as const,
        extraWorkId: accepted.id,
        lineKey: accepted.lineKey,
        taskId: accepted.taskId,
        day: booking.firstDay,
        later: accepted.visitDays ? { day: accepted.visitDays[0]!, slot: accepted.visitSlot! } : null,
        toPartyId: '',
        preparedThrough: 0,
        handymanName: '',
        title: '',
        altered: false,
      };
    }
    if (open && open.status !== 'proposed') throw new JobCommandError('waiting_for_operator');
    if (!open) throw new JobCommandError('not_found');
    if (!notices) throw new JobCommandError('notices_not_configured');

    const { customerPartyId, stage, lead } = await jobPeople(scope, input.jobId);
    // Extra work is accepted before it is done: a finished job's booking is not moved.
    if (FINISHED.has(stage)) throw new JobCommandError('out_of_order');
    const booking = await loadJobBooking(scope, input.jobId);
    if (!booking || booking.status !== 'confirmed') throw new JobCommandError('not_booked');
    const offered = await loadQuoteVersion(scope, open.quoteVersionId);
    const standing = (await loadQuoteForJob(scope, input.jobId))?.current;
    if (!lead || !offered || !standing) throw new JobCommandError('not_found');
    const changes = changesOf(offered, standing, open.replacedLines);
    const title = titleOf(changes, offered, open.lineKey);
    const actor = partyActor(input.byPartyId);
    const now = notices.now?.() ?? new Date();
    await lockDiary(scope, booking.contractorPartyId);
    const minutes = await addedMinutes(scope, input.jobId, offered, standing);
    // Work that takes no more time leaves the diary as it is: the visit is never shortened here.
    const place =
      minutes > 0
        ? await placeExtraWork(scope, { jobId: input.jobId, minutes }, now).catch((error: unknown) => {
            if (error instanceof BookingNotConfirmedError) throw new JobCommandError('not_booked');
            throw error;
          })
        : undefined;
    if (place === null) throw new JobCommandError('no_day');
    const later = place?.kind === 'later' ? place : null;
    const shown = input.shownLater;
    if (shown !== undefined && (shown?.day !== later?.day || shown?.slot !== later?.slot))
      throw new JobCommandError('visit_changed');
    if (place?.kind === 'current')
      await growVisit(scope, { jobId: input.jobId, place, by: actor, cause: open.id }, now);
    await acceptOfferedWithin(scope, { versionId: open.quoteVersionId, byPartyId: input.byPartyId });
    await cancelTasksOf(
      scope,
      input.jobId,
      changes.flatMap((c) => (c.change === 'removed' ? [c.line] : (c.was ?? []))),
      { extraWorkId: open.id, by: actor },
    );
    const made: string[] = [];
    for (const { line } of changes.filter((c) => c.change !== 'removed')) {
      const taskId = randomUUID();
      await scope.tx.insert(tasks).values({
        id: taskId,
        businessId: scope.businessId,
        jobId: input.jobId,
        title: line.description,
        assigneePartyId: lead.partyId,
        capability: 'human',
        estimatedMinutes: line.minutes,
        status: 'pending',
      });
      await appendEvent(scope, {
        type: 'task.created',
        actor,
        subjectId: taskId,
        payload: { jobId: input.jobId },
        idempotencyKey: `task.created:extra:${open.id}${made.length ? `:${line.lineKey}` : ''}`,
        jobId: input.jobId,
      });
      made.push(taskId);
    }
    const taskId = made[0] ?? null;
    const answered = await scope.tx
      .update(extraWork)
      .set({
        status: 'accepted',
        taskId,
        acceptedBy: input.byPartyId,
        answer: answerOf(changes, title, now),
        visitDays: later?.days ?? null,
        visitSlot: later?.slot ?? null,
        visitMinutes: later?.minutes ?? null,
      })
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
      payload: {
        quoteVersionId: open.quoteVersionId,
        ...(taskId ? { taskId } : {}),
        ...(later ? { visit: { day: later.day, slot: later.slot, minutes: later.minutes } } : {}),
      },
      idempotencyKey: `extra.work_accepted:${open.id}`,
      jobId: input.jobId,
    });
    // One message for one agreed change: the later visit's notice already says the work changed.
    await nudgeHandyman(
      scope,
      {
        jobId: input.jobId,
        contractorPartyId: later ? booking.contractorPartyId : lead.partyId,
        kind: later ? 'extra_visit_booked' : 'work_changed',
        subjectId: open.id,
        key: `${later ? 'extra_visit' : 'work_changed'}:${open.id}`,
      },
      now,
    );
    await extendInvoice(scope, {
      jobId: input.jobId,
      lines: quotedLinesOf(offered),
      totalPence: offered.totalPence,
      by: actor,
      extraWorkId: open.id,
    });
    return {
      write: true as const,
      extraWorkId: open.id,
      lineKey: open.lineKey,
      taskId,
      day: booking.firstDay,
      later: later ? { day: later.day, slot: later.slot } : null,
      toPartyId: customerPartyId,
      preparedThrough: await customerInputSequence(scope, customerPartyId),
      handymanName: lead.name,
      title,
      altered: changes.some((c) => c.change !== 'added'),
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
        preparedThrough: plan.preparedThrough,
        jobId: input.jobId,
        body: plan.later
          ? `${plan.handymanName} will do the ${plan.altered ? 'changed' : 'extra'} work (${plan.title}) on a later visit, ${ukDateWords(plan.later.day)}, ${arrivalWords(plan.later.slot)}. The visit already booked stays as it is.`
          : plan.altered
            ? `Your change to the agreed work is made: ${plan.title}.`
            : `${plan.handymanName} will do the extra work (${plan.title}).`,
        idempotencyKey: `extra.accepted:${plan.extraWorkId}`,
      },
      notices,
    );
  }
  return {
    extraWorkId: plan.extraWorkId,
    status: 'accepted',
    lineKey: plan.lineKey,
    taskId: plan.taskId,
    day: plan.day,
    laterDay: plan.later?.day ?? null,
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
    const open = rows.find(isUnanswered);
    const declined = rows[0]?.status === 'declined' ? rows[0] : null;
    if (open && open.status !== 'proposed') throw new JobCommandError('waiting_for_operator');
    if (declined)
      return {
        write: false as const,
        extraWorkId: declined.id,
        lineKey: declined.lineKey,
        toPartyId: '',
        preparedThrough: 0,
        name: '',
        altered: false,
      };
    if (!open || open.status !== 'proposed') throw new JobCommandError('not_found');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const offered = await loadQuoteVersion(scope, open.quoteVersionId);
    const standing = (await loadQuoteForJob(scope, input.jobId))?.current;
    if (!offered || !standing) throw new JobCommandError('not_found');
    const changes = changesOf(offered, standing, open.replacedLines);
    const answer = answerOf(changes, titleOf(changes, offered, open.lineKey), notices.now?.() ?? new Date());
    await declineOfferedWithin(scope, { versionId: open.quoteVersionId, byPartyId: input.byPartyId });
    const answered = await scope.tx
      .update(extraWork)
      .set({ status: 'declined', answer })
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
      preparedThrough: await customerInputSequence(scope, customerPartyId),
      name: lead?.name ?? 'Your handyman',
      altered: answer.changes.some((change) => change.change !== 'added'),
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
        preparedThrough: plan.preparedThrough,
        jobId: input.jobId,
        body: `${plan.altered ? 'The change to the agreed work was not made' : 'The extra work was not added'}. Your booking with ${plan.name} still stands.`,
        idempotencyKey: `extra.declined.notice:${plan.extraWorkId}`,
      },
      notices,
    );
  }
  return { extraWorkId: plan.extraWorkId, status: 'declined', lineKey: plan.lineKey };
}

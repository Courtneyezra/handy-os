/**
 * Customer confirmation is independent of the handyman's completion tap.
 *
 * A completion that fails its checks only for what the handyman can put right (his photos, the
 * leftover report, his sign-off) goes back to him first, with what is missing listed, and reaches
 * Ben (`completion_validation_failed`) only if it still fails two working hours later
 * (`completionBackstop`; the founder's decision of 18 Nov 2026, ruling 248). A failure that is the customer's or Ben's (she
 * is not happy, or the job has a card open that holds it, `holdingExceptions`) is Ben's at once.
 *
 * Ben's card is raised only by something new: the customer's own answer, or the end of the handyman's
 * two hours. A check run again (a photo arriving, the last other card clearing, Ben asking for it) can
 * pass the job, which clears the card, and never raises one. The invoice is held by the failed check
 * itself, card or no card.
 */
import { exceptionKey, partyActor, systemActor, type CustomerCompletionRequest } from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { handymanOf, holdForHandyman, isHandymanCompletionFailure } from '@handy-os/comms';
import {
  holdingExceptions,
  isRepairJob,
  linkMayActForSend,
  openRepair,
  openException,
  repairActorOf,
  repairRecordOf,
  raiseException,
  resolveException,
  transitionJobStage,
} from '@handy-os/desk';
import { completionGate, validateCompletion } from '@handy-os/domain';
import type { Principal } from '@handy-os/identity';
import { findQuoteLink } from '@handy-os/quoting';
import { CONTACT_HOURS } from '@handy-os/scheduling';
import { randomUUID } from 'node:crypto';
import { and, count, eq, ne } from 'drizzle-orm';
import { assignByOperator, lockJobRow } from './assignments';
import { JobCommandError } from './job-progress';
import { documentUploaded } from './storage';
import type { DocumentStore } from '@handy-os/money';

const { jobs, jobCompletions, documents, tasks, exceptions } = schema;

export async function confirmCustomerCompletion(
  db: Database,
  context: BusinessContext,
  input: CustomerCompletionRequest & { jobId: string; byPartyId: string; linkToken: string },
  store: DocumentStore,
): Promise<{ status: 'passed' | 'failed' }> {
  const result = await validateCustomerCompletion(db, context, input.jobId, store, input, {
    handymanFirst: true,
    raise: true,
  });
  if (!result) throw new JobCommandError('not_ready');
  return { status: result.status };
}

async function validateCustomerCompletion(
  db: Database,
  context: BusinessContext,
  jobId: string,
  store: DocumentStore,
  input?: CustomerCompletionRequest & { byPartyId: string; linkToken: string },
  options: { handymanFirst?: boolean; raise?: boolean } = {},
): Promise<{
  status: 'passed' | 'failed';
  failures: string[];
  /** Failed, and Ben has already asked for it to be put right. */
  settled: boolean;
} | null> {
  return withBusiness(db, context, async (scope) => {
    // The repair's record before the job row, the order every other caller takes them in.
    // A repair with no record yet has it opened here, before the job row is locked, so a first open
    // by issuance or the desk and this sign-off take the record and the job in the same order.
    if (input && !(await repairRecordOf(scope, jobId, 'share')) && (await isRepairJob(scope, jobId)))
      await openRepair(scope, jobId, partyActor(input.byPartyId));
    const [job] = await scope.tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
      .for('update');
    // A role alone never lets someone confirm another customer's work.
    if (!job) {
      if (!input) return null;
      throw new JobCommandError('not_found');
    }
    // The link presented is still this job's link, read in the transaction that signs: a copy retired
    // by a rotation after the request was admitted signs nothing, whoever the signer is.
    if (input && (await findQuoteLink(scope, input.linkToken))?.jobId !== job.id)
      throw new JobCommandError('not_found');
    // Only the one who holds the sign-off confirms: the recorded payer, unless the desk handed it on.
    if (input && (await repairActorOf(scope, job.id)) !== input.byPartyId)
      throw new JobCommandError('not_found');
    // A repair is signed off by whoever holds it now; a former manager's retained link is no right.
    if (input && !(await linkMayActForSend(scope, job.id, 'sign_off')))
      throw new JobCommandError('not_found');
    const [completion] = await scope.tx
      .select()
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, job.id)));
    if (
      !input &&
      (!completion?.customerSignedAt || !['happy', 'not_happy'].includes(completion.verdict ?? ''))
    )
      return null;
    if (!completion || job.progressStep !== 'complete') throw new JobCommandError('not_ready');
    if (!['verifying', 'done', 'closed'].includes(job.stage)) throw new JobCommandError('out_of_order');
    if (completion.validationStatus === 'passed') {
      if (input && completion.verdict !== input.verdict) throw new JobCommandError('out_of_order');
      return { status: 'passed', failures: [], settled: false };
    }
    if (input?.verdict === 'not_happy' && !input.reason?.trim()) throw new JobCommandError('invalid');
    let settled = false;
    const now = new Date();
    const customerActor = input ? partyActor(input.byPartyId) : null;
    const validatorActor = systemActor('completion_validation');
    const verdict = input?.verdict ?? completion.verdict;
    const reason = input ? (input.reason?.trim() ?? null) : completion.reason;
    if (
      input &&
      customerActor &&
      (!completion.customerSignedAt || completion.verdict !== verdict || completion.reason !== reason)
    ) {
      const priorSigns = await scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, completion.id),
            eq(schema.events.type, 'job.customer_signed_off'),
          ),
        );
      await scope.tx
        .update(jobCompletions)
        .set({ customerSignedBy: customerActor, customerSignedAt: now, verdict, reason })
        .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.id, completion.id)));
      await appendEvent(scope, {
        type: 'job.customer_signed_off',
        actor: customerActor,
        subjectId: completion.id,
        payload: { jobId: job.id, verdict: input.verdict },
        idempotencyKey: `job.customer_signed_off:${job.id}:${priorSigns.length}`,
        jobId: job.id,
      });
    }
    const taskRows = await scope.tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, job.id), ne(tasks.status, 'cancelled')),
      );
    const pictures = await scope.tx
      .select()
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.jobId, job.id)));
    const photos = [];
    for (const picture of pictures) {
      if ((picture.kind === 'before' || picture.kind === 'after') && (await documentUploaded(store, picture)))
        photos.push({ taskId: picture.taskId, phase: picture.kind });
    }
    const evidence = completionGate({
      taskIds: taskRows.map((task) => task.id),
      photos,
      signOff: { signature: false, verdict: verdict ?? null, reason },
      leftover: completion,
    });
    const check = validateCompletion({
      handymanSigned: completion.completedBy.startsWith('party:'),
      customerSigned: true,
      customerHappy: verdict === 'happy',
      openExceptions: await holdingExceptions(scope, job.id),
      evidenceFailures: evidence.failures,
    });
    const status = check.passed ? 'passed' : 'failed';
    if (
      status !== completion.validationStatus ||
      JSON.stringify(check.failures) !== JSON.stringify(completion.validationFailures)
    ) {
      await scope.tx
        .update(jobCompletions)
        .set({ validationStatus: status, validationFailures: check.failures })
        .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.id, completion.id)));
      // Each changed verdict has its own audit key, including a retry after an exception is resolved.
      const prior = await scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, completion.id),
            eq(schema.events.type, 'job.completion_validated'),
          ),
        );
      await appendEvent(scope, {
        type: 'job.completion_validated',
        actor: validatorActor,
        subjectId: completion.id,
        payload: { jobId: job.id, passed: check.passed, failures: check.failures },
        idempotencyKey: `job.completion_validated:${job.id}:${prior.length}`,
        jobId: job.id,
      });
    }
    const handyman = options.handymanFirst ? await handymanOf(scope, job.id) : null;
    if (!check.passed && handyman && check.failures.every(isHandymanCompletionFailure)) {
      // His to put right first: he is told what is missing, and Ben has the card only if it still
      // fails two working hours later. Each failed round is its own hand-over.
      const [{ rounds } = { rounds: 0 }] = await scope.tx
        .select({ rounds: count() })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, completion.id),
            eq(schema.events.type, 'job.completion_validated'),
          ),
        );
      await holdForHandyman(
        scope,
        {
          jobId: job.id,
          contractorPartyId: handyman,
          reason: 'completion_validation_failed',
          subjectId: completion.id,
          key: `completion_validation:${job.id}:${rounds}`,
          notice: { kind: 'completion_returned', subjectId: randomUUID() },
          clock: CONTACT_HOURS,
        },
        now,
      );
    } else if (!check.passed) {
      settled = !input && (await askedToPutRight(scope, job.id, verdict));
      if (options.raise && !settled)
        await raiseCompletionCard(scope, job.id, completion.id, check.failures, now);
    } else {
      await resolveException(scope, {
        key: exceptionKey.completionValidation(job.id),
        resolution: 'cleared',
        by: validatorActor,
        at: now,
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: validatorActor,
        subjectId: completion.id,
        payload: { jobId: job.id, signOff: 'happy' },
        idempotencyKey: `job.completed:validated:${job.id}`,
        jobId: job.id,
      });
      if (job.stage !== 'done' && job.stage !== 'closed') {
        await transitionJobStage(scope, {
          jobId: job.id,
          to: 'done',
          by: validatorActor,
          evidence: `job.completed:${completion.id}`,
        });
      }
      await enqueueJob(
        scope,
        { type: 'invoice.present', payload: { jobId: job.id }, dedupeKey: `invoice.present:${job.id}` },
        now,
      );
    }
    return { status, failures: check.failures, settled };
  });
}

const raiseCompletionCard = (
  scope: BusinessScope,
  jobId: string,
  completionId: string,
  failures: string[],
  at: Date,
) =>
  raiseException(scope, {
    kind: 'held',
    reason: 'completion_validation_failed',
    key: exceptionKey.completionValidation(jobId),
    context: { completionId, failures },
    jobId,
    by: systemActor('completion_validation'),
    at,
  });

/**
 * Whether Ben has already asked for this unhappy answer to be put right: the card is settled until the
 * customer answers again, so a clock that fires afterwards does not bring it back.
 */
async function askedToPutRight(scope: BusinessScope, jobId: string, verdict: string | null) {
  if (verdict !== 'not_happy') return false;
  const [asked] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.publicKey, exceptionKey.completionValidation(jobId)),
        eq(exceptions.resolution, 'assigned'),
      ),
    )
    .limit(1);
  return !!asked;
}

/**
 * Retry validation using the customer's persisted signature, without signing on their behalf. It
 * passes the job or records what still fails; it raises no card. Null when there is nothing to check.
 */
export async function revalidateCustomerCompletion(
  db: Database,
  context: BusinessContext,
  jobId: string,
  store: DocumentStore,
) {
  return validateCustomerCompletion(db, context, jobId, store);
}

/**
 * The backstop of a completion handed back to the handyman: it is checked again, and if it still
 * fails Ben has the card (`completion_validation_failed`); if it passes now, the job is done. Without
 * the evidence store it cannot be checked again, so a completion still recorded as failed is carded.
 */
export async function completionBackstop(
  db: Database,
  context: BusinessContext,
  jobId: string,
  store: DocumentStore | null,
  now: Date = new Date(),
): Promise<'raised' | 'passed' | 'skipped'> {
  if (store) {
    try {
      const result = await validateCustomerCompletion(db, context, jobId, store, undefined, { raise: true });
      if (!result || result.settled) return 'skipped';
      return result.status === 'passed' ? 'passed' : 'raised';
    } catch (error) {
      if (error instanceof JobCommandError) return 'skipped';
      throw error;
    }
  }
  return withBusiness(db, context, async (scope) => {
    const [completion] = await scope.tx
      .select()
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, jobId)));
    if (completion?.validationStatus !== 'failed') return 'skipped';
    if (await askedToPutRight(scope, jobId, completion.verdict)) return 'skipped';
    await raiseCompletionCard(scope, jobId, completion.id, completion.validationFailures, now);
    return 'raised';
  });
}

/** The customer's words on a job Ben has asked to have put right, until its completion check passes. */
export async function wordsToPutRight(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [completion] = await scope.tx
    .select()
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, jobId)));
  if (!completion || completion.validationStatus === 'passed') return null;
  return (await askedToPutRight(scope, jobId, completion.verdict)) ? completion.reason : null;
}

/**
 * Ben asks whoever holds the job to put right what the customer is not happy with: the handyman is
 * told, and the card closes with the invoice still held by the failed check. On a job nobody holds, he
 * names who takes it. The customer's signature is left as it was.
 */
export async function askToPutRight(
  db: Database,
  principal: Principal,
  input: { jobId: string; contractorPartyId?: string },
  now: Date,
): Promise<void> {
  await withBusiness(db, principal, async (scope) => {
    await lockJobRow(scope, input.jobId);
    const open = await openException(scope, exceptionKey.completionValidation(input.jobId));
    const [completion] = await scope.tx
      .select()
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, input.jobId)));
    if (!open || completion?.verdict !== 'not_happy') throw new JobCommandError('not_ready');
    const holder = await handymanOf(scope, input.jobId);
    if (holder && input.contractorPartyId) throw new JobCommandError('invalid');
    if (!holder) {
      if (!input.contractorPartyId) throw new JobCommandError('invalid');
      await assignByOperator(
        scope,
        { jobId: input.jobId, contractorPartyId: input.contractorPartyId, by: principal },
        now,
      );
    }
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: {
          jobId: input.jobId,
          contractorPartyId: holder ?? input.contractorPartyId!,
          kind: 'complaint',
          subjectId: open.id,
          about: 'completion',
        },
        dedupeKey: `handyman.complaint:${open.id}`,
      },
      now,
    );
    await resolveException(scope, {
      key: open.key,
      resolution: 'assigned',
      by: partyActor(principal.partyId),
      at: now,
    });
  });
}

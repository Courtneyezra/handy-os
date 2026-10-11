/** Customer confirmation is independent of the handyman's completion tap. */
import { partyActor, systemActor, type CustomerCompletionRequest } from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type Database,
} from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import { completionGate, validateCompletion } from '@handy-os/domain';
import { and, eq, isNull } from 'drizzle-orm';
import { JobCommandError } from './job-progress';
import { documentUploaded } from './storage';
import type { DocumentStore } from '@handy-os/money';

const { jobs, jobCompletions, documents, tasks, exceptions } = schema;

export async function confirmCustomerCompletion(
  db: Database,
  context: BusinessContext,
  input: CustomerCompletionRequest & { jobId: string; byPartyId: string },
  store: DocumentStore,
): Promise<{ status: 'passed' | 'failed' }> {
  return withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
      .for('update');
    // A role alone never lets someone confirm another customer's work.
    if (!job || job.customerPartyId !== input.byPartyId) throw new JobCommandError('not_found');
    const [completion] = await scope.tx
      .select()
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, job.id)));
    if (!completion || job.progressStep !== 'complete') throw new JobCommandError('not_ready');
    if (!['verifying', 'done', 'closed'].includes(job.stage)) throw new JobCommandError('out_of_order');
    if (completion.validationStatus === 'passed') {
      if (completion.verdict !== input.verdict) throw new JobCommandError('out_of_order');
      return { status: 'passed' };
    }
    if (input.verdict === 'not_happy' && !input.reason?.trim()) throw new JobCommandError('invalid');
    const now = new Date();
    const customerActor = partyActor(input.byPartyId);
    const validatorActor = systemActor('completion_validation');
    const verdict = input.verdict;
    const reason = input.reason?.trim() ?? null;
    if (!completion.customerSignedAt || completion.verdict !== verdict || completion.reason !== reason) {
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
      .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, job.id)));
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
    const open = await scope.tx
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.jobId, job.id),
          isNull(exceptions.resolvedAt),
        ),
      );
    const check = validateCompletion({
      handymanSigned: completion.completedBy.startsWith('party:'),
      customerSigned: true,
      customerHappy: verdict === 'happy',
      openExceptions: open.length,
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
    if (!check.passed) {
      await raiseException(scope, {
        kind: 'held',
        reason: 'completion_validation_failed',
        key: `completion_validation:${job.id}`,
        context: { completionId: completion.id, failures: check.failures },
        jobId: job.id,
        by: validatorActor,
        at: now,
      });
    } else {
      await appendEvent(scope, {
        type: 'job.completed',
        actor: validatorActor,
        subjectId: completion.id,
        payload: { jobId: job.id, signOff: 'happy' },
        idempotencyKey: `job.completed:validated:${job.id}`,
        jobId: job.id,
      });
      if (job.stage !== 'done' && job.stage !== 'closed') {
        await scope.tx
          .update(jobs)
          .set({ stage: 'done' })
          .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, job.id)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: validatorActor,
          subjectId: job.id,
          payload: { from: job.stage, to: 'done' },
          idempotencyKey: `job.stage_changed:${job.id}:done`,
          jobId: job.id,
        });
      }
      await enqueueJob(
        scope,
        { type: 'invoice.present', payload: { jobId: job.id }, dedupeKey: `invoice.present:${job.id}` },
        now,
      );
    }
    return { status };
  });
}

/** Retry validation using the customer's persisted signature, without signing on their behalf. */
export async function revalidateCustomerCompletion(
  db: Database,
  context: BusinessContext,
  jobId: string,
  store: DocumentStore,
) {
  const signed = await withBusiness(db, context, async (scope) => {
    const [completion] = await scope.tx
      .select()
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, jobId)));
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
    return job && completion?.customerSignedAt ? { completion, customer: job.customerPartyId } : null;
  });
  if (!signed) return null;
  if (signed.completion.validationStatus === 'passed') return { status: 'passed' as const };
  if (signed.completion.verdict !== 'happy' && signed.completion.verdict !== 'not_happy') return null;
  return confirmCustomerCompletion(
    db,
    context,
    {
      jobId,
      byPartyId: signed.customer,
      verdict: signed.completion.verdict,
      ...(signed.completion.reason ? { reason: signed.completion.reason } : {}),
    },
    store,
  );
}

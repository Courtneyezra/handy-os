import {
  DEFAULT_QUEUE_MAX_ATTEMPTS,
  QUEUE_REGISTRY,
  isQueueJobType,
  queueMaxAttempts,
  type QueueJobPayload,
  type QueueJobType,
} from '@handy-os/contracts';
import type { BusinessScope } from './client';
import { queueJobs } from './queue-schema';

/** How many times a job is tried before it is dead, unless its type's policy or the caller says otherwise. */
export const DEFAULT_MAX_ATTEMPTS = DEFAULT_QUEUE_MAX_ATTEMPTS;

export class InvalidQueueJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidQueueJobError';
  }
}

export interface NewQueueJob<T extends QueueJobType = QueueJobType> {
  type: T;
  payload: QueueJobPayload<T>;
  /**
   * What makes this piece of work this one and no other, unique within the business. Queued again
   * with the same key (a retried command) it is held once.
   */
  dedupeKey: string;
  /** Not before this; now when not given. */
  runAt?: Date;
  maxAttempts?: number;
}

/**
 * Queue work for apps/worker, inside the `withBusiness` transaction that causes it: the job exists
 * if and only if the change it follows was committed, so a timer cannot be lost between the two.
 *
 * `enqueued` is false when the same work was already queued.
 */
export async function enqueueJob<T extends QueueJobType>(
  scope: BusinessScope,
  job: NewQueueJob<T>,
  now: Date = new Date(),
): Promise<{ enqueued: boolean }> {
  if (!isQueueJobType(job.type))
    throw new InvalidQueueJobError(`${JSON.stringify(job.type)} is not in the queue vocabulary`);
  if (!job.dedupeKey.trim()) throw new InvalidQueueJobError(`${job.type}: a queue job needs a dedupe key`);
  const payload = QUEUE_REGISTRY[job.type].payload.safeParse(job.payload);
  if (!payload.success) {
    const where = payload.error.issues
      .map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`)
      .join('; ');
    throw new InvalidQueueJobError(`${job.type}: the payload does not match the vocabulary (${where})`);
  }
  const maxAttempts = job.maxAttempts ?? queueMaxAttempts(job.type);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1)
    throw new InvalidQueueJobError(`${job.type}: maxAttempts must be a whole number of at least 1`);

  const rows = await scope.tx
    .insert(queueJobs)
    .values({
      businessId: scope.businessId,
      type: job.type,
      payload: payload.data,
      dedupeKey: job.dedupeKey,
      runAt: job.runAt ?? now,
      maxAttempts,
    })
    .onConflictDoNothing({ target: [queueJobs.businessId, queueJobs.dedupeKey] })
    .returning({ id: queueJobs.id });
  return { enqueued: rows.length > 0 };
}

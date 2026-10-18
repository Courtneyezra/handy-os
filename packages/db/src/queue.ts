import {
  DEFAULT_QUEUE_MAX_ATTEMPTS,
  QUEUE_REGISTRY,
  isQueueJobType,
  queueMaxAttempts,
  type QueueJobPayload,
  type QueueJobType,
} from '@handy-os/contracts';
import { desc, eq, and } from 'drizzle-orm';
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

/** A job the worker gave up on: on the console's dead-letter list until a person deals with it. */
export interface DeadLetter {
  id: string;
  type: string;
  /** Ids and state, as the queue vocabulary holds every payload to. */
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  /** The last failure, in one line: an error's name and message, never a person's words. */
  lastError: string | null;
  runAt: Date;
  createdAt: Date;
  /** When it was given up on. */
  diedAt: Date | null;
}

/** The jobs of this business the worker gave up on, newest death first (TECHNICAL-DECISIONS.md 3). */
export async function listDeadLetters(
  scope: BusinessScope,
  options: { limit?: number } = {},
): Promise<DeadLetter[]> {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 1_000);
  const rows = await scope.tx
    .select({
      id: queueJobs.id,
      type: queueJobs.type,
      payload: queueJobs.payload,
      attempts: queueJobs.attempts,
      maxAttempts: queueJobs.maxAttempts,
      lastError: queueJobs.lastError,
      runAt: queueJobs.runAt,
      createdAt: queueJobs.createdAt,
      diedAt: queueJobs.finishedAt,
    })
    .from(queueJobs)
    .where(and(eq(queueJobs.businessId, scope.businessId), eq(queueJobs.status, 'dead')))
    .orderBy(desc(queueJobs.finishedAt), desc(queueJobs.createdAt))
    .limit(limit);
  return rows;
}

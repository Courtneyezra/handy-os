/**
 * The console's dead-letter list: the queued work of this business the worker gave up on
 * (TECHNICAL-DECISIONS.md 3). Read through the business scope, so a business sees its own dead
 * work and nobody else's; nothing here retries or deletes, which a later console action will do.
 */
import type { DeadLetterView } from '@handy-os/contracts';
import { listDeadLetters, type BusinessScope } from '@handy-os/db';

export async function deadLetters(scope: BusinessScope): Promise<DeadLetterView> {
  const jobs = await listDeadLetters(scope);
  return {
    jobs: jobs.map((job) => ({
      id: job.id,
      type: job.type,
      payload: (job.payload ?? {}) as Record<string, unknown>,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      lastError: job.lastError,
      runAt: job.runAt.toISOString(),
      createdAt: job.createdAt.toISOString(),
      diedAt: job.diedAt ? job.diedAt.toISOString() : null,
    })),
  };
}

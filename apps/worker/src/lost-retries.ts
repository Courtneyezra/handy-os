/**
 * Work whose retry ended without anyone being told, put on Ben's queue.
 *
 * Two versions of the worker overlap in a deploy (docs/deploy.md), and the older one marks a job of a
 * kind it does not know dead without running its dead handler. The queue runs those handlers
 * afterwards (`recoverDiscarded`, ./queue.ts). A kept message is also carded whenever it is still
 * pending past its tries with none left queued, however its job ended.
 */
import { INBOUND_RETRY_DELAY_MS, escalateInboundReceiptInScope } from '@handy-os/comms';
import { queueMaxAttempts } from '@handy-os/contracts';
import { queueSchema, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { defaultRetryDelayMs, type Worker } from './queue';

const { inboundReceipts } = schema;
const { queueJobs } = queueSchema;

export const LOST_RETRY_SWEEP_INTERVAL_MS = 60 * 1000;

/** From a message's arrival to its last try, when every try runs as it falls due. */
export const INBOUND_RETRY_WINDOW_MS = Array.from(
  { length: queueMaxAttempts('inbound.message.retry') - 1 },
  (_, index) => defaultRetryDelayMs(index + 1),
).reduce((total, delay) => total + delay, INBOUND_RETRY_DELAY_MS);

interface SweepOptions {
  now?: Date;
  /** Told of a message that could not be carded; it is tried again on the next sweep. */
  onError: (error: unknown) => void;
}

/**
 * Card every message of one business still pending past the retry window with no try queued. One with
 * a try still queued is left to the queue, however old: the card closes the message, so that try
 * would no longer take it into the conversation. Answers the receipts closed.
 */
export async function cardOverdueReceipts(
  db: Database,
  context: BusinessContext,
  options: SweepOptions,
): Promise<string[]> {
  const now = options.now ?? new Date();
  const overdue = await withBusiness(db, context, (scope) =>
    scope.tx
      .select({ id: inboundReceipts.id })
      .from(inboundReceipts)
      .where(
        and(
          eq(inboundReceipts.businessId, scope.businessId),
          eq(inboundReceipts.status, 'pending'),
          lt(inboundReceipts.receivedAt, new Date(now.getTime() - INBOUND_RETRY_WINDOW_MS)),
        ),
      )
      .orderBy(asc(inboundReceipts.receivedAt)),
  );
  const closed: string[] = [];
  for (const { id } of overdue) {
    try {
      const done = await withBusiness(db, context, async (scope) => {
        const tries = await scope.tx
          .select({ status: queueJobs.status, attempts: queueJobs.attempts })
          .from(queueJobs)
          .where(
            and(
              eq(queueJobs.businessId, scope.businessId),
              eq(queueJobs.type, 'inbound.message.retry'),
              sql`${queueJobs.payload}->>'receiptId' = ${id}`,
            ),
          );
        if (tries.some((job) => job.status === 'pending')) return false;
        await escalateInboundReceiptInScope(scope, {
          receiptId: id,
          // The webhook's own failed intake is a try, so a message no job ever ran has had one.
          attempts: Math.max(1, ...tries.map((job) => job.attempts)),
          at: now,
        });
        return true;
      });
      if (done) closed.push(id);
    } catch (failure) {
      options.onError(failure);
    }
  }
  return closed;
}

/**
 * One sweep. Discarded jobs go first, so each such message is carded by its own job's handler with
 * its tries.
 */
export async function sweepLostRetries(
  db: Database,
  context: BusinessContext,
  options: SweepOptions & { worker: Pick<Worker, 'recoverDiscarded'> },
): Promise<void> {
  await options.worker.recoverDiscarded();
  await cardOverdueReceipts(db, context, options);
}

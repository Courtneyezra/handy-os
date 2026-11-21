/**
 * The queue's consumer: the one place queued work is claimed and run. It lives in apps/worker, which
 * no package may import, so no other process can come to run a clock or a send by accident.
 *
 * How a job is run:
 *
 *   - It is claimed when its time has come (`run_at`), under a lease (`locked_until`). Two workers
 *     skip locked rows when claiming; when a lease lapses the job can be claimed again even if
 *     the old handler is still running. Settlement authority is described in docs/deploy.md.
 *   - Its state is the row. A timer set before a restart is a pending row after it, so nothing held
 *     in memory is lost with the process.
 *   - It is delivered at least once, so handlers are written to be run twice (they change state
 *     through events with idempotency keys, and hand notices on with one).
 *   - A handler that throws is tried again later, backing off, up to the job's `max_attempts`; then
 *     the job is `dead` and `onDead` is told, because work that silently stops is the failure to
 *     avoid. Durable dead-handler recovery commits atomically with terminal status; see the
 *     DeadHandlers contract below. If it fails, the lease remains retryable and the rest of the
 *     claimed batch still runs.
 *
 * The queue is read here across businesses, as the role that owns the table; each claimed job is
 * then handed to its handler with its business, and the handler does its work inside `withBusiness`.
 */
import { QUEUE_REGISTRY, isQueueJobType, type QueueJobPayload, type QueueJobType } from '@handy-os/contracts';
import {
  APP_ROLE,
  queueSchema,
  withBusiness,
  type BusinessScope,
  type Database,
  type Transaction,
} from '@handy-os/db';
import { LostQueueClaimError, type ClaimGuard } from './claim';
import { assertRoutingConfigured } from '@handy-os/orchestration';
import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';

const { queueJobs } = queueSchema;

/** A claimed job, as its handler sees it. */
export interface QueueWork<T extends QueueJobType = QueueJobType> {
  /** The queue's own id for this piece of work: the same on every attempt. */
  id: string;
  businessId: string;
  type: T;
  payload: QueueJobPayload<T>;
  /** Which try this is, from 1. */
  attempt: number;
  claim?: ClaimGuard;
}

/** Runs one kind of queued work. It may be run more than once for the same job. */
export type QueueHandler<T extends QueueJobType> = (work: QueueWork<T>, now: Date) => Promise<unknown>;
export type QueueHandlers = { [T in QueueJobType]: QueueHandler<T> };
/** Runs in the terminal transaction. Use its scope; no nested transaction or transport. Must be idempotent. */
export type DeadHandlers = {
  [T in QueueJobType]?: (work: QueueWork<T>, scope: BusinessScope) => Promise<unknown>;
};

export interface DeadJob {
  id: string;
  businessId: string;
  type: string;
  attempts: number;
  error: string;
}

export interface WorkerOptions {
  db: Database;
  handlers: QueueHandlers;
  deadHandlers?: DeadHandlers;
  /** The time, for claiming and for handlers. Tests set it; the process uses the wall clock. */
  clock?: () => Date;
  /** How long a claim holds before another worker may take the job, in milliseconds. */
  leaseMs?: number;
  /** How many jobs one claim takes. */
  batchSize?: number;
  /**
   * The job types this worker takes: only these, or every type but these. Absent, all of them. A
   * slow kind of work (`SLOW_QUEUE_TYPES`) is given a worker of its own this way, so a job that
   * takes minutes never holds up a clock or a notice claimed in the same batch.
   */
  lane?: { only: readonly QueueJobType[] } | { except: readonly QueueJobType[] };
  /** How long to wait before the next try, given the attempt that just failed (from 1). */
  retryDelayMs?: (attempt: number) => number;
  /** Told when a job has failed for the last time. */
  onDead?: (job: DeadJob) => void;
  /** Told when polling itself fails (the database is away). The loop carries on. */
  onError?: (error: unknown) => void;
}

export interface RunSummary {
  done: number;
  retried: number;
  dead: number;
}

export interface Worker {
  /** Run everything that is due now, including work those jobs queue for now. */
  runDue(): Promise<RunSummary>;
  /** Poll for due work until stopped. */
  start(pollMs?: number): void;
  /** Stop polling, and wait for the batch in hand to finish: the run takes no further batch. */
  stop(): Promise<void>;
}

export const DEFAULT_LEASE_MS = 5 * 60_000;
/** Work that can take minutes: decoding a video. It runs on its own worker, one job at a time. */
export const SLOW_QUEUE_TYPES = ['media.prepare_video'] as const satisfies readonly QueueJobType[];
/** Longer than the decoder is ever given (apps/worker/src/video-prep.ts), so a job in hand is not claimed twice. */
export const SLOW_LEASE_MS = 10 * 60_000;
export const DEFAULT_BATCH_SIZE = 20;
/** Half a minute, doubling, to an hour at most. */
export const defaultRetryDelayMs = (attempt: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 60 * 60_000);

/** A guard on one run, never a limit real work meets: a handler that requeues itself for now forever. */
const MAX_BATCHES_PER_RUN = 1_000;

const errorText = (error: unknown): string =>
  (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 2_000);

type Row = typeof queueJobs.$inferSelect;
type DeadHandler = (work: QueueWork, scope: BusinessScope) => Promise<unknown>;

export function createWorker(options: WorkerOptions): Worker {
  assertRoutingConfigured();
  const { db, handlers } = options;
  const clock = options.clock ?? (() => new Date());
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
  const { lane } = options;
  const inLane = !lane
    ? undefined
    : 'only' in lane
      ? inArray(queueJobs.type, [...lane.only])
      : notInArray(queueJobs.type, [...lane.except]);
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error('leaseMs must be positive and finite');
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error('batchSize must be a positive integer');

  // Attempts increase on every claim, including recovery from a worker that died. They are the
  // claim epoch, never an action key. An expired claim has no authority even before a successor.
  const mine = (row: Row, at: Date) =>
    and(
      eq(queueJobs.id, row.id),
      eq(queueJobs.status, 'pending'),
      eq(queueJobs.attempts, row.attempts),
      gt(queueJobs.lockedUntil, at),
    );

  /** Take the lease on a batch of due jobs. A job another worker holds is passed over, not waited for. */
  const claim = (now: Date): Promise<Row[]> =>
    db.transaction(async (tx) => {
      const due = await tx
        .select({ id: queueJobs.id })
        .from(queueJobs)
        .where(
          and(
            eq(queueJobs.status, 'pending'),
            lte(queueJobs.runAt, now),
            or(isNull(queueJobs.lockedUntil), lte(queueJobs.lockedUntil, now)),
            inLane,
          ),
        )
        .orderBy(asc(queueJobs.runAt), asc(queueJobs.createdAt))
        .limit(batchSize)
        .for('update', { skipLocked: true });
      if (!due.length) return [];
      return tx
        .update(queueJobs)
        .set({ lockedUntil: new Date(now.getTime() + leaseMs), attempts: sql`${queueJobs.attempts} + 1` })
        .where(
          inArray(
            queueJobs.id,
            due.map((r) => r.id),
          ),
        )
        .returning();
    });

  /** Recheck time after acquiring the lock: waiting for it can itself outlive the lease. */
  const settle = (row: Row, change: (tx: Transaction, at: Date) => Promise<unknown>) =>
    db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ lockedUntil: queueJobs.lockedUntil })
        .from(queueJobs)
        .where(mine(row, clock()))
        .for('update');
      const at = clock();
      if (!owned?.lockedUntil || owned.lockedUntil.getTime() <= at.getTime()) return false;
      await change(tx, at);
      return true;
    });

  const finish = (row: Row) =>
    settle(row, (tx, at) =>
      tx
        .update(queueJobs)
        .set({ status: 'done', finishedAt: at, lockedUntil: null, lastError: null })
        .where(eq(queueJobs.id, row.id)),
    );

  /** Record a failure: another try later, or the end of the road. */
  async function fail(
    row: Row,
    error: unknown,
    summary: RunSummary,
    final = false,
    work?: QueueWork,
  ): Promise<void> {
    const lastError = errorText(error);
    if (final || row.attempts >= row.maxAttempts) {
      const dead = work && (options.deadHandlers?.[work.type] as DeadHandler | undefined);
      let settled: boolean;
      try {
        settled = await settle(row, async (tx, at) => {
          // Queue plumbing is updated as its owner. Recovery runs with business scope in this
          // same transaction: a failed callback rolls back both facts and keeps the lease retryable.
          await tx
            .update(queueJobs)
            .set({ status: 'dead', finishedAt: at, lockedUntil: null, lastError })
            .where(eq(queueJobs.id, row.id));
          if (dead && work)
            await withBusiness(tx, { businessId: row.businessId }, (scope) => dead(work, scope));
        });
      } catch (failure) {
        summary.retried++;
        options.onError?.(failure);
        return;
      }
      if (!settled) return;
      summary.dead++;
      options.onDead?.({
        id: row.id,
        businessId: row.businessId,
        type: row.type,
        attempts: row.attempts,
        error: lastError,
      });
      return;
    }
    const settled = await settle(row, (tx, at) =>
      tx
        .update(queueJobs)
        .set({ runAt: new Date(at.getTime() + retryDelayMs(row.attempts)), lockedUntil: null, lastError })
        .where(eq(queueJobs.id, row.id)),
    );
    if (settled) summary.retried++;
  }

  async function run(row: Row, now: Date, summary: RunSummary): Promise<void> {
    const [owned] = await db.select({ id: queueJobs.id }).from(queueJobs).where(mine(row, clock()));
    if (!owned) return;
    // Work the vocabulary does not know, or whose payload is not its type's, can never succeed.
    if (!isQueueJobType(row.type))
      return fail(row, new Error(`${row.type} is not in the queue vocabulary`), summary, true);
    const payload = QUEUE_REGISTRY[row.type].payload.safeParse(row.payload);
    if (!payload.success)
      return fail(row, new Error(`the payload is not a ${row.type} payload`), summary, true);
    const work: QueueWork = {
      id: row.id,
      businessId: row.businessId,
      type: row.type,
      payload: payload.data,
      attempt: row.attempts,
      claim: {
        assertCurrent: async (scope) => {
          if (scope.businessId !== row.businessId) throw new LostQueueClaimError();
          let owned;
          await scope.tx.execute(sql`reset role`);
          try {
            [owned] = await scope.tx
              .select({ lockedUntil: queueJobs.lockedUntil })
              .from(queueJobs)
              .where(mine(row, clock()))
              .for('update');
          } finally {
            await scope.tx.execute(sql`set local role ${sql.identifier(APP_ROLE)}`);
          }
          if (!owned?.lockedUntil || owned.lockedUntil.getTime() <= clock().getTime())
            throw new LostQueueClaimError();
        },
      },
    };
    // Claimed more often than it may be tried: every worker that took it died holding it.
    if (row.attempts > row.maxAttempts)
      return fail(row, new Error('no worker survived an attempt at this job'), summary, true, work);
    try {
      const handler = handlers[row.type] as QueueHandler<QueueJobType>;
      await handler(work, now);
    } catch (error) {
      return fail(row, error, summary, false, work);
    }
    if (await finish(row)) summary.done++;
  }

  async function runDue(): Promise<RunSummary> {
    const summary: RunSummary = { done: 0, retried: 0, dead: 0 };
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN && !draining; batch++) {
      const now = clock();
      const claimed = await claim(now);
      if (!claimed.length) break;
      for (const row of claimed) await run(row, now, summary);
    }
    return summary;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<unknown> = Promise.resolve();
  let stopped = true;
  let draining = false;

  return {
    runDue,
    start(pollMs = 1_000) {
      if (!stopped) return;
      stopped = false;
      draining = false;
      const tick = () => {
        running = runDue()
          .catch((error: unknown) => options.onError?.(error))
          .finally(() => {
            if (!stopped) timer = setTimeout(tick, pollMs);
          });
      };
      tick();
    },
    async stop() {
      stopped = true;
      draining = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await running;
    },
  };
}

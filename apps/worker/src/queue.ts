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
 *   - A worker that does not know a job's kind marks it dead without running any dead handler, as an
 *     older version does while two versions overlap in a deploy. `recoverDiscarded` runs the handler
 *     afterwards for the kinds in `RECOVERABLE_DISCARDS`.
 *
 * The queue is read here across businesses, as the role that owns the table; each claimed job is
 * then handed to its handler with its business, and the handler does its work inside `withBusiness`.
 */
import {
  QUEUE_REGISTRY,
  isQueueJobType,
  publicMessage,
  type QueueJobPayload,
  type QueueJobType,
} from '@handy-os/contracts';
import {
  APP_ROLE,
  queueSchema,
  withBusiness,
  type BusinessScope,
  type Database,
  type Transaction,
} from '@handy-os/db';
import { LostQueueClaimError, type ClaimGuard } from './claim';
import { recordRuleAction, ruleJobId } from '@handy-os/desk';
import { ruleActed } from './rule-outcome';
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
  /** Only given to a dead handler: the error the job's last try ended with. */
  lastError?: string;
}

/** Runs one kind of queued work. It may be run more than once for the same job. */
export type QueueHandler<T extends QueueJobType> = (work: QueueWork<T>, now: Date) => Promise<unknown>;
export type QueueHandlers = { [T in QueueJobType]: QueueHandler<T> };
/**
 * Runs in the terminal transaction, or in `recoverDiscarded`'s. Use its scope; no nested transaction
 * or transport. Must be idempotent.
 */
export type DeadHandlers = {
  [T in QueueJobType]?: (work: QueueWork<T>, scope: BusinessScope, at: Date) => Promise<unknown>;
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
   * Which job types this worker takes. A worker claims and runs its batch one job after another, so a
   * slow type gets a worker of its own (`only`) and is left out of the others (`except`).
   */
  lane?: { only?: readonly QueueJobType[]; except?: readonly QueueJobType[] };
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
  /**
   * Run, once each, the dead handler of every recoverable job a worker marked dead for not knowing
   * its kind. A handler that fails is told to `onError` and its job is taken again on the next call.
   * Answers how many ran.
   */
  recoverDiscarded(): Promise<number>;
  /** Poll for due work until stopped. */
  start(pollMs?: number): void;
  /** Stop polling, and wait for the batch in hand to finish: the run takes no further batch. */
  stop(): Promise<void>;
}

export const DEFAULT_LEASE_MS = 5 * 60_000;
export const DEFAULT_BATCH_SIZE = 20;
/** Half a minute, doubling, to an hour at most. */
export const defaultRetryDelayMs = (attempt: number): number =>
  Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 60 * 60_000);

/** A guard on one run, never a limit real work meets: a handler that requeues itself for now forever. */
const MAX_BATCHES_PER_RUN = 1_000;

const errorText = (error: unknown): string => publicMessage(error).slice(0, 2_000);

/** Stored on the row, and read back by `recoverDiscarded`: workers already deployed write these words. */
const unknownKind = (type: string) => new Error(`${type} is not in the queue vocabulary`);

/**
 * The kinds an earlier version of the worker can meet without knowing them, whose discard leaves a
 * customer waiting with nobody told. Each has a dead handler.
 */
const RECOVERABLE_DISCARDS = [
  'inbound.message.retry',
  'case.draft_retry',
  'booking.paid_day_ask',
  'booking.paid_day_fallback',
] as const satisfies readonly QueueJobType[];

/** Added to a discarded job's error as its dead handler commits, so it runs once. */
const RECOVERED_MARK = '; its dead handler has since run';

type Row = typeof queueJobs.$inferSelect;
type DeadHandler = (work: QueueWork, scope: BusinessScope, at: Date) => Promise<unknown>;

export function createWorker(options: WorkerOptions): Worker {
  assertRoutingConfigured();
  const { db, handlers } = options;
  const clock = options.clock ?? (() => new Date());
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error('leaseMs must be positive and finite');
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error('batchSize must be a positive integer');

  const onlyLane = options.lane?.only?.length ? options.lane.only : null;
  const exceptLane = options.lane?.except?.length ? options.lane.except : null;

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
            onlyLane ? inArray(queueJobs.type, [...onlyLane]) : undefined,
            exceptLane ? notInArray(queueJobs.type, [...exceptLane]) : undefined,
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

  /**
   * Settles the job as done, and records the rule's action in the same locked transaction, so the
   * record never holds the claim open and never names an attempt the queue has already given up. The
   * record is a savepoint of its own: when it fails the work stays done and the failure is told.
   */
  const finish = (row: Row, acted: QueueWork | null) =>
    settle(row, async (tx, at) => {
      await tx
        .update(queueJobs)
        .set({ status: 'done', finishedAt: at, lockedUntil: null, lastError: null })
        .where(eq(queueJobs.id, row.id));
      if (acted) await recordRule(tx, acted, at).catch((error: unknown) => options.onError?.(error));
    });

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
          if (dead && work) {
            const recovered = await withBusiness(tx, { businessId: row.businessId }, (scope) =>
              dead({ ...work, lastError }, scope, at),
            );
            // What recovery did is a rule's action too; it commits or rolls back with the recovery.
            if (ruleActed(recovered ?? false))
              await recordRule(tx, work, at, 'recovered').catch((error: unknown) => options.onError?.(error));
          }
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

  /** A rule's action goes on the decision record, with its skill; the rule's name is its reason. */
  const recordRule = (
    tx: Parameters<typeof withBusiness>[0],
    work: QueueWork,
    at: Date,
    phase?: 'recovered',
  ) =>
    withBusiness(tx, { businessId: work.businessId }, async (scope) => {
      const jobId = await ruleJobId(scope, work.type, work.payload);
      return recordRuleAction(scope, {
        queueJobId: work.id,
        rule: work.type,
        at,
        ...(phase ? { phase } : {}),
        ...(jobId ? { jobId } : {}),
      });
    });

  async function run(row: Row, now: Date, summary: RunSummary): Promise<void> {
    const [owned] = await db.select({ id: queueJobs.id }).from(queueJobs).where(mine(row, clock()));
    if (!owned) return;
    // Work the vocabulary does not know, or whose payload is not its type's, can never succeed.
    if (!isQueueJobType(row.type)) return fail(row, unknownKind(row.type), summary, true);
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
    let result: unknown;
    try {
      const handler = handlers[row.type] as QueueHandler<QueueJobType>;
      result = await handler(work, now);
    } catch (error) {
      return fail(row, error, summary, false, work);
    }
    if (await finish(row, ruleActed(result) ? work : null)) summary.done++;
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

  const discarded = () =>
    and(
      eq(queueJobs.status, 'dead'),
      or(
        ...RECOVERABLE_DISCARDS.map((type) =>
          and(eq(queueJobs.type, type), eq(queueJobs.lastError, errorText(unknownKind(type)))),
        ),
      ),
    );

  /** The mark and the handler's recovery commit together, or neither does. */
  const recover = (id: string) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(queueJobs)
        .where(and(eq(queueJobs.id, id), discarded()))
        .for('update', { skipLocked: true });
      if (!row) return false;
      const type = row.type as (typeof RECOVERABLE_DISCARDS)[number];
      const dead = options.deadHandlers?.[type] as DeadHandler | undefined;
      if (!dead) return false;
      const work: QueueWork = {
        id: row.id,
        businessId: row.businessId,
        type,
        payload: QUEUE_REGISTRY[type].payload.parse(row.payload),
        attempt: row.attempts,
      };
      await tx
        .update(queueJobs)
        .set({ lastError: `${row.lastError}${RECOVERED_MARK}` })
        .where(eq(queueJobs.id, row.id));
      const at = clock();
      const recovered = await withBusiness(tx, { businessId: row.businessId }, (scope) =>
        dead(work, scope, at),
      );
      if (ruleActed(recovered ?? false))
        await recordRule(tx, work, at, 'recovered').catch((error: unknown) => options.onError?.(error));
      return true;
    });

  async function recoverDiscarded(): Promise<number> {
    const rows = await db
      .select({ id: queueJobs.id })
      .from(queueJobs)
      .where(discarded())
      .orderBy(asc(queueJobs.finishedAt));
    let recovered = 0;
    for (const { id } of rows) {
      try {
        if (await recover(id)) recovered++;
      } catch (failure) {
        options.onError?.(failure);
      }
    }
    return recovered;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<unknown> = Promise.resolve();
  let stopped = true;
  let draining = false;

  return {
    runDue,
    recoverDiscarded,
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

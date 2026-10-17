/**
 * The desk's queue: the inbound turns it has not been through yet.
 *
 * The channel layer writes an inbound turn with its event, and the event path writes a row for the
 * desk in the outbox in the same transaction (`DESK_INBOUND_TOPIC`), so a turn that is on the record
 * is on the queue, and one that is not is on neither. This is the only thing that consumes those rows.
 *
 * A pass claims the rows that are due by pushing each one's time out by the lease, then hands each
 * turn to the desk outside any transaction. A row is settled only once the desk has handled its
 * turn and the conversation is saved. So:
 *
 *   - a worker that dies mid-turn leaves the row claimed and unsettled, and it comes due again when
 *     the lease runs out: the turn is handed over again, and the gate's own record stops a second send;
 *   - a turn that failed is tried again after a pause that doubles, and after `MAX_ATTEMPTS` the row
 *     is marked failed and a person is told, because a customer is waiting on it, and its burst is
 *     let go of, so the person's next turn is answered on its own;
 *   - a turn inside its quiet window, or on a conversation another pass holds, goes back on the
 *     queue for when it is due, and is not counted as an attempt.
 *
 * The queue is one business's: like every query, a pass runs for the business it is given.
 */
import { DESK_INBOUND_TOPIC, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { raiseInboundRecovery } from '@handy-os/desk';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import {
  BurstFailedError,
  DESK_PASS_LEASE_MS,
  dropBurstOf,
  handleInboundTurn,
  type IntakeDeps,
  type IntakeOutcome,
} from './desk-intake';

const { eventOutbox, events } = schema;

/** How many times a turn is handed to the desk before a person is told it cannot be handled. */
export const MAX_ATTEMPTS = 5;
/** The pause after a first failure; it doubles with each one after. */
export const RETRY_BASE_MS = 30_000;
/** The most turns one pass takes. */
export const PASS_LIMIT = 25;

export interface QueueDeps extends IntakeDeps {
  /** Told of a turn that failed, with the error. Never handed a customer's words by this module. */
  onError?: (error: unknown, about: { turnId: string; attempts: number; gaveUp: boolean }) => void;
  /** True once the worker is stopping: the pass takes no further turn and puts the rest back as due. */
  draining?: () => boolean;
}

export interface QueuePass {
  /** What became of each turn the pass took, in the order they arrived. */
  turns: Array<{ turnId: string; outcome: IntakeOutcome | { outcome: 'failed'; gaveUp: boolean } }>;
}

/** One pass over the desk's queue for one business: every turn that is due is handed to the desk, oldest first. */
export async function runDeskQueue(
  db: Database,
  context: BusinessContext,
  deps: QueueDeps,
): Promise<QueuePass> {
  const now = deps.now ?? (() => new Date());
  const claimed = await withBusiness(db, context, async (scope) => {
    const at = now();
    const due = await scope.tx
      .select({ id: eventOutbox.id, turnId: events.subjectId, attempts: eventOutbox.attempts })
      .from(eventOutbox)
      .innerJoin(
        events,
        and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)),
      )
      .where(
        and(
          eq(eventOutbox.businessId, scope.businessId),
          eq(eventOutbox.topic, DESK_INBOUND_TOPIC),
          eq(eventOutbox.status, 'pending'),
          lte(eventOutbox.availableAt, at),
        ),
      )
      .orderBy(asc(events.seq))
      .limit(PASS_LIMIT)
      .for('update', { of: eventOutbox, skipLocked: true });
    for (const row of due)
      await scope.tx
        .update(eventOutbox)
        .set({ availableAt: new Date(at.getTime() + DESK_PASS_LEASE_MS) })
        .where(and(eq(eventOutbox.businessId, scope.businessId), eq(eventOutbox.id, row.id)));
    return due;
  });

  const pass: QueuePass = { turns: [] };
  for (const [index, row] of claimed.entries()) {
    if (deps.draining?.()) {
      const left = claimed.slice(index).map((r) => r.id);
      await withBusiness(db, context, ({ tx }) =>
        tx
          .update(eventOutbox)
          .set({ availableAt: now() })
          .where(and(eq(eventOutbox.businessId, context.businessId), inArray(eventOutbox.id, left))),
      );
      break;
    }
    const mine = and(eq(eventOutbox.businessId, context.businessId), eq(eventOutbox.id, row.id));
    try {
      const outcome = await handleInboundTurn(db, context, row.turnId, deps);
      await withBusiness(db, context, ({ tx }) =>
        outcome.outcome === 'waiting'
          ? tx.update(eventOutbox).set({ availableAt: outcome.until }).where(mine)
          : tx
              .update(eventOutbox)
              .set({ status: 'delivered', deliveredAt: now(), lastError: null })
              .where(mine),
      );
      pass.turns.push({ turnId: row.turnId, outcome });
    } catch (thrown) {
      const error = thrown instanceof BurstFailedError ? thrown.cause : thrown;
      const holder = thrown instanceof BurstFailedError ? thrown.holder : null;
      const attempts = row.attempts + 1;
      const gaveUp = attempts >= MAX_ATTEMPTS;
      await withBusiness(db, context, async (scope) => {
        await scope.tx
          .update(eventOutbox)
          .set({
            attempts,
            status: gaveUp ? 'failed' : 'pending',
            availableAt: new Date(now().getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)),
            // The kind of failure only: an error's message can carry the words of the turn it failed on.
            lastError: error instanceof Error ? error.name : 'Error',
          })
          .where(mine);
        if (gaveUp)
          await raiseInboundRecovery(scope, {
            turnId: row.turnId,
            attempts,
            failureCode: error instanceof Error ? error.name : 'Error',
            failureEvidence: error instanceof Error ? error.message : undefined,
            by: systemActor('desk-recovery'),
            at: now(),
          });
      });
      deps.onError?.(error, { turnId: row.turnId, attempts, gaveUp });
      if (gaveUp)
        await withBusiness(db, context, (scope) => dropBurstOf(scope, row.turnId, holder)).catch(
          (dropped: unknown) => deps.onError?.(dropped, { turnId: row.turnId, attempts, gaveUp }),
        );
      pass.turns.push({ turnId: row.turnId, outcome: { outcome: 'failed', gaveUp } });
    }
  }
  return pass;
}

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
 *     the lease runs out: that counts as a failed attempt, and the turn is handed over again, where
 *     the gate's own record stops a second send, or given up like any other at the limit. A row a
 *     pass claimed and never started is not counted;
 *   - a turn that failed is tried again after a pause that doubles, and after `MAX_ATTEMPTS` the row
 *     is marked failed atomically with a recovery card on the desk (not a notification), and its
 *     burst is let go of, so the person's next turn is answered on its own;
 *   - a turn inside its quiet window, or on a conversation another pass holds, goes back on the
 *     queue for when it is due, and is not counted as an attempt;
 *   - a row that settles puts what the intake did on the turn's record (`turn.intake_settled`), so
 *     the stall watch can tell Ben why a customer is still waiting (./customer-waiting.ts).
 *
 * The queue is one business's: like every query, a pass runs for the business it is given.
 */
import { randomUUID } from 'node:crypto';
import {
  DESK_INBOUND_TOPIC,
  systemActor,
  type IntakeOutcomeKind,
  type IntakeReason,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { recordInboundFailureEvidence } from '@handy-os/desk';
import { withTraceAttributes } from '@handy-os/telemetry';
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import { LostQueueClaimError, type ClaimGuard } from './claim';
import {
  BurstFailedError,
  DESK_INTAKE,
  DESK_PASS_LEASE_MS,
  dropBurstOf,
  handleInboundTurn,
  type IntakeDeps,
  type IntakeOutcome,
} from './desk-intake';

const { eventOutbox, events } = schema;

/** Attempt limit before terminal settlement requires a durable desk recovery card. */
export const MAX_ATTEMPTS = 5;
/** The pause after a first failure; it doubles with each one after. */
export const RETRY_BASE_MS = 30_000;
/** How long an exhausted turn waits, with its holding line sent, before it is Ben's (ruling 248). */
export const INBOUND_RECOVERY_DUE_MS = 2 * 60 * 60 * 1000;
/** The most turns one pass takes. */
export const PASS_LIMIT = 25;

export interface QueueDeps extends IntakeDeps {
  /** Durable recovery, in the same transaction as terminal settlement. No transport here. */
  onExhausted?: (
    scope: BusinessScope,
    about: { turnId: string; attempts: number; failureCode: string },
  ) => Promise<unknown>;
  /** Told of a turn that failed, with the error. Never handed a customer's words by this module. */
  onError?: (error: unknown, about: { turnId: string; attempts: number; gaveUp: boolean }) => void;
  /** True once the worker is stopping: the pass takes no further turn and puts the rest back as due. */
  draining?: () => boolean;
}

export interface QueuePass {
  /** What became of each turn the pass took, in the order they arrived. */
  turns: Array<{ turnId: string; outcome: IntakeOutcome | { outcome: 'failed'; gaveUp: boolean } }>;
}

/** A run that never settled its row before the lease ran out: the worker died, or the turn hung. */
class LeaseExpiredError extends Error {
  override name = 'LeaseExpiredError';
  constructor() {
    super('The run did not finish within its lease.');
  }
}

type Settled = { outcome: IntakeOutcomeKind; reason?: IntakeReason };

/** What the intake did with a turn, as its settlement records it: a skip's reason, or what the desk decided. */
function settledAs(outcome: Exclude<IntakeOutcome, { outcome: 'waiting' }>): Settled {
  switch (outcome.outcome) {
    case 'handled':
      return { outcome: 'handled', reason: outcome.result.decision };
    case 'skipped':
      return { outcome: 'skipped', reason: outcome.reason };
    default:
      return { outcome: outcome.outcome };
  }
}

/** One notice per job in this window: a customer sending three texts in a row is one ping, not three. */
const MESSAGE_NOTICE_WINDOW_MS = 10 * 60_000;

/**
 * A customer's message routed to the handyman who holds her job: it is already on his job thread in
 * the app, and he is told it is waiting, with a link, never her words (`customer_message`). Messages
 * inside one window share a notice.
 */
async function tellHandymanOfMessage(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string,
  turnId: string,
  at: Date,
): Promise<void> {
  const window = Math.floor(at.getTime() / MESSAGE_NOTICE_WINDOW_MS);
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: { jobId, contractorPartyId, kind: 'customer_message', subjectId: turnId },
      dedupeKey: `handyman.customer_message:${jobId}:${window}`,
    },
    at,
  );
}

/** The settlement on the turn's record, with the row: the stall watch reads it (./customer-waiting.ts). */
async function recordSettled(
  scope: BusinessScope,
  row: { id: string; turnId: string },
  settled: Settled,
  at: Date,
): Promise<void> {
  // A row handed back to the desk (staff-return.ts) is picked up again: each pickup settles under its
  // own key, counted from the settlements already on the turn, and a retry of one settles it once.
  const [{ earlier = 0 } = {}] = await scope.tx
    .select({ earlier: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, row.turnId),
        eq(events.type, 'turn.intake_settled'),
      ),
    );
  await appendEvent(scope, {
    type: 'turn.intake_settled',
    actor: DESK_INTAKE,
    subjectId: row.turnId,
    payload: settled,
    idempotencyKey: `turn.intake_settled:${row.id}${earlier ? `:${earlier}` : ''}`,
    occurredAt: at,
  });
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
    // events comes first in FROM because PostgreSQL locks a statement's tables in that order, and
    // migrations take them in this order too: one that adds a table locks events to change its check
    // before `handy_apply_guards()` reaches event_outbox. A claim holding event_outbox while it waited
    // on events would deadlock with such a migration (desk-queue-migration.test.ts).
    const due = await scope.tx
      .select({
        id: eventOutbox.id,
        eventId: eventOutbox.eventId,
        turnId: events.subjectId,
        attempts: eventOutbox.attempts,
        claimStartedAt: eventOutbox.claimStartedAt,
      })
      .from(events)
      .innerJoin(
        eventOutbox,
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
    const claims = [];
    for (const row of due) {
      const claimToken = randomUUID();
      // Due again with its start still marked: the run that held it never settled it.
      const lapsed = row.claimStartedAt !== null;
      const attempts = row.attempts + (lapsed ? 1 : 0);
      const spent = lapsed && attempts >= MAX_ATTEMPTS;
      await scope.tx
        .update(eventOutbox)
        .set({
          availableAt: new Date(at.getTime() + DESK_PASS_LEASE_MS),
          claimToken,
          attempts,
          // A spent row keeps its mark until it settles, so a give-up that fails is made again.
          claimStartedAt: spent ? at : null,
          ...(lapsed ? { lastError: new LeaseExpiredError().name } : {}),
        })
        .where(and(eq(eventOutbox.businessId, scope.businessId), eq(eventOutbox.id, row.id)));
      claims.push({ ...row, attempts, spent, claimToken });
    }
    return claims;
  });

  const guardFor = (row: (typeof claimed)[number]): ClaimGuard => ({
    async assertCurrent(scope) {
      if (scope.businessId !== context.businessId) throw new LostQueueClaimError();
      const [owned] = await scope.tx
        .select({ availableAt: eventOutbox.availableAt })
        .from(eventOutbox)
        .where(
          and(
            eq(eventOutbox.businessId, scope.businessId),
            eq(eventOutbox.id, row.id),
            eq(eventOutbox.status, 'pending'),
            eq(eventOutbox.claimToken, row.claimToken),
            gt(eventOutbox.availableAt, now()),
          ),
        )
        .for('update');
      if (!owned || owned.availableAt.getTime() <= now().getTime()) throw new LostQueueClaimError();
    },
  });

  const pass: QueuePass = { turns: [] };
  for (const [index, row] of claimed.entries()) {
    if (deps.draining?.()) {
      for (const left of claimed.slice(index)) {
        // Its lease is left to run out, so the next claim still gives it up.
        if (left.spent) continue;
        await withBusiness(db, context, async (scope) => {
          await guardFor(left).assertCurrent(scope);
          await scope.tx
            .update(eventOutbox)
            .set({ availableAt: now(), claimToken: null })
            .where(and(eq(eventOutbox.businessId, scope.businessId), eq(eventOutbox.id, left.id)));
        }).catch((error: unknown) => {
          if (!(error instanceof LostQueueClaimError)) throw error;
        });
      }
      break;
    }
    const mine = and(eq(eventOutbox.businessId, context.businessId), eq(eventOutbox.id, row.id));
    const claim = guardFor(row);
    try {
      if (row.spent) throw new LeaseExpiredError();
      await withBusiness(db, context, async (scope) => {
        await claim.assertCurrent(scope);
        await scope.tx.update(eventOutbox).set({ claimStartedAt: now() }).where(mine);
      });
      // Every span of the turn carries the business and the inbound event it answers.
      const outcome = await withTraceAttributes(
        { businessId: context.businessId, eventId: row.eventId },
        () => handleInboundTurn(db, context, row.turnId, { ...deps, claim }),
      );
      await withBusiness(db, context, async (scope) => {
        await claim.assertCurrent(scope);
        if (outcome.outcome === 'waiting') {
          await scope.tx
            .update(eventOutbox)
            .set({ availableAt: outcome.until, claimToken: null, claimStartedAt: null })
            .where(mine);
          return;
        }
        await scope.tx
          .update(eventOutbox)
          .set({
            status: 'delivered',
            deliveredAt: now(),
            lastError: null,
            claimToken: null,
            claimStartedAt: null,
          })
          .where(mine);
        await recordSettled(scope, row, settledAs(outcome), now());
        if (outcome.outcome === 'routed' && outcome.jobId)
          await tellHandymanOfMessage(scope, outcome.jobId, outcome.contractorPartyId, row.turnId, now());
        // B17: her first message while a priced extra is open is answered from that proposal, once.
        if (outcome.outcome === 'routed' && outcome.jobId)
          await enqueueJob(
            scope,
            {
              type: 'booking.extra_work_answer',
              payload: { jobId: outcome.jobId, turnId: row.turnId },
              dedupeKey: `booking.extra_work_answer:${row.turnId}`,
            },
            now(),
          );
      });
      pass.turns.push({ turnId: row.turnId, outcome });
    } catch (thrown) {
      if (thrown instanceof LostQueueClaimError) continue;
      const error = thrown instanceof BurstFailedError ? thrown.cause : thrown;
      if (error instanceof LostQueueClaimError) continue;
      const holder = thrown instanceof BurstFailedError ? thrown.holder : null;
      // A spent row's last attempt was counted when it was claimed.
      const attempts = row.spent ? row.attempts : row.attempts + 1;
      const gaveUp = attempts >= MAX_ATTEMPTS;
      const failureCode = error instanceof Error ? error.name : 'Error';
      let dropError: unknown;
      try {
        await withBusiness(db, context, async (scope) => {
          await claim.assertCurrent(scope);
          if (gaveUp) {
            if (deps.onExhausted)
              await deps.onExhausted(scope, { turnId: row.turnId, attempts, failureCode });
            else {
              // Answer 288 (5): the customer gets the signed holding line now and engineering is
              // paged; Ben's card comes two hours on, only if they have still had no reply. The
              // failure's evidence is kept on the turn now, for that card to show.
              await recordInboundFailureEvidence(scope, {
                turnId: row.turnId,
                failureEvidence: error instanceof Error ? error.message : undefined,
                by: systemActor('desk-recovery'),
                at: now(),
              });
              await enqueueJob(
                scope,
                {
                  type: 'desk.holding_line',
                  payload: { turnId: row.turnId, failure: 'inbound_exhausted' },
                  dedupeKey: `desk.holding_line:${row.turnId}`,
                },
                now(),
              );
              await enqueueJob(
                scope,
                {
                  type: 'desk.inbound_recovery_due',
                  payload: { turnId: row.turnId, attempts, failureCode },
                  dedupeKey: `desk.inbound_recovery_due:${row.turnId}`,
                  runAt: new Date(now().getTime() + INBOUND_RECOVERY_DUE_MS),
                },
                now(),
              );
            }
            // A malformed burst must not hide exhausted work. A savepoint preserves terminal
            // recovery and settlement while retaining the original diagnostic/drop behaviour.
            await scope.tx
              .transaction((tx) => dropBurstOf({ ...scope, tx }, row.turnId, holder, now()))
              .catch((failure: unknown) => {
                dropError = failure;
              });
            await recordSettled(scope, row, { outcome: 'failed', reason: 'exhausted' }, now());
          }
          await scope.tx
            .update(eventOutbox)
            .set({
              attempts,
              status: gaveUp ? 'failed' : 'pending',
              availableAt: new Date(now().getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)),
              // The kind of failure only: an error's message can carry the words of the turn it failed on.
              lastError: failureCode,
              claimToken: null,
              claimStartedAt: null,
            })
            .where(mine);
        });
      } catch (failure) {
        if (failure instanceof LostQueueClaimError) continue;
        deps.onError?.(failure, { turnId: row.turnId, attempts: row.attempts, gaveUp: false });
        continue;
      }

      deps.onError?.(error, { turnId: row.turnId, attempts, gaveUp });
      if (dropError) deps.onError?.(dropError, { turnId: row.turnId, attempts, gaveUp });
      pass.turns.push({ turnId: row.turnId, outcome: { outcome: 'failed', gaveUp } });
    }
  }
  return pass;
}

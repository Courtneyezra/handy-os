/**
 * THE WAIT FOR READY AND THE LINE: a call we place for the office waits its turn in one line, oldest
 * first and never ahead of a live call (`lineCheck`). At the front of a free line its heads-up goes
 * out (`office_heads_up`, ./call-alert.ts) and the office's phone rings only after Ready: a tap on
 * the heads-up's Acknowledge, or Ring me now on the desk's call card (`readyCall`). `checkReady` reads
 * the heads-up's receipts every few seconds, claims the ring once one is acknowledged, claims the
 * miss once the heads-up's wait ends, and steps the call back into the line when a live call has
 * taken it meanwhile. Pushover's acknowledgement callback is unsigned, so the receipt is read, never
 * a request taken on trust. The claim (`claimRing`) is one queue key per heads-up, so Ready arriving
 * twice, or Ready and the end of the wait together, decides exactly once.
 *
 * Proved by call-ready.test.ts.
 */
import {
  withBusiness,
  type BusinessContext,
  type Database,
  enqueueJob,
  queueSchema,
  schema,
} from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { claimRing, latestHeadsUp, READY_POLL_SECONDS, startHeadsUp } from './call-alert';
import { benBusy, waitingAhead, waitingForReady, withdrawWaitingCall } from './call-bridge';
import { LINE_NOTICE_SECONDS, loadCallSettings } from './call-settings';
import type { PushProvider } from './providers/pushover';

const { bridgeCalls } = schema;

export type ReadyCheckResult = 'ringing' | 'missed' | 'stepped_back' | 'waiting' | 'over';

/** One read of a waiting call's heads-up, and what follows from it. */
export async function checkReady(
  db: Database,
  context: BusinessContext,
  work: { bridgeId: string; receipts: readonly string[]; round: number; attempt?: number; until: string },
  deps: { push?: PushProvider | null; now?: () => Date },
): Promise<ReadyCheckResult> {
  const now = (deps.now ?? (() => new Date()))();
  const attempt = work.attempt ?? 0;
  const state = await withBusiness(db, context, async (scope) => {
    // Their "not now" ends the call here, so the heads-up is cancelled below with the rest.
    await withdrawWaitingCall(scope, work.bridgeId, now);
    const [bridge] = await scope.tx
      .select()
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, work.bridgeId)));
    return {
      waiting: !!bridge && waitingForReady(bridge),
      // A live call on the line has no room for this call's Ready.
      lineTaken: !!bridge && (await benBusy(scope, now, { except: bridge.id })),
    };
  });
  const push = deps.push;
  const stop = async () => {
    // Pushover stops repeating the heads-up; a receipt already over is not an error.
    if (push) await Promise.allSettled(work.receipts.map((receipt) => push.cancelReceipt(receipt)));
  };
  if (!state.waiting) {
    await stop();
    return 'over';
  }
  let acknowledged = false;
  if (push) {
    const reads = await Promise.allSettled(work.receipts.map((receipt) => push.readReceipt(receipt)));
    acknowledged = reads.some((read) => read.status === 'fulfilled' && read.value.acknowledged);
  }
  const outcome = acknowledged
    ? ('ready' as const)
    : now.getTime() >= Date.parse(work.until)
      ? ('expired' as const)
      : state.lineTaken
        ? ('back' as const)
        : null;
  if (outcome) {
    await withBusiness(db, context, (scope) => claimRing(scope, work.bridgeId, outcome, now, attempt));
    await stop();
    return outcome === 'ready' ? 'ringing' : outcome === 'expired' ? 'missed' : 'stepped_back';
  }
  await withBusiness(db, context, (scope) =>
    enqueueJob(
      scope,
      {
        type: 'call.ready_check',
        payload: {
          bridgeId: work.bridgeId,
          receipts: [...work.receipts],
          round: work.round + 1,
          attempt,
          until: work.until,
        },
        dedupeKey: `call.ready_check:${work.bridgeId}:${attempt}:${work.round + 1}`,
        runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
      },
      now,
    ),
  );
  return 'waiting';
}

export type LineCheckResult = 'heads_up' | 'waiting' | 'missed' | 'over';

/**
 * A call we placed waits its turn: the oldest call goes first, and none goes while a live call is on
 * the line. At the front of a free line the heads-up goes (the `attempt`th, once for each time a live
 * call made it step back). The wait ends `call.line_wait_minutes` after the call was placed: a miss,
 * told to the customer at once. Two minutes in, the customer is told once the office is finishing a call.
 */
export async function lineCheck(
  db: Database,
  context: BusinessContext,
  work: { bridgeId: string; round: number; attempt: number },
  deps: { now?: () => Date },
): Promise<LineCheckResult> {
  const now = (deps.now ?? (() => new Date()))();
  return withBusiness(db, context, async (scope) => {
    await withdrawWaitingCall(scope, work.bridgeId, now);
    const [bridge] = await scope.tx
      .select()
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, work.bridgeId)));
    if (!bridge || !waitingForReady(bridge)) return 'over' as const;
    const settings = await loadCallSettings(scope);
    const placed = bridge.occurredAt.getTime();
    if (now.getTime() >= placed + settings.lineWaitMinutes * 60_000) {
      // The end of the line's wait has its own key: heads-ups have theirs, and one may have been decided already.
      await enqueueJob(
        scope,
        {
          type: 'call.ring',
          payload: { bridgeId: work.bridgeId, via: 'expired' },
          dedupeKey: `call.ring:${work.bridgeId}:end`,
        },
        now,
      );
      return 'missed' as const;
    }
    const atFront =
      !(await benBusy(scope, now, { except: bridge.id })) &&
      !(await waitingAhead(scope, { id: bridge.id, occurredAt: bridge.occurredAt }, now));
    if (atFront) {
      await startHeadsUp(scope, bridge.id, work.attempt, now, settings.headsUpSeconds);
      return 'heads_up' as const;
    }
    if (now.getTime() - placed >= LINE_NOTICE_SECONDS * 1000)
      await enqueueJob(
        scope,
        {
          type: 'call.line_notice',
          payload: { bridgeId: bridge.id },
          dedupeKey: `call.line_notice:${bridge.id}`,
        },
        now,
      );
    await enqueueJob(
      scope,
      {
        type: 'call.line_check',
        payload: { bridgeId: bridge.id, round: work.round + 1, attempt: work.attempt },
        dedupeKey: `call.line_check:${bridge.id}:${work.attempt}:${work.round + 1}`,
        runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
      },
      now,
    );
    return 'waiting' as const;
  });
}

/**
 * Ring me now: the desk's button on a waiting call's card. It claims the ring of the heads-up last
 * sent, as Ready does. A call waiting in line, with no heads-up out or the last one stepped back for
 * a live call, answers `in_line`: it rings once its turn comes. A call already rung, ended or decided
 * answers `not_waiting` and nothing happens.
 */
export async function readyCall(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  now: Date,
): Promise<'rang' | 'in_line' | 'not_waiting'> {
  return withBusiness(db, context, async (scope) => {
    const [bridge] = await scope.tx
      .select()
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
    if (!bridge || !waitingForReady(bridge)) return 'not_waiting' as const;
    let attempt = await latestHeadsUp(scope, bridgeId);
    if (attempt === null) {
      // No heads-up yet: at the front of a free line the desk's tap is Ready (the push may not have
      // arrived); anywhere else the call waits its turn.
      const front =
        !(await benBusy(scope, now, { except: bridge.id })) &&
        !(await waitingAhead(scope, { id: bridge.id, occurredAt: bridge.occurredAt }, now));
      if (!front) return 'in_line' as const;
      attempt = 0;
    }
    if (await claimRing(scope, bridgeId, 'button', now, attempt)) return 'rang' as const;
    // A heads-up decided and then stepped back for a live call has the next try of its line queued.
    const { queueJobs } = queueSchema;
    const [stepped] = await scope.tx
      .select({ id: queueJobs.id })
      .from(queueJobs)
      .where(
        and(
          eq(queueJobs.businessId, scope.businessId),
          eq(queueJobs.dedupeKey, `call.line_check:${bridgeId}:${attempt + 1}:0`),
        ),
      );
    return stepped ? ('in_line' as const) : ('not_waiting' as const);
  });
}

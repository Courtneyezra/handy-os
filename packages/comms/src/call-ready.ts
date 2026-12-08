/**
 * THE WAIT FOR READY: a call we place for the office rings it only after the office taps Ready on the
 * emergency-priority heads-up (`office_heads_up`, ./call-alert.ts), or Ring me now on the desk's
 * call card (`readyCall`). This is the queue's `call.ready_check`: it reads the heads-up's receipts
 * every few seconds, claims the ring once one is acknowledged, and claims the miss once the wait is
 * over. Pushover's acknowledgement callback is unsigned, so the receipt is read, never a request taken
 * on trust. The claim (`claimRing`) is one queue key per call, so Ready arriving twice, or Ready and
 * the end of the wait together, decides exactly once.
 *
 * Proved by call-ready.test.ts.
 */
import { withBusiness, type BusinessContext, type Database, enqueueJob, schema } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { claimRing, READY_POLL_SECONDS } from './call-alert';
import { loadCallSettings } from './call-settings';
import type { PushProvider } from './providers/pushover';

const { bridgeCalls } = schema;

export type ReadyCheckResult = 'ringing' | 'missed' | 'waiting' | 'over';

/** One read of a waiting call's heads-up, and what follows from it. */
export async function checkReady(
  db: Database,
  context: BusinessContext,
  work: { bridgeId: string; receipts: readonly string[]; round: number },
  deps: { push?: PushProvider | null; now?: () => Date },
): Promise<ReadyCheckResult> {
  const now = (deps.now ?? (() => new Date()))();
  const state = await withBusiness(db, context, async (scope) => {
    const [bridge] = await scope.tx
      .select({
        status: bridgeCalls.status,
        parentCallSid: bridgeCalls.parentCallSid,
        runId: bridgeCalls.runId,
        occurredAt: bridgeCalls.occurredAt,
      })
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, work.bridgeId)));
    const waiting =
      !!bridge &&
      bridge.status === 'ringing_assignee' &&
      !bridge.parentCallSid &&
      !!bridge.runId?.startsWith('ben:');
    const settings = await loadCallSettings(scope);
    return {
      waiting,
      deadline: bridge ? bridge.occurredAt.getTime() + settings.headsUpSeconds * 1000 : 0,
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
    : now.getTime() >= state.deadline
      ? ('expired' as const)
      : null;
  if (outcome) {
    await withBusiness(db, context, (scope) => claimRing(scope, work.bridgeId, outcome, now));
    await stop();
    return outcome === 'ready' ? 'ringing' : 'missed';
  }
  await withBusiness(db, context, (scope) =>
    enqueueJob(
      scope,
      {
        type: 'call.ready_check',
        payload: { bridgeId: work.bridgeId, receipts: [...work.receipts], round: work.round + 1 },
        dedupeKey: `call.ready_check:${work.bridgeId}:${work.round + 1}`,
        runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
      },
      now,
    ),
  );
  return 'waiting';
}

/**
 * Ring me now: the desk's button on a waiting call's card. It claims the ring as Ready does; a call
 * that already rang, ended or was claimed answers `false` and nothing happens.
 */
export async function readyCall(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  now: Date,
): Promise<'rang' | 'not_waiting'> {
  return withBusiness(db, context, async (scope) => {
    const [bridge] = await scope.tx
      .select({
        status: bridgeCalls.status,
        parentCallSid: bridgeCalls.parentCallSid,
        runId: bridgeCalls.runId,
      })
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
    if (
      !bridge ||
      bridge.status !== 'ringing_assignee' ||
      bridge.parentCallSid ||
      !bridge.runId?.startsWith('ben:')
    )
      return 'not_waiting' as const;
    return (await claimRing(scope, bridgeId, 'button', now)) ? ('rang' as const) : ('not_waiting' as const);
  });
}

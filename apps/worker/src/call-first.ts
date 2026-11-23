import { customerInputSequence } from '@handy-os/comms';
/** Production call-first dependencies: Ben's diary and the existing recorded bridge. */
import type { DeskDeps } from '@handy-os/agents';
import {
  benBusy,
  benMissedMessage,
  benCallSuperseded,
  benRetryRun,
  loadCallSettings,
  placeBenCall,
  sendMessage,
  storedCallFile,
  type BridgeDeps,
} from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  benOnAJobLineText,
  emergencySafetyAdvice,
  CaseFileConflictError,
  landPersonMessage,
  loadCaseFile,
  raiseException,
  callbackOfRun,
  closeMissedCallbackBooking,
  recordBenMissed,
  saveCaseFile,
} from '@handy-os/desk';
import {
  bookCallback,
  dueCallback,
  isWithinClock,
  nextCallbackSlots,
  OFFICE_HOURS,
  remindCallback,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { StaleDeskInputError } from './desk-currentness';

const BRIDGE = systemActor('call_bridge');

export function callFirst(
  db: Database,
  context: BusinessContext,
  bridge: BridgeDeps | undefined,
  now: () => Date,
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
): NonNullable<DeskDeps['callOffer']> {
  let off = false;
  const read = <T>(fn: Parameters<typeof withBusiness<T>>[2]) => withBusiness(db, context, fn);
  return {
    enabled: () =>
      read(async (scope) => {
        const [setting] = await scope.tx
          .select({ value: schema.settings.value })
          .from(schema.settings)
          .where(
            and(
              eq(schema.settings.businessId, scope.businessId),
              eq(schema.settings.key, 'call.first_enabled'),
            ),
          );
        off = setting?.value === false;
        return off ? 'call-first is off' : null;
      }),
    switchedOff: () => off,
    times: {
      nowCanRing: async (at) => {
        if (!bridge?.voice || !isWithinClock(at, OFFICE_HOURS)) return false;
        try {
          return await read(async (scope) => {
            const settings = await loadCallSettings(scope);
            return settings.enabled && !!settings.officeLeg && !(await benBusy(scope, at));
          });
        } catch {
          return false;
        }
      },
      nextSlots: async (at, requested) => {
        try {
          return { ok: true, slots: await read((scope) => nextCallbackSlots(scope, at, requested ? 80 : 3)) };
        } catch {
          return { ok: false, reason: 'Ben’s diary could not be read' };
        }
      },
    },
    acts: {
      ringNow: async (file, key) => {
        if (!bridge?.voice) return { ok: false, detail: 'No voice provider' };
        const stored = await read((scope) => loadCaseFile(scope, file.id));
        if (!stored) return { ok: false, detail: 'Conversation not found' };
        const result = await placeBenCall(
          db,
          context,
          { conversationId: stored.conversationId, runId: key, jobId: stored.jobId },
          { ...bridge, now, assertCurrent },
        );
        return result.ok ? { ok: true, bridgeId: result.bridgeId } : { ok: false, detail: result.reason };
      },
      bookSlot: async (file, slot, sourceTurnId) =>
        read(async (scope) => {
          const stored = await loadCaseFile(scope, file.id);
          if (!stored) return { ok: false, reason: 'conflict', message: 'Conversation not found' };
          await assertCurrent?.(scope);
          return bookCallback(scope, stored.conversationId, slot, now(), stored.jobId, sourceTurnId);
        }),
    },
  };
}

/**
 * Ben missed a call-first bridge (ruling 250): he is rung once more, five minutes on. Missed again,
 * or with no retry possible, the customer is told he is on a job and picks a time from the free
 * slots, and Ben has the call on his desk. When the call was a booked callback, that one card replaces
 * the booking's own.
 */
export async function benMissed(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  const row = await withBusiness(db, context, async (scope) => {
    const [found] = await scope.tx
      .select()
      .from(schema.bridgeCalls)
      .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, bridgeId)));
    return found?.customerPartyId
      ? { ...found, preparedThrough: await customerInputSequence(scope, found.customerPartyId) }
      : null;
  });
  if (!row?.runId?.startsWith('ben:') || !row.conversationId || !row.customerPartyId) return;
  if (row.status !== 'assignee_missed' && row.status !== 'failed') return;
  const retry = benRetryRun(row.runId);
  if (retry && bridge?.voice) {
    // A takeover or newer input since Ben was first rung supersedes the retry, as it does the desk's turn.
    const assertCurrent = async (scope: BusinessScope) => {
      if (await benCallSuperseded(scope, row)) throw new StaleDeskInputError();
    };
    try {
      const rung = await placeBenCall(
        db,
        context,
        { conversationId: row.conversationId, runId: retry, jobId: row.jobId },
        { ...bridge, now, assertCurrent },
      );
      if (rung.ok) return;
    } catch (error) {
      if (error instanceof StaleDeskInputError) return;
      throw error;
    }
  }
  const key = retry ?? row.runId.slice('ben:'.length);
  const conversationId = row.conversationId;
  const partyId = row.customerPartyId;
  const at = now();
  const emergencyAdvice = await withBusiness(db, context, async (scope) => {
    const held = await storedCallFile(scope, row);
    if (held?.conversationId !== conversationId) return null;
    const attempts = retry
      ? []
      : await scope.tx
          .select({ id: schema.bridgeCalls.id, runId: schema.bridgeCalls.runId })
          .from(schema.bridgeCalls)
          .where(
            and(
              eq(schema.bridgeCalls.businessId, scope.businessId),
              eq(schema.bridgeCalls.conversationId, conversationId),
              eq(schema.bridgeCalls.customerPartyId, partyId),
            ),
          );
    const originalId = retry
      ? row.id
      : attempts.find((attempt) => attempt.runId && benRetryRun(attempt.runId) === row.runId!.slice(4))?.id;
    const rung = held.file.callOffer?.history.find(
      (event) => event.event === 'rung_now' && event.detail === `bridge ${originalId}`,
    );
    const offer = held.file.callOffer;
    const offeredIndex = held.file.turns.findIndex((turn) => turn.id === offer?.offeredTurnId);
    const rungIndex = held.file.turns.findIndex((turn) => turn.id === rung?.turnId);
    // The ring belongs to the consent turn; the emergency report preceded its outbound offer.
    const turn =
      offer?.emergency && offeredIndex >= 0 && rungIndex > offeredIndex
        ? held.file.turns.slice(0, offeredIndex).findLast((turn) => turn.direction === 'inbound')
        : held.file.turns[rungIndex];
    return turn ? emergencySafetyAdvice(turn.body) : null;
  });
  const slots = await withBusiness(db, context, (scope) => nextCallbackSlots(scope, at));
  // The customer was told they would be rung, so they are always told he could not, in his own
  // words (ruling 89); with no free slot, a time they name goes to Ben to arrange. Outside their
  // WhatsApp window it is the approved template, or, until that is configured, Ben's card alone.
  if (!bridge?.providers) throw new Error('no providers to tell the customer Ben is on a job');
  const words = [emergencyAdvice, benOnAJobLineText(slots)].filter(Boolean).join(' ');
  const message = await withBusiness(db, context, (scope) => benMissedMessage(scope, row, words, at));
  const body = message?.body ?? words;
  const sent = message
    ? await sendMessage(
        db,
        context,
        {
          sender: 'system.call_bridge',
          preparedThrough: row.preparedThrough,
          approver: BRIDGE,
          toPartyId: partyId,
          ...message,
          idempotencyKey: `call.ben_missed:${key}`,
          ...(row.jobId ? { jobId: row.jobId } : {}),
        },
        { providers: bridge.providers, now },
      )
    : null;
  if (sent?.outcome === 'sent') {
    const land = () =>
      withBusiness(db, context, async (scope) => {
        const held = await storedCallFile(scope, row);
        if (!held || held.conversationId !== conversationId) return;
        if (held.file.turns.some((t) => t.id === sent.turnId)) return;
        const landed = landPersonMessage(
          {
            file: held.file,
            partyId,
            approver: BRIDGE,
            channel: 'whatsapp',
            window: { state: 'open', reason: 'WhatsApp follow-up accepted by gate', opensUntil: null },
            bubbles: [{ text: body, gapMs: 0 }],
            turnId: sent.turnId,
            sendId: `call.ben_missed:${key}`,
          },
          { now: () => at },
        );
        if (!landed.ok) return;
        if (held.file.callOffer) recordBenMissed(held.file.callOffer, at, slots, sent.turnId);
        await saveCaseFile(scope, held, { by: BRIDGE, now: at });
      });
    try {
      await land();
    } catch (error) {
      if (!(error instanceof CaseFileConflictError)) throw error;
      await land();
    }
  }
  // A missed booked callback is one card: "Call back now." replaces the booking's own.
  const booked = callbackOfRun(key);
  await withBusiness(db, context, async (scope) => {
    await raiseException(scope, {
      kind: 'held',
      reason: 'call_back_now',
      context: {},
      key: `call_back_now:${key}`,
      jobId: row.jobId,
      conversationId,
      urgency: 95,
      by: BRIDGE,
      at,
    });
    if (booked) await closeMissedCallbackBooking(scope, { exceptionId: booked, by: BRIDGE, at });
  });
}

/** A booked callback is due (ruling 250: "the system rings Ben then"); where he cannot be rung, it is on his desk. */
export async function ringCallback(
  db: Database,
  context: BusinessContext,
  exceptionId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  const due = await withBusiness(db, context, (scope) => dueCallback(scope, exceptionId, now()));
  if (!due) return;
  if (bridge?.voice) {
    // New input or an ownership change since booking leaves the callback on Ben's desk.
    const assertCurrent = async (scope: BusinessScope) => {
      if (
        await benCallSuperseded(scope, {
          id: due.id,
          runId: `ben:callback:${exceptionId}`,
          conversationId: due.conversationId,
        })
      )
        throw new StaleDeskInputError();
    };
    try {
      const rung = await placeBenCall(
        db,
        context,
        { conversationId: due.conversationId, jobId: due.jobId, runId: `callback:${exceptionId}` },
        { ...bridge, now, assertCurrent },
      );
      if (rung.ok) return;
    } catch (error) {
      if (!(error instanceof StaleDeskInputError)) throw error;
    }
  }
  await withBusiness(db, context, (scope) => remindCallback(scope, exceptionId, now()));
}

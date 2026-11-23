import { customerInputSequence } from '@handy-os/comms';
/** Production call-first dependencies: Ben's diary and the existing recorded bridge. */
import type { DeskDeps } from '@handy-os/agents';
import {
  benBusy,
  benMissedMessage,
  benCallSuperseded,
  benRetryRun,
  conversationControl,
  isCallNowRun,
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
  CALL_NOW_FALLBACK_LEAD_MS,
  callNowBookedLineText,
  callNowFailureWords,
  callNowNoSlotLineText,
  emergencySafetyAdvice,
  CaseFileConflictError,
  landPersonMessage,
  loadCaseFile,
  raiseException,
  callbackOfRun,
  closeMissedCallbackBooking,
  recordBenMissed,
  recordCallNowFailed,
  saveCaseFile,
  type CallSlot,
} from '@handy-os/desk';
import { note } from '@handy-os/telemetry';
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
 * Ben's leg of a system-placed call ended without the customer being dialled. A call-now
 * (`callNowFailed`) is not retried: the next free callback is booked and named to the customer. A
 * booked callback Ben missed (ruling 250) is rung once more, five minutes on; missed again, or with
 * no retry possible, the customer is told he is on a job and picks a time from the free slots, and Ben
 * has the call on his desk. When the call was a booked callback, that one card replaces the booking's
 * own.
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
  if (isCallNowRun(row.runId)) {
    if (row.status !== 'assignee_missed' && row.status !== 'failed' && row.status !== 'refused') return;
    return callNowFailed(
      db,
      context,
      { ...row, conversationId: row.conversationId, customerPartyId: row.customerPartyId },
      bridge,
      now,
    );
  }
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

type MissedBridge = typeof schema.bridgeCalls.$inferSelect & {
  conversationId: string;
  customerPartyId: string;
  preparedThrough: Awaited<ReturnType<typeof customerInputSequence>>;
};

/**
 * The emergency's safety advice that rides on a call-now's follow-up, when the offer was an
 * emergency's: the advice for the words that reported it. Null otherwise.
 */
async function emergencyAdviceFor(scope: BusinessScope, row: MissedBridge): Promise<string | null> {
  const held = await storedCallFile(scope, row);
  if (held?.conversationId !== row.conversationId) return null;
  const offer = held.file.callOffer;
  const rung = offer?.history.find(
    (event) => event.event === 'rung_now' && event.detail === `bridge ${row.id}`,
  );
  const offeredIndex = held.file.turns.findIndex((turn) => turn.id === offer?.offeredTurnId);
  const rungIndex = held.file.turns.findIndex((turn) => turn.id === rung?.turnId);
  // The ring belongs to the consent turn; an emergency's report preceded its outbound offer.
  const turn =
    offer?.emergency && offeredIndex >= 0 && rungIndex > offeredIndex
      ? held.file.turns.slice(0, offeredIndex).findLast((turn) => turn.direction === 'inbound')
      : held.file.turns[rungIndex];
  return turn ? emergencySafetyAdvice(turn.body) : null;
}

/**
 * A call-now nobody took (the founder, 19 Nov 2026): Ben's leg rang out, went to his voicemail, was
 * answered without a press of 1, was refused (the customer wrote again first, among others) or failed.
 * There is no retry: the next free callback, a quarter of an hour on at the soonest, is booked, and
 * the customer gets one message naming it with a reply to change it. With no slot free they are asked
 * when suits; then, or for an emergency, Ben also has the call on his desk. A conversation Ben has taken over, or a customer we may
 * not contact by phone, gets nothing booked or sent. Why it failed is recorded on the call offer, and
 * in the trace.
 */
async function callNowFailed(
  db: Database,
  context: BusinessContext,
  row: MissedBridge,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  const at = now();
  const why = callNowFailureWords(row.error, row.status);
  const outcome = await withBusiness(db, context, async (scope) => {
    if ((await conversationControl(scope, row.conversationId)).control === 'human')
      return { kind: 'ben_has_it' as const };
    if (row.error === 'do_not_contact') return { kind: 'barred' as const };
    const slots = await nextCallbackSlots(scope, new Date(at.getTime() + CALL_NOW_FALLBACK_LEAD_MS));
    let slot: CallSlot | null = null;
    for (const free of slots) {
      const booked = await bookCallback(scope, row.conversationId, free, at, row.jobId, `call_now:${row.id}`);
      if (booked.ok) {
        slot = booked.slot ?? free;
        break;
      }
    }
    return { kind: 'fallback' as const, slot, slots, advice: await emergencyAdviceFor(scope, row) };
  });
  note('step', 'call-now fell back', {
    metadata: {
      bridgeId: row.id,
      conversationId: row.conversationId,
      bridgeStatus: row.status,
      bridgeError: row.error,
      reason: why,
      outcome: outcome.kind,
      ...(outcome.kind === 'fallback' ? { callbackStartsAt: outcome.slot?.startsAt ?? null } : {}),
    },
  });
  const record = (turnId: string | null, slot: CallSlot | null, slots: CallSlot[]) => {
    const write = () =>
      withBusiness(db, context, async (scope) => {
        const held = await storedCallFile(scope, row);
        if (!held || held.conversationId !== row.conversationId || !held.file.callOffer) return;
        if (turnId && !held.file.turns.some((t) => t.id === turnId)) return;
        if (!recordCallNowFailed(held.file.callOffer, at, { bridgeId: row.id, why, slot, slots, turnId }))
          return;
        await saveCaseFile(scope, held, { by: BRIDGE, now: at });
      });
    return write().catch((error: unknown) => {
      if (!(error instanceof CaseFileConflictError)) throw error;
      return write();
    });
  };
  if (outcome.kind !== 'fallback') {
    await record(null, null, []);
    return;
  }
  const { slot, slots, advice } = outcome;
  const words = [advice, slot ? callNowBookedLineText(slot) : callNowNoSlotLineText()]
    .filter(Boolean)
    .join(' ');
  if (!bridge?.providers) throw new Error('no providers to tell the customer the call is booked');
  const message = await withBusiness(db, context, (scope) => benMissedMessage(scope, row, words, at));
  const body = message?.body ?? words;
  const sendId = `call.now_failed:${row.id}`;
  const sent = message
    ? await sendMessage(
        db,
        context,
        {
          sender: 'system.call_bridge',
          preparedThrough: row.preparedThrough,
          approver: BRIDGE,
          toPartyId: row.customerPartyId,
          ...message,
          idempotencyKey: sendId,
          ...(row.jobId ? { jobId: row.jobId } : {}),
        },
        { providers: bridge.providers, now },
      )
    : null;
  if (sent?.outcome === 'sent') {
    const land = () =>
      withBusiness(db, context, async (scope) => {
        const held = await storedCallFile(scope, row);
        if (!held || held.conversationId !== row.conversationId) return;
        if (held.file.turns.some((t) => t.id === sent.turnId)) return;
        const landed = landPersonMessage(
          {
            file: held.file,
            partyId: row.customerPartyId,
            approver: BRIDGE,
            channel: 'whatsapp',
            window: { state: 'open', reason: 'WhatsApp follow-up accepted by gate', opensUntil: null },
            bubbles: [{ text: body, gapMs: 0 }],
            turnId: sent.turnId,
            sendId,
          },
          { now: () => at },
        );
        if (!landed.ok) return;
        await saveCaseFile(scope, held, { by: BRIDGE, now: at });
      });
    try {
      await land();
    } catch (error) {
      if (!(error instanceof CaseFileConflictError)) throw error;
      await land();
    }
  }
  await record(sent?.outcome === 'sent' ? sent.turnId : null, slot, slots);
  // With no slot to book, or an emergency (ruling 256), Ben also has the call on his desk now.
  if (!slot || advice)
    await withBusiness(db, context, (scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        context: {},
        key: `call_back_now:${row.id}`,
        jobId: row.jobId,
        conversationId: row.conversationId,
        urgency: 95,
        by: BRIDGE,
        at,
      }),
    );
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

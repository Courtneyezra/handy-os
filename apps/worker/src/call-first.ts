import { customerInputSequence } from '@handy-os/comms';
/** Production call-first dependencies: whether a call can ring, and the recorded bridge that rings. */
import type { DeskDeps } from '@handy-os/agents';
import {
  benMissedMessage,
  callNowLive,
  withdrawCallNow,
  customerWhatsappWindowOpen,
  benCallSuperseded,
  benRetryRun,
  callbackFollowUpRun,
  conversationControl,
  isCallNowRun,
  loadCallSettings,
  placeBenCall,
  sendMessage,
  storedCallFile,
  waitingForReady,
  type BridgeDeps,
  WITHDRAWN,
} from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  callNowFailureWords,
  emergencySafetyAdvice,
  CALL_LINE_WAIT_LINE,
  CALL_UNCONNECTED_LINE,
  CaseFileConflictError,
  landPersonMessage,
  loadCaseFile,
  raiseException,
  callbackOfRun,
  closeMissedCallbackBooking,
  recordBenMissed,
  recordCallbackOwed,
  recordCallNowFailed,
  saveCaseFile,
} from '@handy-os/desk';
import { note } from '@handy-os/telemetry';
import {
  dueCallback,
  dueCallbackFollowUp,
  isWithinClock,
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
            // A busy office is no reason to refuse: a call we place waits its turn in line.
            return settings.enabled && !!settings.officeLeg;
          });
        } catch {
          return false;
        }
      },
    },
    acts: {
      ringNow: async (file, key, options) => {
        if (!bridge?.voice) return { ok: false, detail: 'No voice provider' };
        const stored = await read((scope) => loadCaseFile(scope, file.id));
        if (!stored) return { ok: false, detail: 'Conversation not found' };
        const result = await placeBenCall(
          db,
          context,
          {
            conversationId: stored.conversationId,
            runId: key,
            jobId: stored.jobId,
            // An emergency rings at once: the office is not asked for Ready first.
            immediate: !!options?.emergency || !!file.callOffer?.emergency,
          },
          { ...bridge, now, assertCurrent },
        );
        return result.ok ? { ok: true, bridgeId: result.bridgeId } : { ok: false, detail: result.reason };
      },
      callLive: (bridgeId) => callNowLive(db, context, bridgeId),
      withdraw: (bridgeId) => withdrawCallNow(db, context, bridgeId, now(), bridge?.voice),
    },
  };
}

/**
 * Ben's leg of a system-placed call ended without the customer being dialled. A call-now
 * (`callNowFailed`) is not retried. A booked callback Ben missed (ruling 250) is rung once more,
 * five minutes on; missed again, or with no retry possible, the customer is told. No new time is
 * booked and the desk carries on in the chat, so Ben has a card only where nothing could be said to
 * them (the captain unticked callbacks, 5 Dec 2026). A missed booked callback's own card closes
 * either way.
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
    if (row.status === 'refused' && row.error === WITHDRAWN) return;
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
  // The customer was told they would be rung, so they are always told he could not (ruling 89).
  // Outside their WhatsApp window it is the approved template, or, until that is configured, nothing.
  if (!bridge?.providers) throw new Error('no providers to tell the customer the call did not connect');
  const words = [emergencyAdvice, CALL_UNCONNECTED_LINE].filter(Boolean).join(' ');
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
        if (held.file.callOffer) recordBenMissed(held.file.callOffer, at, sent.turnId);
        recordCallbackOwed(held.file, at);
        await saveCaseFile(scope, held, { by: BRIDGE, now: at });
      });
    try {
      await land();
    } catch (error) {
      if (!(error instanceof CaseFileConflictError)) throw error;
      await land();
    }
  }
  const booked = callbackOfRun(key);
  await withBusiness(db, context, async (scope) => {
    if (sent?.outcome !== 'sent')
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        context: booked ? { replaces: booked } : {},
        key: `call_back_now:${key}`,
        jobId: row.jobId,
        conversationId,
        urgency: 95,
        by: BRIDGE,
        at,
      });
    // A missed booked callback is at most one card: "Call back now." replaces the booking's own.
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
 * A call-now nobody took (the founder, 19 Nov 2026): the office's leg rang out, a handset's voicemail
 * answered it, it was refused (the customer wrote again first, among others) or it failed. There is
 * no retry and no time is booked: the customer gets one message and the desk carries on in the chat.
 * Ben has a card only where that message could not go (the captain unticked callbacks, 5 Dec 2026).
 * A conversation Ben has taken over, or a customer we may not contact by phone, gets nothing sent.
 * Why it failed is recorded on the call offer, and in the trace.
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
    return { kind: 'fallback' as const, advice: await emergencyAdviceFor(scope, row) };
  });
  note('step', 'call-now fell back', {
    metadata: {
      bridgeId: row.id,
      conversationId: row.conversationId,
      bridgeStatus: row.status,
      bridgeError: row.error,
      reason: why,
      outcome: outcome.kind,
    },
  });
  const record = (turnId: string | null) => {
    const write = () =>
      withBusiness(db, context, async (scope) => {
        const held = await storedCallFile(scope, row);
        if (!held || held.conversationId !== row.conversationId || !held.file.callOffer) return;
        if (turnId && !held.file.turns.some((t) => t.id === turnId)) return;
        if (!recordCallNowFailed(held.file.callOffer, at, { bridgeId: row.id, why, turnId })) return;
        // Ben's list owes them a ring unless they wrote again first, which rang nobody by their own doing.
        if (outcome.kind === 'fallback' && row.error !== 'superseded') recordCallbackOwed(held.file, at);
        await saveCaseFile(scope, held, { by: BRIDGE, now: at });
      });
    return write().catch((error: unknown) => {
      if (!(error instanceof CaseFileConflictError)) throw error;
      return write();
    });
  };
  if (outcome.kind !== 'fallback') {
    await record(null);
    return;
  }
  const words = [outcome.advice, CALL_UNCONNECTED_LINE].filter(Boolean).join(' ');
  if (!bridge?.providers) throw new Error('no providers to tell the customer the call did not connect');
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
  await record(sent?.outcome === 'sent' ? sent.turnId : null);
  if (sent?.outcome !== 'sent')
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

/**
 * A call we placed has waited two minutes in the office's line (the plan for HAO-711): the customer,
 * who was told to expect a call, gets one line saying the office is finishing another. Once, and only
 * while the call still waits; a conversation Ben has taken over, or a customer we may not contact, gets nothing.
 */
export async function lineNotice(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  const at = now();
  const row = await withBusiness(db, context, async (scope) => {
    const [found] = await scope.tx
      .select()
      .from(schema.bridgeCalls)
      .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, bridgeId)));
    if (!found || !waitingForReady(found) || !found.conversationId || !found.customerPartyId) return null;
    if ((await conversationControl(scope, found.conversationId)).control === 'human') return null;
    return {
      ...found,
      conversationId: found.conversationId,
      customerPartyId: found.customerPartyId,
      preparedThrough: await customerInputSequence(scope, found.customerPartyId),
    };
  });
  if (!row) return;
  if (!bridge?.providers) throw new Error('no providers to tell the customer the call is waiting');
  // Only free words, inside their WhatsApp window: the missed-you template says we already tried to ring,
  // which is untrue of a call still waiting. Outside the window nothing is said; the miss, if it comes, says it.
  const message = (await withBusiness(db, context, (scope) =>
    customerWhatsappWindowOpen(scope, row.customerPartyId, at),
  ))
    ? { channel: 'whatsapp' as const, body: CALL_LINE_WAIT_LINE }
    : null;
  if (!message) return;
  const sendId = `call.line_notice:${row.id}`;
  const sent = await sendMessage(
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
  );
  if (sent.outcome !== 'sent') return;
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
          bubbles: [{ text: message.body, gapMs: 0 }],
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

/** A booked callback is due (ruling 250: "the system rings Ben then"); where he cannot be rung, it is on his desk. */
export async function ringCallback(
  db: Database,
  context: BusinessContext,
  exceptionId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  await ringBooked(db, context, exceptionId, bridge, now, false);
}

/**
 * The customer did not answer Ben's call for the callback they booked, and its follow-up is due (rule
 * C17): Ben is rung for it once more, on a run of its own, so the call they missed is not placed again.
 * Where he cannot be rung, it is on his desk, as a due callback is.
 */
export async function ringCallbackFollowUp(
  db: Database,
  context: BusinessContext,
  exceptionId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): Promise<void> {
  await ringBooked(db, context, exceptionId, bridge, now, true);
}

async function ringBooked(
  db: Database,
  context: BusinessContext,
  exceptionId: string,
  bridge: BridgeDeps | undefined,
  now: () => Date,
  followUp: boolean,
): Promise<void> {
  const due = await withBusiness(db, context, (scope) =>
    followUp ? dueCallbackFollowUp(scope, exceptionId, now()) : dueCallback(scope, exceptionId, now()),
  );
  if (!due) return;
  const runId = followUp ? callbackFollowUpRun(exceptionId) : `callback:${exceptionId}`;
  if (bridge?.voice) {
    // New input or an ownership change since booking leaves the callback on Ben's desk.
    const assertCurrent = async (scope: BusinessScope) => {
      if (
        await benCallSuperseded(scope, {
          id: due.id,
          runId: `ben:${runId}`,
          conversationId: due.conversationId,
        })
      )
        throw new StaleDeskInputError();
    };
    try {
      const rung = await placeBenCall(
        db,
        context,
        { conversationId: due.conversationId, jobId: due.jobId, runId },
        { ...bridge, now, assertCurrent },
      );
      if (rung.ok) return;
    } catch (error) {
      if (!(error instanceof StaleDeskInputError)) throw error;
    }
  }
  await withBusiness(db, context, (scope) => remindCallback(scope, exceptionId, now()));
}

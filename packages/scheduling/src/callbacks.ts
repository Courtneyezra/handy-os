/**
 * Ben's callback diary. Reservations live on the desk's exception rows, with their event. A booking
 * is open until the call happens (a connected call with the office closes it, `clearCallCardsOnConnect`)
 * or is missed (the "call back now" card replaces it); closing it frees its time. A customer who does
 * not answer Ben's call leaves it open, and he is rung for it once more a minute later (rule C17).
 */
import { systemActor, type ExceptionContext } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { closeMissedCallbackBooking, raiseException, resolveException } from '@handy-os/desk';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { isWithinClock, nextWorkingSlot, OFFICE_HOURS } from './working-hours';

const { businesses, exceptions } = schema;
const CALLBACK = systemActor('call_first');
const HOUR = 60 * 60_000;
const HALF_HOUR = 30 * 60_000;
/** How long after Ben's unanswered call for a booked callback he is rung for it again (rule C17; R15 Q05's next due). */
const CALLBACK_FOLLOW_UP_MS = 60_000;
type BookedCallback = NonNullable<ExceptionContext<'held'>['callback']>;
export interface CallbackSlot {
  startsAt: string;
  endsAt: string;
  label: string;
}
const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

function callbackSlot(startsAt: string, endsAt: string): CallbackSlot {
  const start = new Date(startsAt);
  return {
    startsAt,
    endsAt,
    label: `${day.format(start)}, ${time.format(start).replace(/\s/g, '').toLowerCase()}`,
  };
}
async function reservations(scope: BusinessScope) {
  return scope.tx
    .select({ context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.kind, 'held'),
        eq(exceptions.reason, 'callback_booked'),
        isNull(exceptions.resolvedAt),
      ),
    );
}
function occupied(rows: Awaited<ReturnType<typeof reservations>>, start: number, end: number) {
  return rows.some(({ context }) => {
    const callback = (context as { callback?: { startsAt: string; endsAt: string } }).callback;
    return callback && Date.parse(callback.startsAt) < end && Date.parse(callback.endsAt) > start;
  });
}
/** Free on-the-hour callbacks in Ben's working hours; returns up to `limit` (three by default). */
export async function nextCallbackSlots(scope: BusinessScope, at: Date, limit = 3): Promise<CallbackSlot[]> {
  const rows = await reservations(scope);
  let cursor = Math.ceil((at.getTime() + 1) / HOUR) * HOUR;
  const slots: CallbackSlot[] = [];
  for (let i = 0; i < 336 && slots.length < limit; i++) {
    const start = nextWorkingSlot(new Date(cursor), OFFICE_HOURS);
    const end = new Date(start.getTime() + HALF_HOUR);
    if (
      isWithinClock(new Date(end.getTime() - 1), OFFICE_HOURS) &&
      !occupied(rows, start.getTime(), end.getTime())
    )
      slots.push(callbackSlot(start.toISOString(), end.toISOString()));
    cursor = start.getTime() + HOUR;
  }
  return slots;
}
/** Recheck under a business lock: two customers cannot reserve the same callback. */
export async function bookCallback(
  scope: BusinessScope,
  conversationId: string,
  slot: CallbackSlot,
  at: Date,
  jobId: string | null,
  sourceTurnId?: string,
) {
  await scope.tx
    .select({ id: businesses.id })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId))
    .for('update');
  const key = `callback:${conversationId}:${sourceTurnId ?? slot.startsAt}`;
  const [prior] = await scope.tx
    .select({ id: exceptions.id, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        or(
          eq(exceptions.publicKey, key),
          // A booking a call has since closed no longer holds its time: the same time may be booked again.
          and(
            eq(exceptions.conversationId, conversationId),
            eq(exceptions.reason, 'callback_booked'),
            isNull(exceptions.resolvedAt),
            sql`${exceptions.context}->'callback'->>'startsAt' = ${slot.startsAt}`,
            sql`${exceptions.context}->'callback'->>'endsAt' = ${slot.endsAt}`,
          ),
        ),
      ),
    );
  if (prior) {
    const reserved = (prior.context as { callback: { startsAt: string; endsAt: string } }).callback;
    return {
      ok: true as const,
      exceptionId: prior.id,
      slot: callbackSlot(reserved.startsAt, reserved.endsAt),
    };
  }
  const start = Date.parse(slot.startsAt);
  const available = start > at.getTime() ? await nextCallbackSlots(scope, new Date(start - 1)) : [];
  if (!available.some((s) => s.startsAt === slot.startsAt && s.endsAt === slot.endsAt))
    return { ok: false as const, reason: 'taken' as const, message: 'That callback is no longer free.' };
  const booked = await raiseException(scope, {
    kind: 'held',
    reason: 'callback_booked',
    key,
    conversationId,
    jobId,
    context: { callback: { startsAt: slot.startsAt, endsAt: slot.endsAt } },
    by: CALLBACK,
    at,
  });
  // One booked callback per conversation: a new time (a better one the customer replied with) replaces
  // the one booked before, so Ben is not rung twice.
  const earlier = await scope.tx
    .select({ publicKey: exceptions.publicKey })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.conversationId, conversationId),
        eq(exceptions.reason, 'callback_booked'),
        isNull(exceptions.resolvedAt),
        ne(exceptions.id, booked.id),
      ),
    );
  for (const row of earlier)
    await resolveException(scope, {
      key: row.publicKey,
      resolution: 'cleared',
      note: 'replaced by a newer callback time',
      by: CALLBACK,
      at,
    });
  await enqueueJob(
    scope,
    {
      type: 'call.remind',
      payload: { exceptionId: booked.id },
      dedupeKey: `call.remind:${booked.id}`,
      runAt: new Date(slot.startsAt),
    },
    at,
  );
  return { ok: true as const, exceptionId: booked.id, slot: callbackSlot(slot.startsAt, slot.endsAt) };
}
/** The booked callback once its time has come; null once it is closed. Early, it throws, so the queue tries again. */
export async function dueCallback(scope: BusinessScope, exceptionId: string, at: Date) {
  const [row] = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.id, exceptionId),
        eq(exceptions.reason, 'callback_booked'),
        isNull(exceptions.resolvedAt),
      ),
    );
  if (!row || !row.conversationId) return null;
  const callback = (row.context as ExceptionContext<'held'>).callback;
  if (!callback) return null;
  if (Date.parse(callback.startsAt) > at.getTime()) throw new Error(`callback ${exceptionId} is not due yet`);
  return { id: row.id, jobId: row.jobId, conversationId: row.conversationId, callback };
}
/**
 * Ben could not be rung for a due callback: an urgent reminder on his desk, once, unless he has closed
 * it. The reminder replaces the booking's own card, closed in the same transaction, so a missed
 * callback is one card on his desk, not two.
 */
export async function remindCallback(scope: BusinessScope, exceptionId: string, at: Date) {
  const due = await dueCallback(scope, exceptionId, at);
  if (!due) return;
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_back_now',
    key: `call.remind:${due.id}`,
    jobId: due.jobId,
    conversationId: due.conversationId,
    context: { callback: due.callback, replaces: due.id },
    urgency: 95,
    by: CALLBACK,
    at,
  });
  await closeMissedCallbackBooking(scope, { exceptionId: due.id, by: CALLBACK, at });
}
/**
 * The customer did not answer Ben's call for the callback they booked (rule C17): the booking stays
 * open and its one follow-up is queued, due a minute after the missed call was placed, or now where
 * that minute has already gone. Returns when it is due; null where the booking is closed or already
 * has its follow-up, so a follow-up they miss is not followed up again.
 */
export async function scheduleCallbackFollowUp(
  scope: BusinessScope,
  input: { exceptionId: string; bridgeId: string; placedAt: Date; at: Date },
): Promise<{ dueAt: string } | null> {
  const [row] = await scope.tx
    .select({ id: exceptions.id, jobId: exceptions.jobId, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.id, input.exceptionId),
        eq(exceptions.kind, 'held'),
        eq(exceptions.reason, 'callback_booked'),
        isNull(exceptions.resolvedAt),
      ),
    )
    .for('update');
  if (!row) return null;
  const context = row.context as ExceptionContext<'held'>;
  if (!context.callback || context.callback.followUp) return null;
  const dueAt = new Date(
    Math.max(input.placedAt.getTime() + CALLBACK_FOLLOW_UP_MS, input.at.getTime()),
  ).toISOString();
  const callback: BookedCallback = {
    ...context.callback,
    followUp: { dueAt, afterBridgeId: input.bridgeId },
  };
  await scope.tx
    .update(exceptions)
    .set({ context: { ...context, callback } })
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, row.id)));
  await appendEvent(scope, {
    type: 'exception.follow_up_scheduled',
    actor: CALLBACK,
    subjectId: row.id,
    payload: { bridgeId: input.bridgeId, dueAt },
    idempotencyKey: `exception.follow_up_scheduled:${row.id}`,
    occurredAt: input.at,
    ...(row.jobId ? { jobId: row.jobId } : {}),
  });
  await enqueueJob(
    scope,
    {
      type: 'call.follow_up',
      payload: { exceptionId: row.id },
      dedupeKey: `call.follow_up:${row.id}`,
      runAt: new Date(dueAt),
    },
    input.at,
  );
  return { dueAt };
}
/** A booked callback once its follow-up is due; null once it is closed or has none. Early, it throws, so the queue tries again. */
export async function dueCallbackFollowUp(scope: BusinessScope, exceptionId: string, at: Date) {
  const due = await dueCallback(scope, exceptionId, at);
  const followUp = due?.callback.followUp;
  if (!due || !followUp) return null;
  if (Date.parse(followUp.dueAt) > at.getTime())
    throw new Error(`callback ${exceptionId} follow-up is not due yet`);
  return { ...due, followUp };
}

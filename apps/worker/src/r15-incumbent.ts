import type { InboundDeps } from '@handy-os/comms';
import { EVENT_REGISTRY, isUuid, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { listOpenExceptions } from '@handy-os/desk';
import { can, liveTenanciesOf, loadPrincipal } from '@handy-os/identity';
import { and, asc, eq } from 'drizzle-orm';

const QUALIFIED = 'turn.urgent_report_qualified';
const { events, exceptions } = schema;

// The caller represents an already qualified signal, not a classifier of message text.
// This experiment is not wired into any deployed entry point.
export function urgentReportQualification(input: {
  propertyId: string;
  originalDueAt: Date;
  recoveryKey?: string;
}): NonNullable<InboundDeps['recordQualification']> {
  return async (scope, { turnId, partyId, at }) => {
    if (!isUuid(input.propertyId) || !(input.originalDueAt.getTime() >= at.getTime())) return;
    const principal = await loadPrincipal(scope, partyId);
    if (!principal || !can(principal, 'issues.report')) return;
    const tenancy = (await liveTenanciesOf(scope, partyId)).find(
      (row) => row.propertyId === input.propertyId,
    );
    if (!tenancy) return;
    await appendEvent(scope, {
      type: QUALIFIED,
      subjectId: turnId,
      actor: systemActor('r15_offline_intake'),
      idempotencyKey: `${QUALIFIED}:${turnId}`,
      occurredAt: at,
      payload: {
        propertyId: tenancy.propertyId,
        originalDueAt: input.originalDueAt.toISOString(),
        recoveryKey: input.recoveryKey,
      },
    });
  };
}

async function callbackFacts(scope: BusinessScope) {
  const callbacks = [];
  for (const card of await listOpenExceptions(scope)) {
    if (card.kind !== 'held' || !card.conversationId) continue;
    if (card.reason !== 'callback_booked' && card.reason !== 'call_back_now') continue;
    let booking: { id: string; context: unknown } = { id: card.id, context: card.context };
    if (card.reason === 'call_back_now') {
      const bookingId = card.key.slice('call.remind:'.length);
      if (!card.key.startsWith('call.remind:') || !isUuid(bookingId)) continue;
      const [original] = await scope.tx
        .select({ id: exceptions.id, context: exceptions.context })
        .from(exceptions)
        .where(
          and(
            eq(exceptions.businessId, scope.businessId),
            eq(exceptions.id, bookingId),
            eq(exceptions.conversationId, card.conversationId),
            eq(exceptions.reason, 'callback_booked'),
          ),
        );
      if (!original) continue;
      booking = original;
    }
    const context = booking.context as { callback?: { startsAt?: unknown } } | null;
    const time = context?.callback?.startsAt;
    if (typeof time !== 'string' || !Number.isFinite(Date.parse(time))) continue;
    callbacks.push({
      bookingId: booking.id,
      evidenceId: card.id,
      conversationId: card.conversationId,
      originalDueAt: new Date(time).toISOString(),
      state: card.reason === 'callback_booked' ? ('booked' as const) : ('missed' as const),
    });
  }
  return callbacks;
}

/** A new reader over durable inputs; neither a wake nor the existing worker is a dependency. */
export async function readIncumbentObligations(
  db: Database,
  business: BusinessContext,
  operatorId: string,
  at: Date,
) {
  return withBusiness(db, business, async (scope) => {
    const principal = await loadPrincipal(scope, operatorId);
    if (!principal || !can(principal, 'desk.view_all')) return null;
    const rows = await scope.tx
      .select({
        subjectId: events.subjectId,
        evidenceId: events.id,
        occurredAt: events.occurredAt,
        payload: events.payload,
      })
      .from(events)
      .where(and(eq(events.businessId, scope.businessId), eq(events.type, QUALIFIED)))
      .orderBy(asc(events.seq));
    const urgent = rows.map(({ subjectId, evidenceId, occurredAt, payload }) => {
      const { propertyId, originalDueAt, recoveryKey } = EVENT_REGISTRY[QUALIFIED].payload.parse(payload);
      return {
        reportId: subjectId,
        propertyId,
        evidenceId,
        occurredAt: occurredAt.toISOString(),
        originalDueAt,
        recoveryKey,
        accountableRole: 'duty' as const,
        due: Date.parse(originalDueAt) <= at.getTime(),
      };
    });
    return { urgent, callbacks: await callbackFacts(scope) };
  });
}

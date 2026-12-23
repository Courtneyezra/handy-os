import { liveJobsOf, type InboundDeps } from '@handy-os/comms';
import type { ModelClient } from '@handy-os/agents';
import { isUuid, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { listOpenExceptions, openCaseFilesOf, turnWords } from '@handy-os/desk';
import type { PlanMoney } from '@handy-os/money';
import { kindsGetAVisit, nightMakeSafePlan, openNightMakeSafe } from '@handy-os/orchestration';
import { can, liveTenanciesOf, loadPrincipal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { classifyBurst, openCasesOf, prefilterTurn } from './case-routing';
import { readUrgentDuties, URGENT_QUALIFIED, URGENT_VISIT_LINKED } from './r15-incumbent-custody';

const { exceptions, turns } = schema;
const intakeActor = systemActor('r15_offline_intake');
const nightActor = systemActor('r15_offline_night_plan');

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
      type: URGENT_QUALIFIED,
      subjectId: turnId,
      actor: intakeActor,
      idempotencyKey: `${URGENT_QUALIFIED}:${turnId}`,
      occurredAt: at,
      payload: {
        propertyId: tenancy.propertyId,
        accountableRole: 'duty',
        originalDueAt: input.originalDueAt.toISOString(),
        recoveryKey: input.recoveryKey,
      },
    });
  };
}

export function qualifyIncumbentNightReport(input: {
  client: ModelClient;
  originalDueAt: Date;
  recovery?: { key: string; dueAt: Date; sourceRevision: number };
  verificationRules?: 'no-visit-v1';
}): NonNullable<InboundDeps['recordQualification']> {
  return async (scope, { turnId, partyId, at }) => {
    if (!(input.originalDueAt.getTime() >= at.getTime())) return;
    const principal = await loadPrincipal(scope, partyId);
    if (!principal || !can(principal, 'issues.report')) return;
    const [home, ...otherHomes] = await liveTenanciesOf(scope, partyId);
    if (!home || otherHomes.length || (await prefilterTurn(scope, turnId))) return;
    const [turn] = await scope.tx
      .select()
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (turn?.channel !== 'whatsapp' || turn.direction !== 'inbound') return;
    const route = await classifyBurst(
      scope,
      {
        channel: turn.channel,
        text: turnWords(turn),
        mediaCount: Array.isArray(turn.media) ? turn.media.length : 0,
        contact: { kind: 'customer', known: true },
        openCases: await openCasesOf(
          scope,
          await openCaseFilesOf(scope, partyId, true),
          await liveJobsOf(scope, partyId),
        ),
        at,
      },
      turnId,
      { client: input.client },
      at,
    );
    if (route.prefiltered || !route.danger || !kindsGetAVisit([route.danger])) return;
    const plan = await nightMakeSafePlan(
      scope,
      {
        customerPartyId: home.landlordPartyId,
        propertyId: home.propertyId,
      },
      at,
    );
    if (!plan) return;
    await appendEvent(scope, {
      type: URGENT_QUALIFIED,
      subjectId: turnId,
      actor: intakeActor,
      idempotencyKey: `${URGENT_QUALIFIED}:${turnId}`,
      occurredAt: at,
      payload: {
        propertyId: home.propertyId,
        accountableRole: 'duty',
        originalDueAt: input.originalDueAt.toISOString(),
        nightPlan: { planId: plan.plan.id, danger: route.danger },
        recoveryKey: input.recovery?.key,
        recovery: input.recovery && {
          dueAt: input.recovery.dueAt.toISOString(),
          sourceRevision: input.recovery.sourceRevision,
        },
        verificationRules: input.verificationRules,
      },
    });
  };
}

export function tryIncumbentNightCover(money: PlanMoney, jobId: string, at: Date) {
  return openNightMakeSafe(
    money,
    {
      jobId,
      onVisitOpened: async (scope, visit, now) => {
        for (const duty of await readUrgentDuties(scope, now, undefined, visit.jobId)) {
          if (duty.propertyId !== visit.propertyId || duty.disposition) continue;
          await appendEvent(scope, {
            type: URGENT_VISIT_LINKED,
            subjectId: duty.reportId,
            actor: nightActor,
            idempotencyKey: `${URGENT_VISIT_LINKED}:${duty.reportId}:${visit.id}`,
            occurredAt: now,
            jobId: visit.jobId,
            payload: { qualificationId: duty.evidenceId, visitId: visit.id },
          });
        }
      },
      onNoCover: async (scope, repairId, now) => {
        for (const duty of await readUrgentDuties(scope, now, undefined, repairId)) {
          if (duty.repairId !== repairId || duty.disposition || duty.noCoverAt !== null) continue;
          await appendEvent(scope, {
            type: 'turn.urgent_no_eligible_worker',
            subjectId: duty.reportId,
            actor: nightActor,
            idempotencyKey: `turn.urgent_no_eligible_worker:${duty.reportId}`,
            occurredAt: now,
            jobId: repairId,
            payload: { qualificationId: duty.evidenceId },
          });
        }
      },
    },
    at,
  );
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
    const urgent = await readUrgentDuties(scope, at);
    return { urgent, callbacks: await callbackFacts(scope) };
  });
}

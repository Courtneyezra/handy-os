import { EVENT_REGISTRY, isUuid, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { can, liveTenanciesOf, loadPrincipal, type Principal } from '@handy-os/identity';
import { and, asc, eq } from 'drizzle-orm';
import { lockUrgentReport, URGENT_QUALIFIED, URGENT_VISIT_LINKED } from './r15-incumbent-custody';
import { queueStandingPrimary } from './r15-incumbent-standing-alert';

const { conversations, events, jobs, nightVisits, turns } = schema;
const nightOwner = systemActor('night_visit');

type SourceAccess = { db: Database; principal: Principal; at: Date };
type SourceIdentity = { businessId: string; reportId: string; visitId: string };
export type StandingSource = SourceIdentity & {
  reportEventId: string;
  visitRevisionEventId: string;
  sourceRevision: number;
  occurredAt: string;
  originalDueAt: string;
  recoveryDueAt: string;
  recoveryKey: string;
};

export type StandingClose = SourceIdentity & {
  qualificationId: string;
  sourceRevision: number;
  occurredAt: string;
};

async function withSource<T>(
  { db, principal, at }: SourceAccess,
  input: SourceIdentity,
  run: (scope: BusinessScope) => Promise<T>,
) {
  if (input.businessId !== principal.businessId) return 'forbidden' as const;
  if (!isUuid(input.reportId) || !isUuid(input.visitId) || !Number.isFinite(at.getTime()))
    return 'invalid_source' as const;
  return withBusiness(db, principal, async (scope) => {
    const current = await loadPrincipal(scope, principal.partyId);
    if (!current || !can(current, 'desk.view_all') || !can(current, 'approvals.decide'))
      return 'forbidden' as const;
    await lockUrgentReport(scope, input.reportId);
    return run(scope);
  });
}

async function qualification(scope: BusinessScope, reportId: string) {
  const [event] = await scope.tx
    .select({ id: events.id, actor: events.actor, payload: events.payload, occurredAt: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, reportId),
        eq(events.type, URGENT_QUALIFIED),
      ),
    );
  return event && { ...event, payload: EVENT_REGISTRY[URGENT_QUALIFIED].payload.parse(event.payload) };
}

/** A revision is the one-based position in this visit's append-only owner stream, not the global sequence. */
async function visitHistory(scope: BusinessScope, visitId: string) {
  return scope.tx
    .select({ id: events.id, actor: events.actor, type: events.type, occurredAt: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'night_visits'),
        eq(events.subjectId, visitId),
      ),
    )
    .orderBy(asc(events.seq));
}

/** Offline candidate only. An existing visit can support custody but never authorises a new visit or charge. */
export function recordStandingSource(access: SourceAccess, input: StandingSource) {
  return withSource(access, input, async (scope) => {
    const occurred = Date.parse(input.occurredAt);
    const repairDue = Date.parse(input.originalDueAt);
    const recoveryDue = Date.parse(input.recoveryDueAt);
    if (
      !isUuid(input.reportEventId) ||
      !isUuid(input.visitRevisionEventId) ||
      !Number.isSafeInteger(input.sourceRevision) ||
      input.sourceRevision < 1 ||
      !input.recoveryKey.trim() ||
      !(occurred <= access.at.getTime() && occurred < recoveryDue && recoveryDue <= repairDue) ||
      !Number.isFinite(repairDue)
    )
      return 'invalid_source' as const;

    const actor = partyActor(access.principal.partyId);
    const originalDueAt = new Date(repairDue).toISOString();
    const dueAt = new Date(recoveryDue).toISOString();
    const earlier = await qualification(scope, input.reportId);
    if (earlier) {
      const { standingVisitSource, recovery, recoveryKey } = earlier.payload;
      if (
        earlier.actor === actor &&
        earlier.occurredAt.getTime() === occurred &&
        earlier.payload.originalDueAt === originalDueAt &&
        recoveryKey === input.recoveryKey &&
        recovery?.dueAt === dueAt &&
        recovery.sourceRevision === input.sourceRevision &&
        standingVisitSource?.visitId === input.visitId &&
        standingVisitSource.visitRevisionEventId === input.visitRevisionEventId &&
        standingVisitSource.reportEventId === input.reportEventId
      )
        return { outcome: 'already_recorded' as const, qualificationId: earlier.id };
      return 'source_conflict' as const;
    }

    const [bound] = await scope.tx
      .select({
        tenantId: conversations.partyId,
        conversationId: conversations.id,
        repairId: jobs.id,
        propertyId: jobs.propertyId,
        visit: nightVisits,
      })
      .from(turns)
      .innerJoin(
        conversations,
        and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.businessId, turns.businessId),
          eq(jobs.id, turns.jobId),
          eq(jobs.tenantPartyId, conversations.partyId),
        ),
      )
      .innerJoin(
        nightVisits,
        and(eq(nightVisits.businessId, jobs.businessId), eq(nightVisits.jobId, jobs.id)),
      )
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.id, input.reportId),
          eq(turns.direction, 'inbound'),
          eq(nightVisits.id, input.visitId),
        ),
      )
      .for('update', { of: nightVisits });
    if (!bound?.propertyId || bound.visit.propertyId !== bound.propertyId) return 'unbound_visit' as const;
    const reporter = await loadPrincipal(scope, bound.tenantId);
    if (!reporter || !can(reporter, 'issues.report')) return 'unbound_report' as const;
    if (!(await liveTenanciesOf(scope, bound.tenantId)).some((home) => home.propertyId === bound.propertyId))
      return 'unbound_report' as const;
    const [report] = await scope.tx
      .select({ actor: events.actor, occurredAt: events.occurredAt, payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, input.reportId),
          eq(events.id, input.reportEventId),
          eq(events.type, 'turn.recorded'),
        ),
      );
    if (
      !report ||
      report.actor !== partyActor(bound.tenantId) ||
      report.occurredAt.getTime() > occurred ||
      EVENT_REGISTRY['turn.recorded'].payload.parse(report.payload).conversationId !== bound.conversationId
    )
      return 'unbound_report' as const;

    const history = await visitHistory(scope, input.visitId);
    const current = history.at(-1);
    if (
      history[0]?.type !== 'night_visit.opened' ||
      history[0].actor !== nightOwner ||
      history.length !== input.sourceRevision ||
      current?.id !== input.visitRevisionEventId ||
      current.occurredAt.getTime() > occurred
    )
      return 'stale_visit_revision' as const;
    if (
      current.actor !== nightOwner ||
      (current.type !== 'night_visit.offered' && current.type !== 'night_visit.with_ben') ||
      (bound.visit.status !== 'offered' && bound.visit.status !== 'with_ben') ||
      !(bound.visit.offerExpiresAt && bound.visit.offerExpiresAt > access.at) ||
      bound.visit.checkoutId
    )
      return 'visit_not_standing' as const;

    const evidence = await appendEvent(scope, {
      type: URGENT_QUALIFIED,
      actor,
      subjectId: input.reportId,
      jobId: bound.repairId,
      idempotencyKey: `${URGENT_QUALIFIED}:${input.reportId}`,
      occurredAt: new Date(occurred),
      payload: {
        propertyId: bound.propertyId,
        accountableRole: 'duty',
        originalDueAt,
        recoveryKey: input.recoveryKey,
        recovery: { sourceRevision: input.sourceRevision, dueAt },
        standingVisitSource: {
          visitId: input.visitId,
          visitRevisionEventId: input.visitRevisionEventId,
          reportEventId: input.reportEventId,
        },
      },
    });
    await appendEvent(scope, {
      type: URGENT_VISIT_LINKED,
      actor,
      subjectId: input.reportId,
      jobId: bound.repairId,
      idempotencyKey: `${URGENT_VISIT_LINKED}:${input.reportId}:${input.visitId}`,
      occurredAt: new Date(occurred),
      payload: { qualificationId: evidence.id, visitId: input.visitId },
    });
    return { outcome: 'recorded' as const, qualificationId: evidence.id };
  });
}

/** This wake runs after the source commits. The owner scan can recreate its queue row if it never runs. */
export function emitStandingWake(access: SourceAccess, input: SourceIdentity & { qualificationId: string }) {
  return withSource(access, input, async (scope) => {
    const source = await qualification(scope, input.reportId);
    if (
      source?.id !== input.qualificationId ||
      source.actor !== partyActor(access.principal.partyId) ||
      source.payload.standingVisitSource?.visitId !== input.visitId ||
      source.occurredAt > access.at
    )
      return 'unverified_source' as const;
    return queueStandingPrimary(scope, { reportId: input.reportId, qualificationId: source.id }, access.at);
  });
}

/** A close delivery can be rejected as stale. Only native qualified field evidence can resolve custody. */
export function receiveStandingClose(access: SourceAccess, input: StandingClose) {
  return withSource(access, input, async (scope) => {
    const source = await qualification(scope, input.reportId);
    if (
      !source?.payload.recovery ||
      source.payload.standingVisitSource?.visitId !== input.visitId ||
      source.id !== input.qualificationId ||
      source.actor !== partyActor(access.principal.partyId)
    )
      return 'unverified_source' as const;
    const occurred = Date.parse(input.occurredAt);
    if (
      !Number.isSafeInteger(input.sourceRevision) ||
      input.sourceRevision < 1 ||
      !(occurred <= access.at.getTime()) ||
      source.occurredAt > access.at
    )
      return 'invalid_source' as const;
    const current = source.payload.recovery.sourceRevision;
    if (input.sourceRevision < current && occurred <= source.occurredAt.getTime()) return 'stale' as const;
    return 'unsupported_close' as const;
  });
}

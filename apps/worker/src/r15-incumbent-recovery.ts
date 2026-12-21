import { EVENT_REGISTRY, isUuid, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, withBusiness } from '@handy-os/db';
import type { BusinessContext, BusinessScope, Database } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import {
  BACKUP_CLAIMED as claimed,
  BACKUP_PREPARED as prepared,
  lockUrgentReport,
  readUrgentDuties,
} from './r15-incumbent-custody';
import { queueStandingPrimary, recordStandingAlertAcceptance } from './r15-incumbent-standing-alert';

const qualified = 'turn.urgent_report_qualified';
const recovered = 'turn.urgent_owner_recovered';
const acknowledged = 'turn.urgent_recovery_acknowledged';
const recoveryTypes = [qualified, recovered, prepared, claimed] as const;
const { events } = schema;
const observerActor = systemActor('r15_offline_observer');

type Access = {
  db: Database;
  business: BusinessContext;
  readerId: string;
  reportId: string;
  at: Date;
};

async function scoped<T>(access: Access, run: (scope: BusinessScope) => Promise<T>) {
  return withBusiness(access.db, access.business, async (scope) => {
    const principal = await loadPrincipal(scope, access.readerId);
    if (!principal || !can(principal, 'desk.view_all') || !isUuid(access.reportId)) return null;
    return run(scope);
  });
}

async function recoveryRows(scope: BusinessScope, { reportId, at }: Access) {
  return scope.tx
    .select({
      id: events.id,
      type: events.type,
      key: events.idempotencyKey,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, reportId),
        inArray(events.type, [...recoveryTypes]),
        lte(events.occurredAt, at),
      ),
    )
    .orderBy(asc(events.seq));
}

export function readRecoveryRows(access: Access) {
  return scoped(access, (scope) => recoveryRows(scope, access));
}

export async function recoverOwnerWake(access: Access, key: string) {
  try {
    return await scoped(access, async (scope) => {
      await lockUrgentReport(scope, access.reportId);
      const rows = await recoveryRows(scope, access);
      const source = rows.find((row) => row.type === qualified);
      if (!source) return null;
      const { recoveryKey, standingVisitSource } = EVENT_REGISTRY[qualified].payload.parse(source.payload);
      if (recoveryKey !== key) return null;
      if (rows.some((row) => row.type === recovered)) return 'already_recovered';
      if (standingVisitSource) {
        if (!(await openDuty(scope, access))) return null;
        const { enqueued } = await queueStandingPrimary(
          scope,
          {
            reportId: access.reportId,
            qualificationId: source.id,
          },
          access.at,
        );
        if (!enqueued) return 'wake_present';
      }
      await appendEvent(scope, {
        type: recovered,
        subjectId: access.reportId,
        actor: observerActor,
        idempotencyKey: `${recovered}:${access.reportId}:${key}`,
        payload: { key },
        occurredAt: access.at,
      });
      return 'recovered';
    });
  } catch (error) {
    if (error instanceof DuplicateEventError && error.type === recovered) return 'already_recovered';
    throw error;
  }
}

type BackupRoute = { key: string; destination: string; backupPartyId?: string; recheckAt: Date };

async function canReceive(scope: BusinessScope, partyId: string) {
  const backup = await loadPrincipal(scope, partyId);
  return backup && can(backup, 'desk.view_all') && can(backup, 'approvals.decide');
}

async function openDuty(scope: BusinessScope, access: Access) {
  const [duty] = await readUrgentDuties(scope, access.at, access.reportId);
  return duty && !duty.disposition && !duty.currentHolder;
}

function stepKey(type: typeof prepared | typeof claimed, reportId: string, step: number) {
  return `${type}:${reportId}${step === 1 ? '' : `:${step}`}`;
}

/** Offline candidate only. The first proposed route is supplied by the isolated operator setup. */
export async function prepareBackup(access: Access, input?: BackupRoute) {
  try {
    return await scoped(access, async (scope) => {
      await lockUrgentReport(scope, access.reportId);
      const rows = await recoveryRows(scope, access);
      const source = rows.find((row) => row.type === qualified);
      if (!source) return null;
      const { originalDueAt, recovery } = EVENT_REGISTRY[qualified].payload.parse(source.payload);
      const firstDue = Date.parse(recovery?.dueAt ?? originalDueAt);
      const intents = rows.filter((row) => row.type === prepared);
      if (access.at.getTime() < firstDue || intents.length >= 2 || !(await openDuty(scope, access)))
        return null;
      let route = input;
      if (intents[0]) {
        if (!recovery) return null;
        const first = EVENT_REGISTRY[prepared].payload.parse(intents[0].payload);
        const secondDue = Date.parse(first.recheckAt);
        if (access.at.getTime() < secondDue) return null;
        // A new step follows the original cadence, never a retry of the first claim or a deadline moved by restart.
        route = { ...first, key: `${first.key}:2`, recheckAt: new Date(secondDue + (secondDue - firstDue)) };
      }
      if (!route || (recovery && (!route.backupPartyId || !(await canReceive(scope, route.backupPartyId)))))
        return null;
      if (!(route.recheckAt.getTime() > firstDue)) return null;
      await appendEvent(scope, {
        type: prepared,
        subjectId: access.reportId,
        actor: observerActor,
        idempotencyKey: stepKey(prepared, access.reportId, intents.length + 1),
        payload: { ...route, recheckAt: route.recheckAt.toISOString() },
        occurredAt: access.at,
      });
      return route.key;
    });
  } catch (error) {
    if (error instanceof DuplicateEventError && error.type === prepared) return null;
    throw error;
  }
}

/** The prepared attempt stays discoverable independently of the observer's next check time. */
export async function claimPreparedBackup(access: Access) {
  try {
    return await scoped(access, async (scope) => {
      await lockUrgentReport(scope, access.reportId);
      const rows = await recoveryRows(scope, access);
      const intents = rows.filter((row) => row.type === prepared);
      const intent = intents.at(-1);
      if (!intent || !(await openDuty(scope, access))) return null;
      const { key, destination, backupPartyId, recheckAt } = EVENT_REGISTRY[prepared].payload.parse(
        intent.payload,
      );
      if (backupPartyId && !(await canReceive(scope, backupPartyId))) return null;
      // Once the first window has closed, only the separately keyed escalation may be sent.
      if (backupPartyId && intents.length === 1 && access.at.getTime() >= Date.parse(recheckAt)) return null;
      if (
        rows.some(
          (row) => row.type === claimed && EVENT_REGISTRY[claimed].payload.parse(row.payload).key === key,
        )
      )
        return null;
      // A claim surviving process loss is ambiguous. It must not be sent again without reconciliation.
      const event = await appendEvent(scope, {
        type: claimed,
        subjectId: access.reportId,
        actor: observerActor,
        idempotencyKey: stepKey(claimed, access.reportId, intents.length),
        payload: { key },
        occurredAt: access.at,
      });
      return { key, destination, claimId: event.id };
    });
  } catch (error) {
    if (error instanceof DuplicateEventError && error.type === claimed) return null;
    throw error;
  }
}

export async function dispatchPreparedBackup<T>(
  access: Access,
  transport: (request: { key: string; destination: string }) => Promise<T>,
) {
  const claim = await claimPreparedBackup(access);
  if (!claim) return null;
  const receipt = await transport({ key: claim.key, destination: claim.destination });
  return { ...claim, receipt };
}

export async function dispatchStandingBackup(
  access: Access,
  transport: (request: { key: string; destination: string }) => Promise<{ id: string }>,
) {
  const source = (await readRecoveryRows(access))?.find((row) => row.type === qualified);
  if (!source || !EVENT_REGISTRY[qualified].payload.parse(source.payload).standingVisitSource) return null;
  const attempt = await dispatchPreparedBackup(access, transport);
  if (!attempt) return null;
  await withBusiness(access.db, access.business, (scope) =>
    recordStandingAlertAcceptance(
      scope,
      {
        reportId: access.reportId,
        lane: 'backup',
        attemptId: attempt.claimId,
        receiptId: attempt.receipt.id,
      },
      access.at,
    ),
  );
  return attempt;
}

export async function acknowledgeRecovery(
  access: Access,
  input: { expectedRevision: number; claimId: string },
) {
  return scoped(access, async (scope) => {
    await lockUrgentReport(scope, access.reportId);
    if (!(await canReceive(scope, access.readerId))) return 'forbidden';
    const rows = await recoveryRows(scope, access);
    const source = rows.find((row) => row.type === qualified);
    if (!source || !rows.some((row) => row.type === claimed)) return 'no_handoff';
    const claim = rows.find((row) => row.type === claimed && row.id === input.claimId);
    const { recovery } = EVENT_REGISTRY[qualified].payload.parse(source.payload);
    if (!claim || recovery?.sourceRevision !== input.expectedRevision) return 'stale';
    const { key } = EVENT_REGISTRY[claimed].payload.parse(claim.payload);
    const intent = rows.find(
      (row) => row.type === prepared && EVENT_REGISTRY[prepared].payload.parse(row.payload).key === key,
    );
    if (!intent || EVENT_REGISTRY[prepared].payload.parse(intent.payload).backupPartyId !== access.readerId)
      return 'forbidden';
    const [duty] = await readUrgentDuties(scope, access.at, access.reportId);
    if (!duty || duty.disposition) return 'stale';
    if (duty.recoveryAck?.holderId === access.readerId) return 'already_accepted';
    if (duty.currentHolder) return 'stale';
    await appendEvent(scope, {
      type: acknowledged,
      actor: partyActor(access.readerId),
      subjectId: access.reportId,
      idempotencyKey: `${acknowledged}:${access.reportId}`,
      occurredAt: access.at,
      payload: { qualificationId: source.id, holderId: access.readerId, claimId: claim.id },
    });
    return 'accepted';
  });
}

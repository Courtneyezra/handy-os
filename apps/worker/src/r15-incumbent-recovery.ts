import { EVENT_REGISTRY, systemActor } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, withBusiness } from '@handy-os/db';
import type { BusinessContext, BusinessScope, Database } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, eq, inArray } from 'drizzle-orm';

const qualified = 'turn.urgent_report_qualified';
const recovered = 'turn.urgent_owner_recovered';
const prepared = 'turn.urgent_backup_prepared';
const claimed = 'turn.urgent_backup_claimed';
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
    if (!principal || !can(principal, 'desk.view_all')) return null;
    return run(scope);
  });
}

async function recoveryRows(scope: BusinessScope, reportId: string) {
  return scope.tx
    .select({ id: events.id, type: events.type, key: events.idempotencyKey, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, reportId),
        inArray(events.type, [...recoveryTypes]),
      ),
    );
}

export function readRecoveryRows(access: Access) {
  return scoped(access, (scope) => recoveryRows(scope, access.reportId));
}

export async function recoverOwnerWake(access: Access, key: string) {
  try {
    return await scoped(access, async (scope) => {
      const rows = await recoveryRows(scope, access.reportId);
      const source = rows.find((row) => row.type === qualified);
      if (!source || EVENT_REGISTRY[qualified].payload.parse(source.payload).recoveryKey !== key) return null;
      if (rows.some((row) => row.type === recovered)) return 'already_recovered';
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

/** Offline candidate only. Fixture grants and the inert transport live at the test boundary. */
export async function prepareBackup(
  access: Access,
  input: { key: string; destination: string; recheckAt: Date },
) {
  try {
    return await scoped(access, async (scope) => {
      const rows = await recoveryRows(scope, access.reportId);
      const source = rows.find((row) => row.type === qualified);
      if (!source) return null;
      const { originalDueAt } = EVENT_REGISTRY[qualified].payload.parse(source.payload);
      if (access.at.getTime() < Date.parse(originalDueAt)) return null;
      if (rows.some((row) => row.type === prepared)) return null;
      await appendEvent(scope, {
        type: prepared,
        subjectId: access.reportId,
        actor: observerActor,
        idempotencyKey: `${prepared}:${access.reportId}`,
        payload: { key: input.key, destination: input.destination, recheckAt: input.recheckAt.toISOString() },
        occurredAt: access.at,
      });
      return input.key;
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
      const rows = await recoveryRows(scope, access.reportId);
      const intent = rows.find((row) => row.type === prepared);
      if (!intent || rows.some((row) => row.type === claimed)) return null;
      const { key, destination } = EVENT_REGISTRY[prepared].payload.parse(intent.payload);
      // A claim surviving process loss is ambiguous. It must not be sent again without reconciliation.
      await appendEvent(scope, {
        type: claimed,
        subjectId: access.reportId,
        actor: observerActor,
        idempotencyKey: `${claimed}:${access.reportId}`,
        payload: { key },
        occurredAt: access.at,
      });
      return { key, destination };
    });
  } catch (error) {
    if (error instanceof DuplicateEventError && error.type === claimed) return null;
    throw error;
  }
}

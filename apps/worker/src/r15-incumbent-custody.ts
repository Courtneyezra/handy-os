import { EVENT_REGISTRY, isUuid, partyActor } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, withBusiness } from '@handy-os/db';
import type { BusinessContext, BusinessScope, Database } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, asc, eq, inArray } from 'drizzle-orm';

export const URGENT_QUALIFIED = 'turn.urgent_report_qualified';
const ACCEPTED = 'turn.urgent_custody_accepted';
const { events } = schema;

type Acceptance = 'primary' | 'backup';

export async function readUrgentDuties(scope: BusinessScope, at: Date, reportId?: string) {
  const rows = await scope.tx
    .select({
      reportId: events.subjectId,
      evidenceId: events.id,
      occurredAt: events.occurredAt,
      type: events.type,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, [URGENT_QUALIFIED, ACCEPTED]),
        reportId === undefined ? undefined : eq(events.subjectId, reportId),
      ),
    )
    .orderBy(asc(events.seq));
  const accepted = new Map(
    rows
      .filter((row) => row.type === ACCEPTED)
      .map((row) => [
        row.reportId,
        { ...row, acceptance: EVENT_REGISTRY[ACCEPTED].payload.parse(row.payload) },
      ]),
  );
  return rows
    .filter((row) => row.type === URGENT_QUALIFIED)
    .map((row) => {
      const { propertyId, originalDueAt, recoveryKey, accountableRole } = EVENT_REGISTRY[
        URGENT_QUALIFIED
      ].payload.parse(row.payload);
      const ack = accepted.get(row.reportId);
      const humanAck =
        ack?.acceptance.qualificationId === row.evidenceId
          ? {
              partyId: ack.acceptance.holderId,
              mode: ack.acceptance.mode,
              at: ack.occurredAt.toISOString(),
              evidenceId: ack.evidenceId,
            }
          : null;
      const due = Date.parse(originalDueAt) <= at.getTime();
      return {
        incidentId: row.reportId,
        reportId: row.reportId,
        propertyId,
        evidenceId: row.evidenceId,
        occurredAt: row.occurredAt.toISOString(),
        originalDueAt,
        recoveryKey,
        accountableRole,
        due,
        status: humanAck ? ('acknowledged' as const) : ('unacknowledged' as const),
        currentHolder: humanAck?.partyId ?? null,
        humanAck,
        disposition: null,
        lastConfirmedAt: humanAck?.at ?? row.occurredAt.toISOString(),
        nextDueAt: humanAck ? null : originalDueAt,
        nextAction: humanAck
          ? ('verify_outcome' as const)
          : due
            ? ('accept_backup' as const)
            : ('accept_primary' as const),
      };
    });
}

type AcceptanceResult = 'accepted' | 'already_accepted' | 'held' | 'stale' | 'not_found' | 'forbidden';

export async function acceptIncumbentDuty(
  db: Database,
  business: BusinessContext,
  operatorId: string,
  input: { reportId: string; qualificationId: string; mode: Acceptance },
  at: Date,
): Promise<AcceptanceResult> {
  const accept = (write: boolean) =>
    withBusiness(db, business, async (scope): Promise<AcceptanceResult> => {
      const principal = await loadPrincipal(scope, operatorId);
      if (!principal || !can(principal, 'desk.view_all') || !can(principal, 'approvals.decide'))
        return 'forbidden';
      if (!isUuid(input.reportId)) return 'not_found';
      const [duty] = await readUrgentDuties(scope, at, input.reportId);
      if (!duty) return 'not_found';
      if (duty.evidenceId !== input.qualificationId) return 'stale';
      if (duty.humanAck) {
        return duty.humanAck.partyId === operatorId && duty.humanAck.mode === input.mode
          ? 'already_accepted'
          : 'held';
      }
      if (
        !write ||
        !(at.getTime() >= Date.parse(duty.occurredAt)) ||
        duty.nextAction !== `accept_${input.mode}`
      )
        return 'stale';
      await appendEvent(scope, {
        type: ACCEPTED,
        subjectId: duty.reportId,
        actor: partyActor(operatorId),
        idempotencyKey: `${ACCEPTED}:${duty.reportId}`,
        occurredAt: at,
        payload: { qualificationId: duty.evidenceId, holderId: operatorId, mode: input.mode },
      });
      return 'accepted';
    });
  try {
    return await accept(true);
  } catch (error) {
    // The event's unique key chooses one winner even when two current sessions read an open duty.
    if (error instanceof DuplicateEventError && error.type === ACCEPTED) return accept(false);
    throw error;
  }
}

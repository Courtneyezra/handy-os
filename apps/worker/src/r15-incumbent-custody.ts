import { EVENT_REGISTRY, isUuid, partyActor } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, withBusiness } from '@handy-os/db';
import type { BusinessContext, BusinessScope, Database } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';

export const URGENT_QUALIFIED = 'turn.urgent_report_qualified';
const ACCEPTED = 'turn.urgent_custody_accepted';
export const URGENT_VISIT_LINKED = 'turn.urgent_visit_linked';
const NO_COVER = 'turn.urgent_no_eligible_worker';
const RECOVERY_ACK = 'turn.urgent_recovery_acknowledged';
export const BACKUP_PREPARED = 'turn.urgent_backup_prepared';
export const BACKUP_CLAIMED = 'turn.urgent_backup_claimed';
export const VERIFICATION_CHECKED = 'turn.urgent_verification_checked';
export const VERIFICATION_TAKEN_OVER = 'turn.urgent_verification_taken_over';
export const CORROBORATION_LINKED = 'turn.urgent_corroboration_linked';
// The chosen no-visit rules: the first check is due ten minutes after acceptance, then every ten
// minutes from that start. A late check does not move the cadence.
export const VERIFICATION_INTERVAL_MS = 10 * 60_000;
const { events, conversations, jobs, nightVisits, turns } = schema;
const SAFE = 'night_visit.made_safe';
const FIELD_ACCEPTED = 'night_visit.accepted';
const FIELD_REACHED = 'night_visit.reached';

type Acceptance = 'primary' | 'backup';

export async function lockUrgentReport(scope: BusinessScope, reportId: string) {
  await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, reportId)))
    .for('update');
}

export async function readUrgentDuties(scope: BusinessScope, at: Date, reportId?: string, repairId?: string) {
  const rows = await scope.tx
    .select({
      reportId: events.subjectId,
      evidenceId: events.id,
      occurredAt: events.occurredAt,
      type: events.type,
      payload: events.payload,
      repairId: jobs.id,
      repairProperty: jobs.propertyId,
      repairStage: jobs.stage,
      visitId: nightVisits.id,
      visitState: nightVisits.status,
      visitPlan: nightVisits.planId,
    })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .leftJoin(
      jobs,
      and(
        eq(jobs.businessId, turns.businessId),
        eq(jobs.id, turns.jobId),
        eq(jobs.tenantPartyId, conversations.partyId),
      ),
    )
    .leftJoin(nightVisits, and(eq(nightVisits.businessId, jobs.businessId), eq(nightVisits.jobId, jobs.id)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        lte(events.occurredAt, at),
        inArray(events.type, [
          URGENT_QUALIFIED,
          URGENT_VISIT_LINKED,
          ACCEPTED,
          NO_COVER,
          RECOVERY_ACK,
          BACKUP_PREPARED,
          BACKUP_CLAIMED,
          VERIFICATION_CHECKED,
          VERIFICATION_TAKEN_OVER,
        ]),
        reportId === undefined ? undefined : eq(events.subjectId, reportId),
        repairId === undefined ? undefined : eq(jobs.id, repairId),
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
  const visits = [...new Set(rows.flatMap((row) => (row.visitId ? [row.visitId] : [])))];
  const fieldEvents = visits.length
    ? await scope.tx
        .select({
          visitId: events.subjectId,
          evidenceId: events.id,
          occurredAt: events.occurredAt,
          jobId: events.jobId,
          actor: events.actor,
          type: events.type,
          payload: events.payload,
        })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.type, [FIELD_ACCEPTED, FIELD_REACHED, SAFE]),
            lte(events.occurredAt, at),
            inArray(events.subjectId, visits),
          ),
        )
    : [];
  return rows
    .filter((row) => row.type === URGENT_QUALIFIED)
    .map((row) => {
      const {
        propertyId,
        originalDueAt,
        nightPlan,
        standingVisitSource,
        recoveryKey,
        recovery,
        verificationRules,
        accountableRole,
      } = EVENT_REGISTRY[URGENT_QUALIFIED].payload.parse(row.payload);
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
      const repairId = row.repairProperty === propertyId ? row.repairId : null;
      const linked = rows.some((event) => {
        if (event.reportId !== row.reportId || event.type !== URGENT_VISIT_LINKED) return false;
        const link = EVENT_REGISTRY[URGENT_VISIT_LINKED].payload.parse(event.payload);
        return link.visitId === row.visitId && link.qualificationId === row.evidenceId;
      });
      const visitMatches = standingVisitSource
        ? linked && standingVisitSource.visitId === row.visitId
        : !nightPlan || (row.visitPlan === nightPlan.planId && linked);
      const visitId = repairId && visitMatches ? row.visitId : null;
      const visitState = visitId ? row.visitState : null;
      const noCover = rows.find(
        (event) =>
          event.reportId === row.reportId &&
          event.type === NO_COVER &&
          EVENT_REGISTRY[NO_COVER].payload.parse(event.payload).qualificationId === row.evidenceId,
      );
      const proposals = rows
        .filter((event) => event.reportId === row.reportId && event.type === BACKUP_PREPARED)
        .map((event) => EVENT_REGISTRY[BACKUP_PREPARED].payload.parse(event.payload));
      const proposal = proposals.at(-1);
      const recoveryClaim =
        proposal &&
        rows.find(
          (event) =>
            event.reportId === row.reportId &&
            event.type === BACKUP_CLAIMED &&
            EVENT_REGISTRY[BACKUP_CLAIMED].payload.parse(event.payload).key === proposal.key,
        );
      const recoveryAckRow = rows.find(
        (event) =>
          event.reportId === row.reportId &&
          event.type === RECOVERY_ACK &&
          EVENT_REGISTRY[RECOVERY_ACK].payload.parse(event.payload).qualificationId === row.evidenceId,
      );
      const recoveryAck = recoveryAckRow
        ? {
            ...EVENT_REGISTRY[RECOVERY_ACK].payload.parse(recoveryAckRow.payload),
            at: recoveryAckRow.occurredAt.toISOString(),
            evidenceId: recoveryAckRow.evidenceId,
          }
        : null;
      const field = repairId
        ? fieldEvents.filter(
            (result) =>
              result.visitId === visitId && result.jobId === repairId && result.occurredAt >= row.occurredAt,
          )
        : [];
      const validVisit = visitState !== 'off' && visitState !== null;
      const acceptedVisit = validVisit && field.find((result) => result.type === FIELD_ACCEPTED);
      const fieldAck = acceptedVisit
        ? {
            holderId: EVENT_REGISTRY[FIELD_ACCEPTED].payload.parse(acceptedVisit.payload).partyId,
            at: acceptedVisit.occurredAt.toISOString(),
            evidenceId: acceptedVisit.evidenceId,
          }
        : null;
      const outcome = visitState === 'safe' && field.find((result) => result.type === SAFE);
      const disposition = outcome
        ? {
            kind: 'made_safe' as const,
            at: outcome.occurredAt.toISOString(),
            evidenceId: outcome.evidenceId,
            actor: outcome.actor,
          }
        : null;
      const noCoverAt = noCover?.occurredAt.toISOString() ?? null;
      const thisDuty = (event: (typeof rows)[number], type: string) =>
        event.reportId === row.reportId && event.type === type;
      const checks = rows.flatMap((event) => {
        if (!thisDuty(event, VERIFICATION_CHECKED)) return [];
        const check = EVENT_REGISTRY[VERIFICATION_CHECKED].payload.parse(event.payload);
        return check.qualificationId === row.evidenceId
          ? [{ ...check, at: event.occurredAt.toISOString(), evidenceId: event.evidenceId }]
          : [];
      });
      const takeovers = rows.flatMap((event) => {
        if (!thisDuty(event, VERIFICATION_TAKEN_OVER)) return [];
        const takeover = EVENT_REGISTRY[VERIFICATION_TAKEN_OVER].payload.parse(event.payload);
        return takeover.qualificationId === row.evidenceId
          ? [{ ...takeover, at: event.occurredAt.toISOString() }]
          : [];
      });
      const lastConfirmedAt = [
        row.occurredAt.toISOString(),
        noCoverAt,
        humanAck?.at,
        recoveryAck?.at,
        ...takeovers.map((takeover) => takeover.at),
        ...field.map((event) => event.occurredAt.toISOString()),
      ]
        .filter((v): v is string => !!v)
        .sort()
        .at(-1)!;
      // An escalation names a backup; only that backup's own takeover moves the duty to them.
      const holder =
        takeovers.at(-1)?.holderId ??
        humanAck?.partyId ??
        recoveryAck?.holderId ??
        fieldAck?.holderId ??
        null;
      const verificationStart = verificationRules ? (humanAck?.at ?? recoveryAck?.at ?? null) : null;
      const nextCheckAt =
        verificationStart && !disposition
          ? new Date(
              Date.parse(verificationStart) + (checks.length + 1) * VERIFICATION_INTERVAL_MS,
            ).toISOString()
          : null;
      const verification = verificationStart
        ? {
            rules: verificationRules,
            startedAt: verificationStart,
            checks: checks.map((check) => ({
              check: check.check,
              dueAt: check.dueAt,
              checkedAt: check.at,
              evidenceId: check.evidenceId,
              escalatedTo: check.backupPartyId,
              takenOverAt: takeovers.find((takeover) => takeover.check === check.check)?.at ?? null,
            })),
            nextCheck: nextCheckAt ? checks.length + 1 : null,
            nextCheckAt,
            overdue: nextCheckAt !== null && Date.parse(nextCheckAt) <= at.getTime(),
          }
        : null;
      const due = Date.parse(originalDueAt) <= at.getTime();
      const preparedDue = proposals.length === 2 ? proposals[0]?.recheckAt : recovery?.dueAt;
      const dispatchPending =
        proposal &&
        !recoveryClaim &&
        (proposals.length === 2 || at.getTime() < Date.parse(proposal.recheckAt));
      const recoveryNextAt =
        recovery && !holder && !disposition
          ? ((dispatchPending ? preparedDue : proposal?.recheckAt) ?? recovery.dueAt)
          : null;
      const recoveryAction = !recoveryNextAt
        ? null
        : dispatchPending
          ? 'dispatch_prepared'
          : proposals.length < 2
            ? 'escalate'
            : 'duty_review';
      return {
        incidentId: row.reportId,
        reportId: row.reportId,
        propertyId,
        evidenceId: row.evidenceId,
        occurredAt: row.occurredAt.toISOString(),
        originalDueAt,
        recoveryKey,
        recovery,
        recoveryAck,
        recoveryNextAt,
        recoveryAction,
        recoveryProposal: proposal
          ? {
              key: proposal.key,
              receiver: proposal.destination,
              state: recoveryClaim
                ? recoveryAck?.claimId === recoveryClaim.evidenceId
                  ? 'acknowledged'
                  : 'attempt_claimed'
                : 'prepared',
            }
          : null,
        accountableRole,
        due,
        repairId,
        repairStage: repairId ? row.repairStage : null,
        visitId,
        visitState,
        noCoverAt,
        status: disposition
          ? ('resolved' as const)
          : holder
            ? ('acknowledged' as const)
            : ('unacknowledged' as const),
        currentHolder: holder,
        humanAck,
        fieldAck,
        disposition,
        lastConfirmedAt,
        nextDueAt: disposition ? null : (nextCheckAt ?? (holder ? null : originalDueAt)),
        ...(verificationRules ? { verification } : {}),
        nextAction: disposition
          ? null
          : holder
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
      await lockUrgentReport(scope, input.reportId);
      const [duty] = await readUrgentDuties(scope, at, input.reportId);
      if (!duty) return 'not_found';
      if (duty.evidenceId !== input.qualificationId) return 'stale';
      if (duty.disposition) return 'stale';
      if (duty.fieldAck || duty.recoveryAck) return 'held';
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

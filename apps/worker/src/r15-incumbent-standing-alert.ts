import { EVENT_REGISTRY, systemActor, type QueueJobPayload } from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, eq, lte } from 'drizzle-orm';
import { STANDING_PRIMARY_JOB, type QueueWork } from './queue';
import { lockUrgentReport, readUrgentDuties, URGENT_QUALIFIED } from './r15-incumbent-custody';

const accepted = 'turn.urgent_standing_alert_accepted';
const actor = systemActor('r15_offline_standing_alert');
const { events } = schema;
type PrimaryInput = QueueJobPayload<typeof STANDING_PRIMARY_JOB>;

export function queueStandingPrimary(scope: BusinessScope, input: PrimaryInput, at: Date) {
  return enqueueJob(
    scope,
    {
      type: STANDING_PRIMARY_JOB,
      payload: input,
      dedupeKey: `${STANDING_PRIMARY_JOB}:${input.qualificationId}`,
    },
    at,
  );
}

export function recordStandingAlertAcceptance(
  scope: BusinessScope,
  input: { reportId: string; lane: 'primary' | 'backup'; attemptId: string; receiptId: string },
  at: Date,
) {
  return appendEvent(scope, {
    type: accepted,
    actor,
    subjectId: input.reportId,
    idempotencyKey: `${accepted}:${input.attemptId}`,
    payload: { lane: input.lane, attemptId: input.attemptId, receiptId: input.receiptId },
    occurredAt: at,
  });
}

/** No deployed worker consumes this route. An ambiguous attempt is not retried as a fresh alert. */
export async function runStandingPrimary(
  db: Database,
  work: QueueWork<typeof STANDING_PRIMARY_JOB>,
  at: Date,
  deliver: (request: { key: string }) => Promise<{ id: string }>,
) {
  const { reportId, qualificationId } = work.payload;
  const current = await withBusiness(db, work, async (scope) => {
    if (!work.claim) return false;
    await work.claim.assertCurrent(scope);
    await lockUrgentReport(scope, reportId);
    const [source] = await scope.tx
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.id, qualificationId),
          eq(events.subjectId, reportId),
          eq(events.type, URGENT_QUALIFIED),
          lte(events.occurredAt, at),
        ),
      );
    if (!source) return false;
    const { standingVisitSource, recovery } = EVENT_REGISTRY[URGENT_QUALIFIED].payload.parse(source.payload);
    if (!standingVisitSource || !recovery || at.getTime() >= Date.parse(recovery.dueAt)) return false;
    const [duty] = await readUrgentDuties(scope, at, reportId);
    return duty?.evidenceId === qualificationId && !duty.currentHolder && !duty.disposition;
  });
  if (!current) return 'not_current';
  const receipt = await deliver({ key: `${STANDING_PRIMARY_JOB}:${qualificationId}` });
  await withBusiness(db, work, (scope) =>
    recordStandingAlertAcceptance(
      scope,
      { reportId, lane: 'primary', attemptId: work.id, receiptId: receipt.id },
      at,
    ),
  );
  return 'accepted_by_transport';
}

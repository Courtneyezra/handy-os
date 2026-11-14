/**
 * Ben's one-tap nudge from his home: the handyman who holds a job is told again that his customer's
 * message is waiting (`customer_message`). It goes on the queue as the worker's own notice does, and
 * leaves through the one outbound gate, so it carries a link and never her words.
 *
 * At most one an hour per job: a second tap inside the hour queues nothing. Each nudge has its own
 * notice key, so the gate does not take it for the notice the message already raised.
 */
import { randomUUID } from 'node:crypto';
import { isUuid } from '@handy-os/contracts';
import { enqueueJob, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { DeskActionError } from './exceptions';

const { assignments } = schema;
const HOUR_MS = 3_600_000;

export async function nudgeHandyman(
  db: Database,
  context: BusinessContext,
  jobId: string,
  now: Date,
): Promise<{ queued: boolean }> {
  if (!isUuid(jobId)) throw new DeskActionError(404, 'not_found');
  return withBusiness(db, context, async (scope) => {
    const [lead] = await scope.tx
      .select({ partyId: assignments.contractorPartyId })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, jobId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (!lead) throw new DeskActionError(404, 'not_found');
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: {
          jobId,
          contractorPartyId: lead.partyId,
          kind: 'customer_message',
          subjectId: randomUUID(),
        },
        dedupeKey: `handyman.nudge:${jobId}:${Math.floor(now.getTime() / HOUR_MS)}`,
      },
      now,
    );
    return { queued: enqueued };
  });
}

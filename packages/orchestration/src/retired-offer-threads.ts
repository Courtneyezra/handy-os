/**
 * A customer whose thread a handyman holds only because he accepted one of the retired
 * one-at-a-time offers, on a job she has not accepted, is the desk's again (`liveJobsOf` no longer
 * counts that lead). It runs on a clock, not once: during a deploy the older worker still routes.
 * The lead stays on the job, so the quote that is waiting is sent as it would have been. It sends
 * the customer nothing: the desk answers what she writes next.
 */
import {
  ACCEPTED_JOB_STAGES,
  LIVE_JOB_STAGES,
  conversationOf,
  liveJobsOf,
  setConversationControl,
} from '@handy-os/comms';
import { RETIRED_OFFER_THREADS_ACTOR } from '@handy-os/contracts';
import { jobContactPartyId, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm';

const { assignments, jobs } = schema;

/** The customers handed back to the desk by this pass. */
export function returnRetiredOfferThreads(
  db: Database,
  context: BusinessContext,
  { now = new Date() }: { now?: Date } = {},
): Promise<string[]> {
  return withBusiness(db, context, async (scope) => {
    const held = await scope.tx
      .selectDistinct({ partyId: jobContactPartyId, jobId: jobs.id })
      .from(jobs)
      .innerJoin(
        assignments,
        and(
          eq(assignments.businessId, jobs.businessId),
          eq(assignments.jobId, jobs.id),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
          isNotNull(assignments.offerId),
        ),
      )
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          inArray(jobs.stage, [...LIVE_JOB_STAGES]),
          notInArray(jobs.stage, [...ACCEPTED_JOB_STAGES]),
        ),
      );
    const returned: string[] = [];
    for (const partyId of new Set(held.map((row) => row.partyId))) {
      const conversation = await conversationOf(scope, partyId);
      if (conversation?.control !== 'handyman' || (await liveJobsOf(scope, partyId)).length) continue;
      const { changed } = await setConversationControl(scope, {
        conversationId: conversation.conversationId,
        control: 'desk',
        by: RETIRED_OFFER_THREADS_ACTOR,
        at: now,
      });
      if (changed) returned.push(partyId);
    }
    return returned;
  });
}

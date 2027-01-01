import { agentActor, type AutonomyLevel } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { autonomyLevel, caseFileOfJob, caseSegment, lockAutonomy, recordAgentDecision } from '@handy-os/desk';
import { and, desc, eq, isNull } from 'drizzle-orm';

const { bookings, events } = schema;
const TOOL = 'offer_job_round';
const roundKey = (checkoutId: string) => `booking:${TOOL}:${checkoutId}`;
export const BOOKING_AGENT_ACTOR = agentActor('lead');

interface BookingStanding {
  level: AutonomyLevel;
  category: string | null;
  caseFileId: string;
}

/** Hold the ladder lock so a demotion cannot cross a dispatch decision. */
export async function bookingStanding(scope: BusinessScope, jobId: string): Promise<BookingStanding | null> {
  const file = await caseFileOfJob(scope, jobId);
  if (!file) return null;
  const category = await caseSegment(scope, file.file.id);
  await lockAutonomy(scope, TOOL, category);
  const level = await autonomyLevel(scope, TOOL, category);
  return level === 'never' ? null : { level, category, caseFileId: file.file.id };
}

export async function hasBookingDecision(scope: BusinessScope, jobId: string, checkoutId: string) {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        eq(events.type, 'agent.decided'),
        eq(events.idempotencyKey, `agent.decided:${roundKey(checkoutId)}`),
      ),
    )
    .limit(1);
  return !!row;
}

export function recordBookingDecision(
  scope: BusinessScope,
  input: { jobId: string; checkoutId: string; claimId: string; standing: BookingStanding; at: Date },
) {
  return recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'booking',
    action: TOOL,
    tool: TOOL,
    arguments: {
      ...(input.standing.category ? { category: input.standing.category } : {}),
      claimId: input.claimId,
      checkoutId: input.checkoutId,
    },
    rationale:
      'Nobody claimed the paid job in half an hour, so it goes back up and every eligible handyman is alerted again.',
    autonomy: input.standing.level,
    caseFileId: input.standing.caseFileId,
    jobId: input.jobId,
    at: input.at,
    idempotencyKey: roundKey(input.checkoutId),
  });
}

/**
 * The booking whose day a paid job lost: its newest place, or `first` when it never had one. It names
 * the lost day a paid-day ask is for, so work queued for one lost day stands down once the job has
 * booked and lost another.
 */
export async function visitOf(scope: BusinessScope, jobId: string): Promise<string> {
  const [row] = await scope.tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        eq(bookings.offerHold, false),
        isNull(bookings.changeOfBookingId),
      ),
    )
    .orderBy(desc(bookings.heldAt), desc(bookings.id))
    .limit(1);
  return row?.id ?? 'first';
}

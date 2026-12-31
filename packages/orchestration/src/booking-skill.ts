/**
 * THE BOOKING SKILL's shared parts: the level its tool stands at, and the decision each act is recorded
 * as. The tool starts at approve and acts at approve and at auto alike, with Ben reviewing afterwards,
 * so only `never` stops it: the founder stops it from the autonomy ladder, and the job then goes the
 * way it did before the skill, to Ben's card.
 */
import { agentActor, type AgentTool, type AutonomyLevel } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { autonomyLevel, caseFileOfJob, caseSegment, lockAutonomy, recordAgentDecision } from '@handy-os/desk';
import { and, eq, sql } from 'drizzle-orm';

const { events } = schema;

/** The one Handy agent, acting in its booking skill. */
export const BOOKING_AGENT_ACTOR = agentActor('lead');

export type BookingTool = Extract<AgentTool, 'offer_job_round'>;

export interface BookingStanding {
  level: AutonomyLevel;
  category: string | null;
  caseFileId: string;
}

/**
 * The level this tool stands at for the job's case, read under the ladder's own lock so a founder's
 * demotion and this act cannot cross. Null at never, and for a job with no case file to record on.
 */
export async function bookingStanding(
  scope: BusinessScope,
  tool: BookingTool,
  jobId: string,
): Promise<BookingStanding | null> {
  const file = await caseFileOfJob(scope, jobId);
  if (!file) return null;
  const category = await caseSegment(scope, file.file.id);
  await lockAutonomy(scope, tool, category);
  const level = await autonomyLevel(scope, tool, category);
  return level === 'never' ? null : { level, category, caseFileId: file.file.id };
}

/** Whether this job has had a decision of this tool for this visit (a paid checkout's claims), whatever came of it. */
export async function hasBookingDecision(
  scope: BusinessScope,
  jobId: string,
  tool: BookingTool,
  visit: string,
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'tool' = ${tool}`,
        sql`${events.payload}->'arguments'->>'visit' = ${visit}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** One decision of the booking skill on the record, once for a retried act (`key`). */
export async function recordBookingDecision(
  scope: BusinessScope,
  input: {
    tool: BookingTool;
    jobId: string;
    standing: BookingStanding;
    rationale: string;
    /** The paid checkout the act is for: it is part of the act's identity, so a later payment starts its own. */
    visit: string;
    key: string;
    at: Date;
    arguments?: Record<string, string | number | boolean>;
  },
) {
  return recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'booking',
    action: input.tool,
    tool: input.tool,
    arguments: {
      ...(input.standing.category ? { category: input.standing.category } : {}),
      ...input.arguments,
      visit: input.visit,
    },
    rationale: input.rationale,
    autonomy: input.standing.level,
    caseFileId: input.standing.caseFileId,
    jobId: input.jobId,
    at: input.at,
    idempotencyKey: `booking:${input.tool}:${input.key}:${input.visit}`,
  });
}

/**
 * THE BOOKING SKILL's shared parts: the level a tool stands at, and the decision each act is recorded
 * as. Every tool of `SKILLS.booking` starts at approve and acts at approve and at auto alike, with
 * Ben reviewing afterwards, so only `never` stops one: the founder stops a tool from the autonomy
 * ladder, and the job then goes the way it did before the skill, to Ben's card.
 */
import {
  BOOKING_TIMING,
  agentActor,
  type Actor,
  type AgentTool,
  type AutonomyLevel,
} from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import {
  autonomyLevel,
  caseFileOfJob,
  caseSegment,
  lockAutonomy,
  raiseMessageUnsent,
  raisePaidWithoutDate,
  recordAgentDecision,
} from '@handy-os/desk';
import { and, desc, eq, sql } from 'drizzle-orm';

const { bookings, events } = schema;

/** The one Handy agent, acting in its booking skill. */
export const BOOKING_AGENT_ACTOR = agentActor('lead');

export type BookingTool = Extract<
  AgentTool,
  | 'offer_job_round'
  | 'ask_paid_day'
  | 'ask_day_of_job'
  | 'tell_extra_work'
  | 'offer_return_visit'
  | 'rebook_after_ill'
>;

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

/**
 * The visit the skill's step is about: the job's newest booking, or `first` while it has none. A
 * return visit, a sick day or a wasted visit starts a new one, and each starts its own asks: an ask
 * made for an earlier visit is not this one's.
 */
export async function visitOf(scope: BusinessScope, jobId: string): Promise<string> {
  const [row] = await scope.tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.jobId, jobId)))
    .orderBy(desc(bookings.createdAt))
    .limit(1);
  return row?.id ?? 'first';
}

/** Whether this job has had a decision of this tool for this visit, whatever came of it. */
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
    /** The visit this act is for (`visitOf`): it is part of the act's identity. */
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

/**
 * A notice the booking skill owed the customer that never went (refused by the gate, or its job out
 * of tries): Ben's `message_unsent` card, once per notice, so a lost message is never silent.
 */
export const raiseBookingNoticeUnsent = (
  scope: BusinessScope,
  input: { jobId: string; notice: string; refusal: string; at: Date },
) =>
  raiseMessageUnsent(scope, {
    jobId: input.jobId,
    key: `${input.notice}:${input.jobId}`,
    refusal: input.refusal,
    by: BOOKING_AGENT_ACTOR,
    at: input.at,
  });

const HOUR_MS = 60 * 60_000;

/**
 * A paid job has no day. The skill asks the customer to pick one before Ben hears of it: the ask goes
 * out as queued work, and Ben's `paid_without_date` card follows only if she has not picked a day
 * `BOOKING_TIMING.paidDayFallbackHours` later. With the tool at never, or with the skill's one ask on
 * this job already made, the card goes up at once as it did before the skill.
 */
export async function askPaidDayOrRaise(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at?: Date },
): Promise<'asked' | 'carded'> {
  const at = input.at ?? new Date();
  const standing = await bookingStanding(scope, 'ask_paid_day', input.jobId);
  const visit = await visitOf(scope, input.jobId);
  if (!standing || (await hasBookingDecision(scope, input.jobId, 'ask_paid_day', visit))) {
    await raisePaidWithoutDate(scope, { jobId: input.jobId, by: input.by, at });
    return 'carded';
  }
  await enqueueJob(
    scope,
    {
      type: 'booking.paid_day_ask',
      payload: { jobId: input.jobId },
      dedupeKey: `booking.paid_day_ask:${input.jobId}:${visit}`,
    },
    at,
  );
  return 'asked';
}

/** When the card follows an ask made at `at`. */
export const paidDayFallbackAt = (at: Date) =>
  new Date(at.getTime() + BOOKING_TIMING.paidDayFallbackHours * HOUR_MS);

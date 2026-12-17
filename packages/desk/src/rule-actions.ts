/**
 * A rule's action on the decision record (HAO-1117). The agent's decisions are `agent.decided`; a
 * rule-run piece of queued work is `rule.acted`, with the skill whose stage it keeps moving
 * (`RULE_SKILL`) and the rule's own name as its reason, since a rule is fixed code. The worker records
 * one when a piece of queued work finishes.
 */
import { CLOCK_ACTORS, RULE_SKILL, systemActor, type QueueJobType, type SkillId } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';

export const RULE_ACTOR = systemActor('rule');

/** Record that a rule ran. The queue delivers at least once, so the same work is recorded once. */
export async function recordRuleAction(
  scope: BusinessScope,
  action: {
    queueJobId: string;
    rule: QueueJobType;
    jobId?: string | null;
    at?: Date;
    /** Recovery of work the queue gave up on is its own action beside the work's. */
    phase?: 'recovered';
  },
): Promise<void> {
  try {
    await appendEvent(scope, {
      type: 'rule.acted',
      actor: RULE_ACTOR,
      subjectId: scope.businessId,
      ...(action.jobId ? { jobId: action.jobId } : {}),
      payload: {
        rule: action.rule,
        skill: RULE_SKILL[action.rule],
        ...(action.phase ? { phase: action.phase } : {}),
      },
      idempotencyKey: `rule.acted:${action.queueJobId}${action.phase ? `:${action.phase}` : ''}`,
      ...(action.at ? { occurredAt: action.at } : {}),
    });
  } catch (error) {
    if (!(error instanceof DuplicateEventError)) throw error;
  }
}

export interface ClockAction {
  eventId: string;
  type: string;
  skill: SkillId;
  /** The clock's own name, as a queued rule's is its type. */
  reason: string;
  jobId: string | null;
  at: Date;
}

/**
 * What the clocks outside the queue did in a window, read from the events they wrote under their own
 * actors (`CLOCK_ACTORS`), oldest first, so the decision record shows them beside `rule.acted`
 * without a second writer.
 */
export async function readClockActions(
  scope: BusinessScope,
  window: { from: Date; to: Date },
): Promise<ClockAction[]> {
  const { events } = schema;
  const rows = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      actor: events.actor,
      jobId: events.jobId,
      at: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.actor, Object.keys(CLOCK_ACTORS)),
        gte(events.occurredAt, window.from),
        lt(events.occurredAt, window.to),
      ),
    )
    .orderBy(asc(events.seq));
  return rows.map((row) => {
    const clock = CLOCK_ACTORS[row.actor as keyof typeof CLOCK_ACTORS];
    return {
      eventId: row.id,
      type: row.type,
      skill: clock.skill,
      reason: clock.reason,
      jobId: row.jobId,
      at: row.at,
    };
  });
}

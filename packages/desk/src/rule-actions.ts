/**
 * A rule's action on the decision record (HAO-1117). The agent's decisions are `agent.decided`; a
 * rule-run piece of queued work is `rule.acted`, with the skill whose stage it keeps moving
 * (`RULE_SKILL`) and the rule's own name as its reason, since a rule is fixed code. The worker records
 * one when a piece of queued work finishes.
 */
import {
  CLOCK_ACTORS,
  CLOCK_EFFECTS,
  RULE_SKILL,
  systemActor,
  type QueueJobType,
  type SkillId,
} from '@handy-os/contracts';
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
 * What the clocks outside the queue did in a window, read from events that already exist, oldest first,
 * so the decision record shows them beside `rule.acted` without a second writer: whatever a clock wrote
 * under its own actor (`CLOCK_ACTORS`) and the effects it has through other writers' events
 * (`CLOCK_EFFECTS`: the watch's approvals and the home-visit notices).
 */
export async function readClockActions(
  scope: BusinessScope,
  window: { from: Date; to: Date },
): Promise<ClockAction[]> {
  const { events, quoteVersions } = schema;
  const actors = new Set<string>([
    ...Object.keys(CLOCK_ACTORS),
    ...CLOCK_EFFECTS.map((effect) => effect.actor),
  ]);
  const rows = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      actor: events.actor,
      subjectId: events.subjectId,
      jobId: events.jobId,
      at: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.actor, [...actors]),
        gte(events.occurredAt, window.from),
        lt(events.occurredAt, window.to),
      ),
    )
    .orderBy(asc(events.seq));
  const effectOf = (row: { type: string; actor: string }) =>
    CLOCK_EFFECTS.find((effect) => effect.type === row.type && effect.actor === row.actor);
  const approvals = rows.filter((row) => effectOf(row)?.type === 'quote.version_approved');
  const made = new Map<string, Date>();
  if (approvals.length) {
    const versions = await scope.tx
      .select({ id: quoteVersions.id, createdAt: quoteVersions.createdAt })
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          inArray(
            quoteVersions.id,
            approvals.map((row) => row.subjectId),
          ),
        ),
      );
    for (const version of versions) made.set(version.id, version.createdAt);
  }
  const actions: ClockAction[] = [];
  for (const row of rows) {
    const own = CLOCK_ACTORS[row.actor as keyof typeof CLOCK_ACTORS];
    const effect = own ? undefined : effectOf(row);
    const clock = own ?? effect;
    if (!clock) continue;
    if (effect && 'standingFor' in effect) {
      const created = made.get(row.subjectId);
      if (!created || row.at.getTime() - created.getTime() < effect.standingFor) continue;
    }
    actions.push({
      eventId: row.id,
      type: row.type,
      skill: clock.skill,
      reason: clock.reason,
      jobId: row.jobId,
      at: row.at,
    });
  }
  return actions;
}

/**
 * A rule's action on the decision record (HAO-1117). The agent's decisions are `agent.decided`; a
 * rule-run piece of queued work is `rule.acted`, with the skill whose stage it keeps moving
 * (`RULE_SKILL`) and the rule's own name as its reason, since a rule is fixed code. The worker records
 * one when a piece of queued work finishes.
 */
import { RULE_SKILL, systemActor, type QueueJobType } from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, type BusinessScope } from '@handy-os/db';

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
      payload: { rule: action.rule, skill: RULE_SKILL[action.rule] },
      idempotencyKey: `rule.acted:${action.queueJobId}${action.phase ? `:${action.phase}` : ''}`,
      ...(action.at ? { occurredAt: action.at } : {}),
    });
  } catch (error) {
    if (!(error instanceof DuplicateEventError)) throw error;
  }
}

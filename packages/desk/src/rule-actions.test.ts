/**
 * Intent: HAO-1117's foundation, "every action of each rule is on the decision record with its skill
 * and reason": a rule's run is one `rule.acted` event naming the rule and the skill it serves.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUEUE_JOB_TYPES, RULE_SKILL } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordRuleAction } from './rule-actions';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

describe('a rule’s action', () => {
  it('is recorded once with its skill and its job, however often the queue delivers it', async () => {
    const queueJobId = randomUUID();
    for (let delivery = 0; delivery < 2; delivery += 1)
      await withBusiness(t.db, business, (scope) =>
        recordRuleAction(scope, { queueJobId, rule: 'quote.follow_up', jobId: business.jobId }),
      );
    const rows = await t.admin<{ payload: unknown; job_id: string }>(
      `select payload, job_id from events where type = 'rule.acted' and idempotency_key = $1`,
      [`rule.acted:${queueJobId}`],
    );
    expect(rows).toEqual([{ payload: { rule: 'quote.follow_up', skill: 'quoted' }, job_id: business.jobId }]);
  });

  it('names a skill for every kind of queued work', () => {
    for (const type of QUEUE_JOB_TYPES) expect(RULE_SKILL[type], type).toBeTruthy();
  });
});

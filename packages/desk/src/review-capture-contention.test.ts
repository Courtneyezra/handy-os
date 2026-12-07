import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openConversation } from './testing';
import { createCaseFile, openEnquiryJob } from './database-store';
import { recordAgentDecision, reviewAgentDecision } from './decision-log';
import { autonomyLevel, promoteAction } from './ladder';
import { recordReview } from './review-capture';

// An action the launch ladder does not name starts at approve, so a segment of it can be promoted.
const ACTION = 'propose_close';
let t: TestDatabase;
let business: SeededBusiness;
const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
beforeAll(async () => {
  t = await realPostgres('ladder_contention');
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(async () => t?.close());
it('a rejection arriving during promotion waits and demotes the promoted action', async () => {
  const by = partyActor(business.parties.operator);
  const eventId = await inside(async (scope) => {
    let last = '';
    for (let i = 0; i < 100; i++) {
      const { file } = openConversation(
        { personId: business.parties.tenant, text: 'A leaking tap.' },
        { newId: () => randomUUID() },
      );
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: business.parties.tenant, by });
      await createCaseFile(scope, {
        file,
        jobId,
        conversationId: business.conversationId,
        partyId: business.parties.tenant,
        by,
      });
      const event = await recordAgentDecision(scope, {
        caseFileId: file.id,
        agent: 'lead',
        action: ACTION,
        arguments: { category: 'tap' },
        rationale: 'Outside service area.',
        autonomy: 'approve',
        idempotencyKey: `contention:${i}`,
      });
      await reviewAgentDecision(scope, {
        caseFileId: file.id,
        decisionEventId: event.id,
        verdict: 'approved',
        by,
      });
      last = event.id;
    }
    return last;
  });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let promoted!: () => void;
  const ready = new Promise<void>((resolve) => {
    promoted = resolve;
  });
  const promotion = inside(async (scope) => {
    await promoteAction(scope, { action: ACTION, segment: 'tap', by });
    promoted();
    await waiting;
  });
  await Promise.race([ready, promotion]);
  const review = inside((scope) =>
    recordReview(scope, { decisionEventId: eventId, verdict: 'rejected', by }),
  );
  try {
    await expect
      .poll(async () => {
        const [row] = await t.admin<{ waiting: number }>(
          'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
        );
        return row!.waiting;
      })
      .toBeGreaterThan(0);
  } finally {
    release();
    await promotion;
  }
  expect((await review).demoted).toBe(true);
  expect(await inside((scope) => autonomyLevel(scope, ACTION, 'tap'))).toBe('approve');
});

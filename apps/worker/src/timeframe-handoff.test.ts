/** The offer handoff must see timing before the desk finishes composing and saves its case file. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { draftScopedQuote } from './quote-draft';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

it('stores timing through the desk writer before pricing sends the price link, without waiting for a case-file save', async () => {
  const { jobId } = await withBusiness(t.db, business, (scope) =>
    openEnquiryJob(scope, { customerPartyId: business.parties.customer, by: systemActor('test') }),
  );
  const { file } = openConversation({ personId: business.parties.customer, text: 'This is urgent' });
  const customerTimeframe = { urgency: 'urgent', byDate: null, label: 'This is urgent' };
  const recorded = recordFact(file, {
    key: 'customer_timeframe',
    value: JSON.stringify(customerTimeframe),
    source: { kind: 'thread', turnId: file.turns[0]!.id },
    by: 'scoping',
  });
  if (!recorded.ok) throw new Error(recorded.reason);
  let readBeforePricing = false;
  const deps = {
    llm: createFakeModel(),
    retryDelayMs: 0,
    runner: createFakeRunner(async (call) => {
      const [job] = await t.admin<{ customer_timeframe: unknown }>(
        'select customer_timeframe from jobs where id = $1',
        [jobId],
      );
      expect(job!.customer_timeframe).toEqual(customerTimeframe);
      readBeforePricing = true;
      await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }] });
    }),
  };
  const input = {
    jobId,
    lines: [{ lineId: 'tap', title: 'Repair a tap', category: 'plumbing_minor' }],
    customerTimeframeFact: recorded.value,
  };
  const draft = await draftScopedQuote(t.db, business, input, deps);
  expect(readBeforePricing).toBe(true);
  expect((await draftScopedQuote(t.db, business, input, deps)).versionId).toBe(draft.versionId);
  const queue = await t.admin<{ payload: unknown }>(
    "select payload from queue.jobs where type = 'quote.send_link' and payload->>'jobId' = $1",
    [jobId],
  );
  expect(queue).toEqual([{ payload: { jobId, quoteId: draft.quoteId, versionId: draft.versionId } }]);
  const changed = await t.admin<{ payload: unknown }>(
    "select payload from events where subject_id = $1 and type = 'job.customer_timeframe_recorded'",
    [jobId],
  );
  expect(changed).toEqual([{ payload: {} }]);
});

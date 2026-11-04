import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { eventPayloadIds, readJobEvents } from './job-events';
import { recordReview } from './review-capture';
import { readLadderDecisions } from './ladder';
import { partyActor } from '@handy-os/contracts';

let db: TestDatabase;
let seed: SeededBusinesses;
beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedTestBusinesses(db.db);
});
afterAll(() => db.close());
it('returns the ordered record including verdicts without job_id, and isolates businesses', async () => {
  const timeline = await withBusiness(db.db, seed.first, async (scope) => {
    const decision = (await readLadderDecisions(scope))[0]!;
    const review = await recordReview(scope, {
      decisionEventId: decision.eventId,
      verdict: 'approved',
      by: partyActor(seed.first.parties.operator),
    });
    const view = await readJobEvents(scope, seed.first.jobId);
    expect(view!.events.some((e) => e.id === review.reviewEventId)).toBe(true);
    expect(await readJobEvents(scope, seed.second.jobId)).toBeNull();
    expect(await readJobEvents(scope, randomUUID())).toBeNull();
    return view!;
  });
  const ids = new Set(timeline.events.map((e) => e.id));
  const all = await withBusiness(db.db, seed.first, (scope) =>
    scope.tx.select({ id: schema.events.id }).from(schema.events).orderBy(schema.events.seq),
  );
  expect(all.filter((e) => ids.has(e.id)).map((e) => e.id)).toEqual(timeline.events.map((e) => e.id));
  expect(timeline.events.some((e) => e.type === 'agent.rationale_recorded')).toBe(true);
});
it('keeps only ids in the exposed payload, recursively', () => {
  const id = randomUUID();
  expect(
    eventPayloadIds({
      note: 'Customer private words',
      phone: '+447700900123',
      count: 4,
      jobId: id,
      list: [id, 'private words'],
      arguments: { versionId: id, category: 'private words' },
    }),
  ).toEqual({ jobId: id, list: [id], arguments: { versionId: id } });
});

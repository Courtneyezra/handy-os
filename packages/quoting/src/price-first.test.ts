/**
 * The price-first test records only (the captain, HAO-846 test_method shadow): a draft's open
 * questions are recorded with their swing as a share of the total, and the quote itself is untouched.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { draftAgentQuote } from './price-writer';
import { recordPriceFirst } from './price-first';
import { loadQuoteVersion } from './quotes';
import { addSeedHandymanTrades } from './testing';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await addSeedHandymanTrades(t.db, seeded.first, ['carpentry']);
}, 120_000);
afterAll(() => t.close());

async function newJob(): Promise<string> {
  const business = seeded.first;
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Gate and signs',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

it('records each open question with its swing in basis points and changes nothing else', async () => {
  const business = seeded.first;
  const jobId = await newJob();
  const drafted = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: null,
    lines: [
      {
        lineKey: 'line-1',
        description: 'Fit a gate latch',
        category: 'carpentry',
        minutes: 60,
        materials: [],
        confidence: 0.9,
        assumptions: ['The post is sound'],
      },
    ],
    openQuestions: [],
    explanation: 'We will fit your gate latch.',
    flexDays: {},
    attemptKey: `test:${jobId}`,
    scopeConfident: true,
    scopeNote: 'A standard latch.',
  });
  const before = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
  const eventsBefore = await withBusiness(t.db, business, (scope) =>
    scope.tx.select().from(schema.events).where(eq(schema.events.businessId, scope.businessId)),
  );

  const record = () =>
    withBusiness(t.db, business, (scope) =>
      recordPriceFirst(scope, {
        quoteId: drafted.quoteId,
        versionId: drafted.versionId,
        jobId,
        by: systemActor('price-first-test'),
        questions: [
          { impact: 'high', swingPct: 25, twoAnswers: false, asked: true },
          { impact: 'medium', swingPct: 4.5, twoAnswers: true, asked: false },
          { impact: 'low', swingPct: null, twoAnswers: false, asked: false },
        ],
      }),
    );
  await record();
  // A retried draft records once: the second attempt is refused by the event's own key.
  await expect(record()).rejects.toThrow(/already recorded/);

  const rows = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.price_first_recorded'),
        ),
      ),
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]!.subjectId).toBe(drafted.versionId);
  expect(rows[0]!.payload).toEqual({
    quoteId: drafted.quoteId,
    questions: [
      { impact: 'high', swingBp: 2500, twoAnswers: false, asked: true },
      { impact: 'medium', swingBp: 450, twoAnswers: true, asked: false },
      { impact: 'low', swingBp: null, twoAnswers: false, asked: false },
    ],
  });
  const eventsAfter = await withBusiness(t.db, business, (scope) =>
    scope.tx.select().from(schema.events).where(eq(schema.events.businessId, scope.businessId)),
  );
  expect(eventsAfter).toHaveLength(eventsBefore.length + 1);
  const after = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
  expect(after).toEqual(before);
});

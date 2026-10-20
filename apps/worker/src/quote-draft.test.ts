/**
 * The worker's draft of a scoped job, through the one price writer. A fake model and a scripted
 * estimator; an embedded Postgres. The other business cannot read the version.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { FakeModelClient } from '@handy-os/agents';
import type { IntakeLine } from '@handy-os/quoting';
import { loadQuoteVersion, setQuotingSetting } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { draftScopedQuote } from './quote-draft';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function newJob(business: SeededBusiness): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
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
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
    return jobId;
  });
}

const intake: IntakeLine[] = [
  {
    lineId: 'line_1',
    title: 'Fix the dripping kitchen tap',
    category: 'plumbing_minor',
    assumptions: ['isolation valve works'],
  },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

describe('the worker drafts a scoped job', () => {
  it('stores a draft the pricing engine priced, and the other business cannot read it', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftScopedQuote(
      t.db,
      seeded.first,
      { jobId, lines: intake },
      {
        llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [
              {
                lineIndex: 0,
                time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] },
                materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
              },
              { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
            ],
          });
        }),
        retryDelayMs: 0,
      },
    );
    expect(drafted.created).toBe(true);
    expect(drafted.estimatorFailed).toBeNull();
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    expect(view).toMatchObject({
      status: 'draft',
      createdBy: 'agent:pricing-engine',
      jobId,
    });
    expect(view?.lines[0]).toMatchObject({
      aiMinutes: 60,
      materials: [expect.objectContaining({ skuCode: 'MAT-TAP-CART-35' })],
    });
    expect(view?.pricing).toMatchObject({
      estimate: {
        lines: [
          expect.objectContaining({ lineKey: 'line_1', modelMinutes: 60, timeSource: 'model' }),
          expect.objectContaining({ lineKey: 'line_2', modelMinutes: 90, timeSource: 'model' }),
        ],
      },
    });
    const hidden = await withBusiness(t.db, seeded.second, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    expect(hidden).toBeNull();
  });
  it('refuses an engine fallback when a gate redraft fails', async () => {
    const jobId = await newJob(seeded.first);
    const deps = {
      llm: createFakeModel({ priceFor: () => 9_000 }),
      runner: createFakeRunner(async () => {}),
      retryDelayMs: 0,
    };
    const held = await draftScopedQuote(t.db, seeded.first, { jobId, lines: intake }, deps);
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
    );
    const client = new FakeModelClient({
      specialist: () => {
        throw new Error('quote agent unavailable');
      },
    });
    await expect(
      draftScopedQuote(
        t.db,
        seeded.first,
        { jobId, lines: intake, gate: { redraftOf: held.versionId, answers: [] } },
        { ...deps, quoteAgent: { client } },
      ),
    ).rejects.toThrow('the quote agent did not produce a replacement draft');
    const stored = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, held.versionId));
    expect(stored?.status).toBe('draft');
  });
});

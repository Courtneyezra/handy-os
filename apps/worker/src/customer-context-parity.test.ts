/**
 * Price parity across customer context readings (the segmentation design, §6.1; the captain retired
 * segment pricing on 28 Oct 2026): one invented job, drafted through the worker's quoting lane under
 * every reading the case could carry (each whose-property value with each need, held out, objected,
 * and presented tailored as if switched on), gets the same line prices, total and deposit, and the
 * pricing model is asked the same thing every time, with none of the customer's words about their
 * situation in it. Nothing on the price side may read the reading; the lint fence holds the imports.
 * A fake model and a scripted estimator; an embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTEXT_NEED, CONTEXT_PROPERTY, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import type { CaseFile, CustomerContextBlock } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import type { IntakeLine } from '@handy-os/quoting';
import { loadQuoteVersion } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { draftScopedQuote } from './quote-draft';

const TEST = systemActor('test');
const QUOTE = 'my tenant says the fan has stopped';
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

async function newJob(): Promise<string> {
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
  { lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

interface Reading {
  name: string;
  property: (typeof CONTEXT_PROPERTY)[number];
  need: (typeof CONTEXT_NEED)[number];
  arm?: 'tailored' | 'holdout';
  objected?: boolean;
  presented?: 'tailored' | 'default';
}

const READINGS: Reading[] = [
  ...CONTEXT_PROPERTY.flatMap((property) =>
    CONTEXT_NEED.map((need): Reading => ({ name: `${property} + ${need}`, property, need })),
  ),
  { name: 'held out', property: 'landlord', need: 'urgent', arm: 'holdout' },
  { name: 'objected', property: 'landlord', need: 'urgent', objected: true },
  { name: 'presented tailored', property: 'business_premises', need: 'price_focused', presented: 'tailored' },
];

/** The case as the desk would hand it over, carrying the reading and the customer's words for it. */
function caseWith(reading: Reading | null): CaseFile {
  const { file, turn } = openConversation({
    personId: business.parties.customer,
    text: `Hi, ${QUOTE}, and I need a tap fixed and three shelves up`,
    at: '2026-10-30T10:00:00Z',
  });
  if (!reading) return file;
  const context: CustomerContextBlock = {
    signals: [
      {
        id: 'ctx_said',
        kind: 'says_lets_property',
        value: true,
        quote: QUOTE,
        source: { kind: 'thread', turnId: turn.id },
        confidence: 0.95,
        by: 'agent:lead',
        at: turn.at,
      },
      {
        id: 'ctx_staff',
        kind: 'staff_set',
        value: reading.property,
        quote: null,
        source: { kind: 'staff', markId: 'mark-1' },
        confidence: 1,
        by: 'system:test',
        at: turn.at,
      },
    ],
    reading: {
      n: 1,
      property: { value: reading.property, confidence: 0.95, decided: true },
      need: { value: reading.need, confidence: 0.9, decided: reading.need !== 'none' },
      presented: reading.presented ?? 'default',
      arm: reading.arm ?? 'tailored',
      rulesVersion: 1,
      signalIds: ['ctx_said', 'ctx_staff'],
      at: turn.at,
    },
    marks: [],
    objected: reading.objected ?? false,
  };
  file.context = context;
  return file;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

async function draftUnder(reading: Reading | null) {
  const jobId = await newJob();
  const llm = createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) });
  const drafted = await draftScopedQuote(
    t.db,
    business,
    { jobId, lines: intake, caseFile: caseWith(reading) },
    {
      llm,
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            {
              lineIndex: 0,
              time: { minutes: 60, confidence: 'high' },
              materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
            },
            { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  const view = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId)))!;
  return {
    prices: {
      lines: view.lines.map((line) => ({
        lineKey: line.lineKey,
        linePence: line.linePence,
        vatPence: line.vatPence,
        minutes: line.minutes,
        materials: line.materials.map((m) => [m.skuCode, m.quantity]),
      })),
      labourPence: view.labourPence,
      discountPence: view.discountPence,
      materialsPence: view.materialsPence,
      structuralPence: view.structuralPence,
      totalPence: view.totalPence,
      depositPence: view.depositPence,
      band: [view.bandLowPence, view.bandHighPence],
    },
    asked: JSON.stringify(llm.calls).replace(UUID, '<id>'),
  };
}

describe('the same job gets the same price whatever the customer context reading', () => {
  it('prices every reading, held out, objected and tailored as the case with no reading at all', async () => {
    const baseline = await draftUnder(null);
    expect(baseline.prices.totalPence).toBeGreaterThan(0);
    expect(baseline.asked).not.toContain(QUOTE);
    for (const reading of READINGS) {
      const drafted = await draftUnder(reading);
      expect(drafted.prices, reading.name).toEqual(baseline.prices);
      // The pricing model is asked the same thing, and never hears how the customer was read.
      expect(drafted.asked, reading.name).toEqual(baseline.asked);
      expect(drafted.asked, reading.name).not.toContain(QUOTE);
    }
  }, 300_000);
});

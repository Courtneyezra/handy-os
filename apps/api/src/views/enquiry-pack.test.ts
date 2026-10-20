import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { JobSheet, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { openEnquiryJob, projectEnquiry, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { loadPrincipal } from '@handy-os/identity';
import { approveOrEditQuote, draftQuoteFromIntake, loadQuoteVersion, onSiteMinutes } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { loadJobs } from './jobs';
import { jobSheet } from './sheet';

let t: TestDatabase;
let businesses: SeededBusinesses;
const BY = systemActor('test');
beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

it.each([false, true])(
  'keeps enquiry details by line identity with polished descriptions (duplicate titles: %s)',
  async (duplicateTitles) => {
    const b = businesses.first;
    const { file, turn } = openConversation(
      {
        personId: b.parties.customer,
        text: 'Repair the kitchen tap at 24 Fiction Lane, Nottingham, NG1 1AA.',
      },
      { newId: () => randomUUID() },
    );
    for (const [key, value] of [
      ['job_type', 'Repair the kitchen tap'],
      ['location', 'NG1 1AA'],
      [
        'service_address',
        JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' }),
      ],
    ])
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: turn.id },
        by: 'scoping',
      });
    const lines = [
      {
        lineId: 'tap',
        title: 'Repair the kitchen tap',
        detail: 'Replace the cartridge',
        category: 'plumbing_minor' as const,
        assumptions: ['isolation works'],
        notIncluded: ['pipe replacement'],
      },
    ];
    lines.push({
      lineId: 'shelf',
      title: duplicateTitles ? 'Repair the kitchen tap' : 'Put up a shelf',
      detail: 'Above the desk',
      category: 'plumbing_minor',
      assumptions: [],
      notIncluded: [],
    });
    const { jobId } = await withBusiness(t.db, b, async (scope) => {
      const opened = await openEnquiryJob(scope, { customerPartyId: b.parties.customer, by: BY });
      await projectEnquiry(scope, {
        jobId: opened.jobId,
        file,
        by: BY,
        lines,
        location: { latitude: 52.95, longitude: -1.15 },
      });
      return opened;
    });
    const drafted = await draftQuoteFromIntake(
      t.db,
      b,
      { jobId, intakeLines: lines },
      {
        llm: createFakeModel({
          priceFor: () => 9000,
          polish: (description) =>
            description === 'Repair the kitchen tap' ? 'Repair kitchen tap' : 'Install shelf',
        }),
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [
              {
                lineIndex: 0,
                time: { minutes: 60, confidence: 'high' },
                materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
              },
              { lineIndex: 1, time: { minutes: 30, confidence: 'high' }, materials: [] },
            ],
          });
        }),
      },
    );
    await withBusiness(t.db, b, async (scope) => {
      const id = randomUUID();
      const offeredAt = new Date('2026-10-10T10:00:00Z');
      await scope.tx.insert(schema.offers).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: b.parties.contractor,
        rank: 1,
        offeredAt,
        expiresAt: new Date(offeredAt.getTime() + 60 * 60 * 1000),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor: BY,
        subjectId: id,
        payload: { jobId, contractorPartyId: b.parties.contractor, rank: 1 },
        idempotencyKey: `test:offer:${id}`,
        jobId,
      });
    });
    const secondDescription = duplicateTitles ? 'Repair kitchen tap' : 'Install shelf';
    await withBusiness(t.db, b, async (scope) => {
      const version = await loadQuoteVersion(scope, drafted.versionId);
      const card = (await loadJobs(scope, [jobId])).get(jobId)!.card;
      expect(card).toMatchObject({
        title: `Repair kitchen tap; ${secondDescription}`,
        area: 'Nottingham NG1',
        estimatedMinutes: onSiteMinutes(version!.lines),
        materialCount: 1,
      });
      const principal = await loadPrincipal(scope, b.parties.contractor);
      const sheet = JobSheet.parse(
        await jobSheet(scope, principal!, jobId, new Date('2026-10-10T10:00:00Z')),
      );
      expect(sheet.viewer).toBe('offered');
      expect(sheet.tasks).toEqual([]);
      expect(sheet.visit).toBeNull();
      expect(sheet.scope).toMatchObject({
        summary: `Repair kitchen tap: Replace the cartridge\n${secondDescription}: Above the desk`,
        lines: [
          {
            description: 'Repair kitchen tap',
            minutes: 60,
            aiMinutes: 60,
            assumptions: ['isolation works'],
            notIncluded: ['pipe replacement'],
          },
          { description: secondDescription, minutes: 30, aiMinutes: 30, assumptions: [], notIncluded: [] },
        ],
      });
      expect(sheet.materials).toMatchObject([
        { quantity: 1, unitCostPence: version!.lines[0]!.materials[0]!.unitCostPence },
      ]);
      expect(JSON.stringify(sheet)).not.toContain('Fiction Lane');
      const taskId = randomUUID();
      await scope.tx.insert(schema.tasks).values({
        id: taskId,
        businessId: scope.businessId,
        jobId,
        title: 'Repair the kitchen tap',
        estimatedMinutes: 120,
      });
      await appendEvent(scope, {
        type: 'task.created',
        actor: BY,
        subjectId: taskId,
        payload: { jobId },
        idempotencyKey: `test:task:${taskId}`,
        jobId,
      });
      const bookedPack = (await loadJobs(scope, [jobId])).get(jobId)!;
      expect(bookedPack.card.estimatedMinutes).toBe(120);
      expect(bookedPack.materials).toEqual(sheet.materials);
      expect(bookedPack.scopeLines).toEqual(sheet.scope.lines);
    });
    const version = await withBusiness(t.db, b, (scope) => loadQuoteVersion(scope, drafted.versionId));
    await approveOrEditQuote(t.db, b, {
      versionId: drafted.versionId,
      byPartyId: b.parties.operator,
      edit: { lines: [{ lineKey: version!.lines[0]!.lineKey, remove: true }] },
    });
    await withBusiness(t.db, b, async (scope) => {
      const pack = (await loadJobs(scope, [jobId])).get(jobId)!;
      expect(pack.card.title).toBe(secondDescription);
      expect(pack.scopeSummary).toBe(`${secondDescription}: Above the desk`);
      expect(pack.scopeLines.map((line) => line.description)).toEqual([secondDescription]);
      expect(pack.materials).toEqual([]);
      expect(pack.card.materialCount).toBe(0);
      const principal = await loadPrincipal(scope, b.parties.contractor);
      const sheet = JobSheet.parse(
        await jobSheet(scope, principal!, jobId, new Date('2026-10-10T10:00:00Z')),
      );
      expect(sheet.scope.summary).toBe(pack.scopeSummary);
      expect(sheet.materials).toEqual([]);
    });
    expect(await withBusiness(t.db, businesses.second, (scope) => loadJobs(scope, [jobId]))).toEqual(
      new Map(),
    );
  },
);

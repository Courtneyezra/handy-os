// Intent: a moved-over line filed to two trades keeps both through a saved agent redraft under a fresh
// key, the desk's form for it, a preview and a send, and loses them when Ben retitles the work. Scripted
// model, embedded database, no network: it runs with every check.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  importedLinesToRefile,
  loadManualStanding,
  loadQuoteVersion,
  manualQuoteJobsOf,
  previewManualQuote,
  recordImportedQuote,
  refileImportedLine,
  startManualQuote,
} from '@handy-os/quoting';
import { draftWithQuoteAgent } from '../../apps/worker/src/quote-agent-lane';

const NOW = new Date('2026-11-04T10:00:00Z');
const by = systemActor('test');
let t: TestDatabase;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

it('keeps both trades of a re-filed draft import through redraft, desk form, preview and send, and drops them on a retitle', async () => {
  const words = 'Replace the electric shower in the bathroom';
  const handyman = await addTestHandyman(t.db, seeded.first, { skills: ['general'], now: NOW, days: [] });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by }, NOW),
  );
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
  const imported = await withBusiness(t.db, seeded.first, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:desk-redraft:${jobId}`,
      standing: 'draft',
      lines: [
        { description: words, category: 'other', minutes: 120, labourPence: 12000, materialsPence: 3000 },
      ],
      depositPence: 0,
      by,
    }),
  );
  const [line] = await withBusiness(t.db, seeded.first, importedLinesToRefile);
  await withBusiness(t.db, seeded.first, (scope) =>
    refileImportedLine(scope, {
      lineId: line!.lineId,
      category: 'bathroom_fitting',
      subcategories: ['shower_screens', 'sockets_switches'],
      by,
    }),
  );
  const filingOf = async (versionId: string) =>
    (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!.lines.map(
      (l) => [l.lineKey, l.description, l.category, l.subcategories] as const,
    );
  const importedKey = (await filingOf(imported.versionId))[0]![0];

  // The agent redrafts the work under a fresh key and names only one of its trades.
  const redraft = await draftWithQuoteAgent(
    t.db,
    seeded.first,
    { jobId, intakeLines: [{ lineKey: 'line_1', title: words }], sourceVersionId: imported.versionId },
    {
      client: new FakeModelClient({
        specialist: () => ({
          lines: [
            {
              line_key: 'line_1',
              description: words,
              hours: 2,
              category: 'bathroom_fitting',
              subcategory: 'shower_screens',
              materials: [],
              confidence: 0.9,
              assumptions: [],
              not_included: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: words,
        }),
      }),
      now: () => NOW,
    },
  );
  expect(redraft.drafted?.versionId).toBeTruthy();
  expect(redraft.drafted!.versionId).not.toBe(imported.versionId);
  expect(await filingOf(redraft.drafted!.versionId)).toEqual([
    ['line_1', words, 'bathroom_fitting', ['shower_screens', 'sockets_switches']],
  ]);
  expect(importedKey).not.toBe('line_1');

  // The desk's form is built from the stored redraft; sent as it stands, both trades are kept.
  const standing = await withBusiness(t.db, seeded.first, (scope) => loadManualStanding(scope, jobId));
  const form = manualQuoteJobsOf(standing!.version!);
  expect(form[0]).toMatchObject({ lineKey: 'line_1', subcategories: ['shower_screens', 'sockets_switches'] });
  const send = async (jobs: typeof form) => {
    const request = { jobs };
    const preview = await previewManualQuote(t.db, seeded.first, {
      jobId,
      byPartyId: seeded.first.parties.operator,
      request,
    });
    return startManualQuote(t.db, seeded.first, {
      jobId,
      byPartyId: seeded.first.parties.operator,
      request,
      previewKey: preview.previewKey,
    });
  };
  const sent = await send(form);
  expect(sent.versionId).not.toBe(redraft.drafted!.versionId);
  expect(await filingOf(sent.versionId)).toEqual([
    ['line_1', words, 'bathroom_fitting', ['shower_screens', 'sockets_switches']],
  ]);

  // New words under the same key are other work: neither trade stays, whatever the form still holds.
  const retitled = await send([{ ...form[0]!, title: 'Replace the bathroom extractor fan', minutes: 90 }]);
  expect(retitled.versionId).not.toBe(sent.versionId);
  expect(await filingOf(retitled.versionId)).toEqual([
    ['line_1', 'Replace the bathroom extractor fan', 'bathroom_fitting', []],
  ]);
});

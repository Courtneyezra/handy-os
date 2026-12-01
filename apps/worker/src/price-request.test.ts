/** The inbound price request reaches a durable draft sent at Handy's price or Ben's exception. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  boundedScope,
  FakeModelClient,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { listOpenExceptions, openCaseFileOf, saveCaseFile, resolveException } from '@handy-os/desk';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { draftScopedQuote } from './quote-draft';
import { workDeskQueue } from './desk-worker';

let t: TestDatabase;
let seeded: SeededBusinesses;
const NOW = new Date('2026-10-06T09:00:00Z');
const BY = systemActor('test-price-request');
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function journey(phone: string, draftSucceeds: boolean) {
  const providers = createFakeProviders();
  const client = new FakeModelClient({
    router: () => routerReading({ turnKind: 'question' }),
    specialist: ({ system }) =>
      system.includes('lines of a quote')
        ? {
            lines: [
              {
                title: 'Remove TV bracket',
                category: 'tv_mounting',
                qty: 1,
                detail: null,
                assumptions: [],
                notIncluded: [],
              },
            ],
            missing: [],
          }
        : scopingReading({
            facts: [
              { key: 'job_type', value: 'remove TV bracket' },
              { key: 'location', value: 'NG9 2AB' },
            ],
            assessment: {
              ...boundedScope,
              lines: [{ ...boundedScope.lines[0]!, task: 'Remove TV bracket', category: 'tv_mounting' }],
            },
            answeredSubjects: ['job', 'postcode'],
          }),
    composer: () => composerWrites("I'll get a price sorted for you."),
  });
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: phone,
      to: seeded.first.businessPhone,
      body: 'Remove TV bracket, NG9 2AB. Just need a price.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error('turn missing');
  const errors: unknown[] = [];
  const pass = await workDeskQueue(t.db, seeded.first, {
    providers,
    onError: (error) => errors.push(error),
    now: () => NOW,
    quietMs: 0,
    locatePostcode: () => TEST_CENTRE,
    desk: {
      client,
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
      },
      quoting: {
        jobIdOf: () => null,
        draft: {
          draft: (input) => {
            if (!draftSucceeds) throw new Error('scripted draft failure');
            return draftScopedQuote(
              t.db,
              seeded.first,
              { ...input, location: TEST_CENTRE },
              {
                llm: createFakeModel(),
                runner: createFakeRunner(async (call) => {
                  await call('submit_build', {
                    lines: [{ lineIndex: 0, time: { minutes: 30, confidence: 'high' } }],
                  });
                }),
                retryDelayMs: 0,
              },
            );
          },
        },
      },
    },
  });
  expect(errors).toEqual([]);
  expect(pass.turns.every((turn) => turn.outcome.outcome !== 'failed')).toBe(true);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
  if (!kept) throw new Error('case file missing');
  return { kept, providers };
}

it("produces a real draft and sends Handy's price with nobody approving it, without the soft call delaying it", async () => {
  // Ben has vetted a handyman who mounts TVs near the job, so Handy's price has someone to go to.
  const partyId = await addTestHandyman(t.db, seeded.first, { skills: ['tv_mounting'], now: NOW });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  const { kept, providers } = await journey('+447700900830', true);
  expect(kept.file.job.quoteRef).toBeTruthy();
  const versions = await t.admin<{ id: string; status: string; approved_by: string | null }>(
    'select id, status, approved_by from quote_versions where quote_id=$1',
    [kept.file.job.quoteRef],
  );
  expect(versions).toHaveLength(1);
  expect(versions[0]).toMatchObject({ status: 'approved', approved_by: 'agent:picks' });
  const queued = await t.admin<{ id: string }>(
    "select id from queue.jobs where type='quote.send_link' and payload->>'versionId'=$1",
    [versions[0]!.id],
  );
  expect(queued).toHaveLength(1);
  expect(
    await t.admin("select id from queue.jobs where type='handyman.notify' and payload->>'jobId'=$1", [
      kept.jobId,
    ]),
  ).toHaveLength(0);
  expect(providers.messaging.sent.map((message) => message.body).join(' ')).toMatch(/quote.*checked/i);
  expect(kept.file.callOffer).toBeUndefined();
});

it('keeps a failed draft visible with Ben across saves until resolved', async () => {
  const { kept, providers } = await journey('+447700900831', false);
  expect(kept.file.job.quoteRef).toBeNull();
  expect(providers.messaging.sent.map((message) => message.body).join(' ')).toMatch(/quick check.*price/i);
  const exception = (await withBusiness(t.db, seeded.first, listOpenExceptions)).find(
    (row) => row.jobId === kept.jobId && row.reason === 'quote_needs_review',
  )!;
  expect(exception).toMatchObject({ assignee: 'desk', raisedAt: NOW });
  const saved = await withBusiness(t.db, seeded.first, (scope) =>
    saveCaseFile(scope, kept, { by: BY, now: new Date(NOW.getTime() + 3 * 3_600_000) }),
  );
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).find((row) => row.id === exception.id),
  ).toMatchObject({ assignee: 'desk', raisedAt: NOW });
  expect(
    await t.admin("select id from events where subject_id=$1 and type='exception.reassigned'", [
      exception.id,
    ]),
  ).toHaveLength(0);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await resolveException(scope, { key: exception.key, resolution: 'cleared', by: BY });
    await saveCaseFile(scope, saved, { by: BY });
  });
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).some((row) => row.id === exception.id),
  ).toBe(false);
});

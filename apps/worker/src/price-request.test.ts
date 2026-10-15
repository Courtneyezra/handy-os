/** The inbound price request reaches a durable draft/offer or Ben's timed exception. */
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
import {
  listOpenExceptions,
  openCaseFileOf,
  saveCaseFile,
  resolveException,
  QUOTE_REVIEW_TIMEOUT_MS,
} from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { addTestHandyman, createFakeNotifier, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { queueHandlers } from './handlers';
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

async function journey(phone: string, coverage: boolean) {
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
    locatePostcode: () => (coverage ? TEST_CENTRE : null),
    desk: {
      client,
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
      },
      quoting: {
        jobIdOf: () => null,
        draft: {
          draft: (input) =>
            draftScopedQuote(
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
            ),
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

it('produces a real draft and starts an eligible handyman offer without the soft call delaying it', async () => {
  await addTestHandyman(t.db, seeded.first, { skills: ['tv_mounting'], now: NOW });
  const { kept, providers } = await journey('+447700900830', true);
  expect(kept.file.job.quoteRef).toBeTruthy();
  const drafts = await t.admin<{ id: string }>(
    "select id from quote_versions where quote_id=$1 and status='draft'",
    [kept.file.job.quoteRef],
  );
  expect(drafts).toHaveLength(1);
  const queued = await t.admin<{ id: string; payload: { jobId: string; versionId: string } }>(
    "select id, payload from queue.jobs where type='offer.start' and payload->>'jobId'=$1",
    [kept.jobId],
  );
  expect(queued).toHaveLength(1);
  const handlers = queueHandlers({
    db: t.db,
    notifier: createFakeNotifier(),
    payments: createFakePaymentProvider(),
  });
  const work = {
    ...queued[0]!,
    businessId: seeded.first.businessId,
    type: 'offer.start' as const,
    attempt: 1,
  };
  await handlers['offer.start'](work, NOW);
  await handlers['offer.start'](work, NOW);
  expect(await t.admin('select id from offers where job_id=$1', [kept.jobId])).toHaveLength(1);
  expect(providers.messaging.sent.map((message) => message.body).join(' ')).toMatch(
    /quote.*handyman.*checked/i,
  );
  expect(kept.file.callOffer).toBeUndefined();
});

it('keeps failed coverage visible, preserves its clock on save, and escalates only while open', async () => {
  const { kept, providers } = await journey('+447700900831', false);
  expect(kept.file.job.quoteRef).toBeNull();
  expect(providers.messaging.sent.map((message) => message.body).join(' ')).toMatch(/check.*Ben.*price/i);
  const exception = (await withBusiness(t.db, seeded.first, listOpenExceptions)).find(
    (row) => row.jobId === kept.jobId && row.reason === 'quote_needs_review',
  )!;
  expect(exception).toMatchObject({ assignee: 'desk', raisedAt: NOW });
  const saved = await withBusiness(t.db, seeded.first, (scope) =>
    saveCaseFile(scope, kept, { by: BY, now: new Date(NOW.getTime() + 60_000) }),
  );
  const clocks = await t.admin<{ id: string; payload: { exceptionId: string }; run_at: Date }>(
    "select id, payload, run_at from queue.jobs where type='quote.review_due' and payload->>'exceptionId'=$1",
    [exception.id],
  );
  expect(clocks).toHaveLength(1);
  const due = new Date(NOW.getTime() + QUOTE_REVIEW_TIMEOUT_MS);
  expect(new Date(clocks[0]!.run_at)).toEqual(due);
  const handlers = queueHandlers({
    db: t.db,
    notifier: createFakeNotifier(),
    payments: createFakePaymentProvider(),
  });
  const work = {
    ...clocks[0]!,
    businessId: seeded.first.businessId,
    type: 'quote.review_due' as const,
    attempt: 1,
  };
  await handlers['quote.review_due'](work, new Date(due.getTime() - 1));
  await handlers['quote.review_due']({ ...work, businessId: seeded.second.businessId }, due);
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).find((row) => row.id === exception.id)
      ?.assignee,
  ).toBe('desk');
  await handlers['quote.review_due'](work, due);
  await handlers['quote.review_due'](work, due);
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).find((row) => row.id === exception.id)
      ?.assignee,
  ).toBe('founder');
  expect(
    await t.admin("select id from events where subject_id=$1 and type='exception.reassigned'", [
      exception.id,
    ]),
  ).toHaveLength(1);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await resolveException(scope, { key: exception.key, resolution: 'cleared', by: BY });
    await saveCaseFile(scope, saved, { by: BY });
  });
  await handlers['quote.review_due'](work, due);
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).some((row) => row.id === exception.id),
  ).toBe(false);
});

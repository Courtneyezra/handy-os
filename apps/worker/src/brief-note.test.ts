/**
 * Ben's morning note on the queue: the brief's figures go in, the agent's checked sentences are
 * stored once for the London day with their event, and a note the check refuses is never stored.
 * The model is scripted; no live model is called.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents';
import type { BriefNoteFigures } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { readBriefNote } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const NOW = new Date('2026-11-20T08:05:00Z');
const FIGURES: BriefNoteFigures = {
  needsYou: 4,
  kinds: [
    { kind: 'unassigned', count: 1 },
    { kind: 'complaint', count: 3 },
  ],
  overnight: { enquiries: 2, scoped: 2, waiting: 0 },
  today: { jobs: 1, everyOneHasAHandyman: true },
};
const GOOD = {
  overnight: '2 new enquiries came in overnight and the desk has scoped both.',
  today: '1 job is on today and it has its handyman.',
  needsYou: '4 things could do with you: 3 complaints and 1 job nobody has taken.',
};

const ask = (business: { businessId: string }, day: string, figures = FIGURES) =>
  withBusiness(t.db, business, (scope) =>
    enqueueJob(scope, { type: 'brief.note', payload: { day, figures }, dedupeKey: `brief.note:${day}` }, NOW),
  );

const worker = (client: FakeModelClient | null, at: Date = NOW) =>
  createWorker({
    db: t.db,
    handlers: queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider({ now: () => NOW }),
      ...(client ? { briefNote: { client } } : {}),
    }),
    clock: () => at,
    retryDelayMs: () => 60_000,
  });

const noteEvents = (businessId: string, day: string) =>
  t.admin<{ payload: unknown; idempotency_key: string; actor: string }>(
    `select payload, idempotency_key, actor from events where business_id = $1 and type = 'brief.note_written' and payload->>'day' = $2`,
    [businessId, day],
  );

const read = (business: { businessId: string }, day: string) =>
  withBusiness(t.db, business, (scope) => readBriefNote(scope, day));

it('writes the day’s note once, with an event that carries no words', async () => {
  const client = new FakeModelClient({ composer: () => GOOD });
  expect(await ask(seeded.first, '2026-11-20')).toEqual({ enqueued: true });
  // The brief is read again before the worker gets to it: still one job for the day.
  expect(await ask(seeded.first, '2026-11-20')).toEqual({ enqueued: false });
  expect(await worker(client).runDue()).toMatchObject({ done: 1, retried: 0, dead: 0 });

  const note = await read(seeded.first, '2026-11-20');
  expect(note).toMatchObject({
    day: '2026-11-20',
    sentences: [GOOD.overnight, GOOD.today, GOOD.needsYou],
    figures: FIGURES,
  });
  expect(client.calls).toHaveLength(1);
  // The model saw counts and kinds in plain words: no id, no name.
  expect(client.calls[0]!.user).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);

  const events = await noteEvents(seeded.first.businessId, '2026-11-20');
  expect(events).toHaveLength(1);
  expect(events[0]!.actor).toBe('agent:brief_note');
  expect(events[0]!.idempotency_key).toBe(`brief.note:${seeded.first.businessId}:2026-11-20`);
  expect(Object.keys(events[0]!.payload as object).sort()).toEqual(['day', 'model']);

  // The other business has none: the note is its business's own.
  expect(await read(seeded.second, '2026-11-20')).toBeNull();
});

it('discards a note whose numbers are not the brief’s, and stores nothing', async () => {
  const client = new FakeModelClient({ composer: () => ({ ...GOOD, needsYou: '5 things need you.' }) });
  await ask(seeded.first, '2026-11-21');
  expect(await worker(client).runDue()).toMatchObject({ done: 1, dead: 0 });
  expect(client.calls).toHaveLength(2);
  expect(await read(seeded.first, '2026-11-21')).toBeNull();
  expect(await noteEvents(seeded.first.businessId, '2026-11-21')).toHaveLength(0);
  // One job per day: a later read of the brief does not ask again.
  expect(await ask(seeded.first, '2026-11-21')).toEqual({ enqueued: false });
});

it('tries again when the provider gives no answer', async () => {
  let down = true;
  const client = new FakeModelClient({ composer: () => (down ? { error: 'timeout' } : GOOD) });
  await ask(seeded.first, '2026-11-22');
  expect(await worker(client).runDue()).toMatchObject({ done: 0, retried: 1 });
  expect(await read(seeded.first, '2026-11-22')).toBeNull();
  down = false;
  expect(await worker(client, new Date(NOW.getTime() + 120_000)).runDue()).toMatchObject({ done: 1 });
  expect((await read(seeded.first, '2026-11-22'))?.sentences[0]).toBe(GOOD.overnight);
});

it('with no model configured the work is retried, not lost', async () => {
  await ask(seeded.second, '2026-11-23');
  expect(await worker(null).runDue()).toMatchObject({ done: 0, retried: 1 });
});

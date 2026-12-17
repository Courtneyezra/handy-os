/**
 * Retries lost to a deploy overlap reach Ben. Intent (a reported defect: an older worker discards the
 * newer retry kinds with nobody told): the new worker finds the retry jobs marked dead as "not in the
 * queue vocabulary" and runs their dead handlers, and cards any kept message still pending past the
 * retry window, so no message is lost silently. A price draft's discarded retry is proved with the
 * desk that queues it, in ./model-retry.test.ts.
 *
 * The messages are kept by the producer the API calls. The discarded row is written as the worker
 * before commit e66e9f32 leaves it (apps/worker/src/queue.ts at its parent: dead at its first claim,
 * no dead handler). The customers are invented, on Ofcom drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { keepInboundForRetry, retryInboundReceipt } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  refuseInserts,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, readCommunicationRecovery, resolveException } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { cardOverdueReceipts, sweepLostRetries } from './lost-retries';
import { createWorker } from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());
// Each test starts with no kept message waiting and no job to claim or recover.
beforeEach(async () => {
  const waiting = await t.admin<{ id: string; business_id: string }>(
    `select id, business_id from inbound_receipts where status = 'pending'`,
  );
  for (const row of waiting) await retryInboundReceipt(t.db, { businessId: row.business_id }, row.id);
  await t.admin(`delete from queue.jobs`);
});

const ARRIVED = new Date('2026-12-01T09:00:00Z');
const MINUTE = 60_000;
const after = (ms: number) => new Date(ARRIVED.getTime() + ms);
const WORDS = 'Water is coming through the kitchen ceiling.';

let phones = 700;
/** Every sweep that should go through says nothing failed. */
const unexpected = (error: unknown) => {
  throw error;
};

/** The API could not take a WhatsApp message in, so it kept it and queued its retry. */
async function kept(business: SeededBusiness = seeded.first) {
  const phone = `+447700900${++phones}`;
  const providerMessageId = `SM${randomUUID().replaceAll('-', '')}`;
  await keepInboundForRetry(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: phone,
      to: business.businessPhone,
      body: WORDS,
      providerMessageId,
      profileName: 'Karen Doyle',
    },
    new Error('the database was away'),
    { now: () => ARRIVED },
  );
  const [row] = await t.admin<{ id: string }>(
    `select id from inbound_receipts where provider_message_id = $1`,
    [providerMessageId],
  );
  return { receiptId: row!.id, phone, providerMessageId };
}

const jobOf = async (receiptId: string) =>
  (
    await t.admin<{ status: string; attempts: number; last_error: string | null }>(
      `select status, attempts, last_error from queue.jobs
        where type = 'inbound.message.retry' and payload->>'receiptId' = $1`,
      [receiptId],
    )
  )[0];

const endJob = (receiptId: string, attempts: number, error: string) =>
  t.admin(
    `update queue.jobs set status = 'dead', attempts = $2, finished_at = $3, locked_until = null, last_error = $4
      where type = 'inbound.message.retry' and payload->>'receiptId' = $1`,
    [receiptId, attempts, after(30_000), error],
  );

const DISCARDED = 'Error: inbound.message.retry is not in the queue vocabulary';
const discard = (receiptId: string) => endJob(receiptId, 1, DISCARDED);

const receiptStatus = async (receiptId: string) =>
  (await t.admin<{ status: string }>(`select status from inbound_receipts where id = $1`, [receiptId]))[0]!
    .status;

const cardsFor = (receiptId: string, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, async (scope) =>
    Promise.all(
      (await listOpenExceptions(scope))
        .filter((row) => row.kind === 'held' && row.context.recovery?.sourceId === receiptId)
        .map(async (row) => {
          if (row.kind !== 'held') throw new Error('not a held card');
          return {
            key: row.key,
            context: row.context,
            recovery: await readCommunicationRecovery(scope, row),
          };
        }),
    ),
  );

function productionWorker(now: () => Date) {
  const errors: unknown[] = [];
  const worker = createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider() }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
    onError: (error) => errors.push(error),
  });
  return { worker, errors };
}

it('cards a message whose retry an older worker discarded, once, with no words on the stored card', async () => {
  const message = await kept();
  await discard(message.receiptId);
  const { worker, errors } = productionWorker(() => after(2 * MINUTE));

  expect(await worker.recoverDiscarded()).toBe(1);

  const [card, ...more] = await cardsFor(message.receiptId);
  expect(more).toEqual([]);
  expect(card!.recovery).toMatchObject({
    failureKind: 'inbound_not_recorded',
    attempts: 1,
    originalMessage: WORDS,
  });
  // The stored card holds ids and state; the words are read from the erasable receipt when it is shown.
  for (const personal of [WORDS, message.phone, 'Karen'])
    expect(JSON.stringify(card!.context)).not.toContain(personal);
  expect(await receiptStatus(message.receiptId)).toBe('failed');
  expect(await jobOf(message.receiptId)).toEqual({
    status: 'dead',
    attempts: 1,
    last_error: `${DISCARDED}; its dead handler has since run`,
  });

  // The recovery is a rule's action on the record, apart from the work's own.
  expect(
    await t.admin(
      `select e.payload from events e join queue.jobs q on e.idempotency_key = 'rule.acted:' || q.id::text || ':recovered'
        where q.payload->>'receiptId' = $1`,
      [message.receiptId],
    ),
  ).toEqual([{ payload: { rule: 'inbound.message.retry', skill: 'scoping', phase: 'recovered' } }]);

  // Ben closes it; a later sweep does not bring it back.
  await withBusiness(t.db, seeded.first, (scope) =>
    resolveException(scope, {
      key: card!.key,
      resolution: 'cleared',
      by: systemActor('test'),
      at: after(3 * MINUTE),
    }),
  );
  expect(await worker.recoverDiscarded()).toBe(0);
  expect(await cardsFor(message.receiptId)).toEqual([]);
  expect(errors).toEqual([]);
});

it('leaves a job dead for any other reason, and another kind the older worker discarded', async () => {
  const message = await kept();
  await endJob(message.receiptId, 5, 'DatabaseError: No space left on device');
  const other = `test:${randomUUID()}`;
  await t.admin(
    `insert into queue.jobs (business_id, type, payload, dedupe_key, status, run_at, attempts, max_attempts, last_error, finished_at)
     values ($1, 'checkout.expire', $2, $3, 'dead', $4, 1, 8, 'Error: checkout.expire is not in the queue vocabulary', $4)`,
    [seeded.first.businessId, JSON.stringify({ checkoutId: randomUUID() }), other, ARRIVED],
  );
  const { worker, errors } = productionWorker(() => after(2 * MINUTE));

  expect(await worker.recoverDiscarded()).toBe(0);
  expect(await cardsFor(message.receiptId)).toEqual([]);
  expect((await jobOf(message.receiptId))!.last_error).toBe('DatabaseError: No space left on device');
  expect(errors).toEqual([]);
});

it('takes a discarded job again when its card could not be written', async () => {
  const message = await kept();
  await discard(message.receiptId);
  const { worker, errors } = productionWorker(() => after(2 * MINUTE));

  const lift = await refuseInserts(t, 'exceptions', 'true');
  try {
    expect(await worker.recoverDiscarded()).toBe(0);
  } finally {
    await lift();
  }
  expect(errors).toHaveLength(1);
  expect((await jobOf(message.receiptId))!.last_error).toBe(DISCARDED);
  expect(await receiptStatus(message.receiptId)).toBe('pending');

  expect(await worker.recoverDiscarded()).toBe(1);
  expect(await cardsFor(message.receiptId)).toHaveLength(1);
});

// Five tries, the first 30 seconds after the failure and then 30 s, 1, 2 and 4 minutes apart.
const WINDOW = 8 * MINUTE;

it('cards a message pending past the retry window with no try left, and not before', async () => {
  const message = await kept();
  await endJob(message.receiptId, 3, 'Error: the payload is not a inbound.message.retry payload');
  const sweep = (now: Date) => cardOverdueReceipts(t.db, seeded.first, { now, onError: unexpected });

  expect(await sweep(after(WINDOW))).toEqual([]);
  expect(await cardsFor(message.receiptId)).toEqual([]);

  expect(await sweep(after(WINDOW + 1))).toEqual([message.receiptId]);
  expect(await sweep(after(WINDOW + MINUTE))).toEqual([]);
  const cards = await cardsFor(message.receiptId);
  expect(cards.map((card) => card.recovery)).toMatchObject([
    { failureKind: 'inbound_not_recorded', attempts: 3, originalMessage: WORDS },
  ]);
  expect(await receiptStatus(message.receiptId)).toBe('failed');
});

it('cards an overdue message that has no job at all', async () => {
  const message = await kept();
  await t.admin(`delete from queue.jobs where payload->>'receiptId' = $1`, [message.receiptId]);

  expect(
    await cardOverdueReceipts(t.db, seeded.first, { now: after(60 * MINUTE), onError: unexpected }),
  ).toEqual([message.receiptId]);
  expect((await cardsFor(message.receiptId)).map((card) => card.recovery?.attempts)).toEqual([1]);
});

// A worker that was down comes back to old messages whose tries have not run: they still can.
it('leaves an old message with a try still queued to the queue, which takes it in', async () => {
  const message = await kept();
  const now = after(60 * MINUTE);

  expect(await cardOverdueReceipts(t.db, seeded.first, { now, onError: unexpected })).toEqual([]);
  expect(await cardsFor(message.receiptId)).toEqual([]);

  expect(await retryInboundReceipt(t.db, seeded.first, message.receiptId, { now: () => now })).toMatchObject({
    outcome: 'recorded',
  });
});

it("one sweep cards the discarded and the overdue, each once, and only its business's overdue", async () => {
  const discarded = await kept();
  await discard(discarded.receiptId);
  const orphaned = await kept();
  await endJob(orphaned.receiptId, 2, 'Error: the payload is not a inbound.message.retry payload');
  const elsewhere = await kept(seeded.second);
  await endJob(elsewhere.receiptId, 2, 'Error: the payload is not a inbound.message.retry payload');
  const now = after(60 * MINUTE);
  const { worker, errors } = productionWorker(() => now);

  for (let pass = 0; pass < 2; pass++)
    await sweepLostRetries(t.db, seeded.first, { worker, now, onError: unexpected });

  const attempts = async (receiptId: string) =>
    (await cardsFor(receiptId)).map((card) => card.recovery?.attempts);
  expect(await attempts(discarded.receiptId)).toEqual([1]);
  expect(await attempts(orphaned.receiptId)).toEqual([2]);
  expect(await cardsFor(elsewhere.receiptId, seeded.second)).toEqual([]);
  expect(await receiptStatus(elsewhere.receiptId)).toBe('pending');
  expect(errors).toEqual([]);
});

it('goes on to the next overdue message when one cannot be carded', async () => {
  const stuck = await kept();
  await endJob(stuck.receiptId, 2, 'Error: the payload is not a inbound.message.retry payload');
  const next = await kept();
  await endJob(next.receiptId, 2, 'Error: the payload is not a inbound.message.retry payload');
  const errors: unknown[] = [];

  const lift = await refuseInserts(t, 'exceptions', `new.public_key like '%${stuck.receiptId}'`);
  try {
    expect(
      await cardOverdueReceipts(t.db, seeded.first, {
        now: after(60 * MINUTE),
        onError: (error) => errors.push(error),
      }),
    ).toEqual([next.receiptId]);
  } finally {
    await lift();
  }
  expect(errors).toHaveLength(1);
  expect(await receiptStatus(stuck.receiptId)).toBe('pending');
});

it('keeps a discarded retry’s card and its recovery mark when the record of the recovery is refused', async () => {
  const message = await kept();
  await discard(message.receiptId);
  await t.admin(
    `create function refuse_recovery_record() returns trigger language plpgsql as $$
       begin if new.type = 'rule.acted' then raise exception 'refused'; end if; return new; end $$`,
  );
  await t.admin(
    `create trigger refuse_recovery_record before insert on events for each row execute function refuse_recovery_record()`,
  );
  const { worker, errors } = productionWorker(() => after(2 * MINUTE));
  try {
    expect(await worker.recoverDiscarded()).toBe(1);
  } finally {
    await t.admin(`drop trigger refuse_recovery_record on events`);
    await t.admin(`drop function refuse_recovery_record()`);
  }
  expect(await cardsFor(message.receiptId)).toHaveLength(1);
  expect(await jobOf(message.receiptId)).toMatchObject({
    last_error: `${DISCARDED}; its dead handler has since run`,
  });
  expect(errors).toHaveLength(1);
});

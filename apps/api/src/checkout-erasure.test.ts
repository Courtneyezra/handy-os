import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor, QUOTE_PAGE_ROUTES } from '@handy-os/contracts';
import { eraseParty } from '@handy-os/compliance';
import { seedCustomerHistory } from '@handy-os/compliance/testing';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { createQuotePageRoutes } from './quote-page';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';

const NOW = new Date('2026-10-06T10:00:00Z');
const ACTOR = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

async function fixture(index: number) {
  const files = memoryObjectStore({ durability: 'stored' });
  const history = await seedCustomerHistory(t.db, seeded.first.businessId, {
    name: 'Aster Fenwick',
    phone: `+44770090086${index}`,
    email: `aster${index}@example.invalid`,
    street: `${50 + index} Imaginary Lane`,
    postcode: 'DE72 3ZZ',
    at: NOW,
    files,
  });
  const business = {
    ...seeded.first,
    propertyId: history.propertyId,
    parties: { ...seeded.first.parties, customer: history.partyId },
  };
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const quote = await seedQuoteFixture(t.db, business, { handyman });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'test-secret',
    publicBaseUrl: 'https://api.example.invalid',
    webBaseUrl: 'https://web.example.invalid',
    now: () => NOW,
  });
  const checkout = () =>
    routes(
      new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', quote.token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          day: '2026-10-07',
          slot: 'am',
          paymentOption: 'deposit_then_balance',
          startWithinCancellationPeriod: true,
        }),
      }),
    );
  const ask = { partyId: history.partyId, verifiedBy: 'written' as const, by: ACTOR, now: NOW };
  return { files, history, quote, checkout, ask };
}

it('refuses erasure while a payable checkout is open without deleting personal data', async () => {
  const f = await fixture(0);
  expect((await f.checkout()).status).toBe(200);
  const before = await t.admin('select status, provider_reference from checkouts where job_id = $1', [
    f.quote.jobId,
  ]);
  const filesBefore = await f.files.get(f.history.documents.photo.storageKey);
  expect(await eraseParty(t.db, seeded.first, f.ask, { files: f.files })).toEqual({
    outcome: 'refused',
    reason: 'work_in_hand',
  });
  expect(await f.files.get(f.history.documents.photo.storageKey)).toEqual(filesBefore);
  expect(await t.admin('select erased_at from parties where id = $1', [f.history.partyId])).toEqual([
    { erased_at: null },
  ]);
  expect(
    await t.admin('select status, provider_reference from checkouts where job_id = $1', [f.quote.jobId]),
  ).toEqual(before);
});

it('refuses checkout between erasure request opening and deletion, and after erasure', async () => {
  const f = await fixture(1);
  let transactions = 0;
  const db = new Proxy(t.db, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver);
      return async (...args: Parameters<typeof target.transaction>) => {
        const result = await target.transaction(...args);
        transactions += 1;
        if (transactions === 1) {
          expect(
            await t.admin('select id from erasure_requests where party_id = $1 and completed_at is null', [
              f.history.partyId,
            ]),
          ).toHaveLength(1);
          const refused = await f.checkout();
          expect(refused.status).toBe(409);
          expect(await refused.json()).toEqual({ error: 'quote_changed' });
          expect(await t.admin('select id from checkouts where job_id = $1', [f.quote.jobId])).toEqual([]);
          expect(await t.admin('select id from bookings where job_id = $1', [f.quote.jobId])).toEqual([]);
        }
        return result;
      };
    },
  });
  expect(await eraseParty(db, seeded.first, f.ask, { files: f.files })).toMatchObject({ outcome: 'erased' });
  const refused = await f.checkout();
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: 'quote_changed' });
  expect(await t.admin('select id from checkouts where job_id = $1', [f.quote.jobId])).toEqual([]);
});

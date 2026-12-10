/**
 * HAO-765 piece 1, as the worker runs it: a paper filed on a plan home reaches the landlord through the
 * queue and the production handler, the expiry notice follows the clock's queuing, and the day-21
 * reminder is skipped once the landlord has marked the entry updated. Everyone here is invented.
 */
import { createHash } from 'node:crypto';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor, type AddPaperRequest } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { addPaper, markEntryUpdated, preparePaper, queueExpiringPapers } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const BY = systemActor('home-paper-worker-test');
const ORIGIN = 'https://app.example.invalid';
const T0 = new Date('2026-12-04T10:00:00Z');
const DAY = 86_400_000;
const store = memoryObjectStore();
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let now = T0;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

const worker = () =>
  createWorker({
    db: t.db,
    handlers: queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      providers,
      webBaseUrl: ORIGIN,
    }),
    clock: () => now,
  });

async function filed(
  home: { landlordId: string; propertyId: string },
  paper: Omit<AddPaperRequest, 'documentId'>,
) {
  const bytes = Buffer.from(`%PDF-1.4 ${paper.kind}`);
  const granted = await withBusiness(t.db, business, (scope) =>
    preparePaper(
      scope,
      {
        ...home,
        by: BY,
        contentType: 'application/pdf',
        byteLength: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      store,
    ),
  );
  await store.receive(granted.url.split('/').pop()!, bytes, 'application/pdf');
  await withBusiness(t.db, business, (scope) =>
    addPaper(scope, { ...home, by: BY, ...paper, documentId: granted.documentId }, store, now),
  );
  return withBusiness(t.db, business, async (scope) => {
    const [row] = await scope.tx
      .select({ id: schema.homePapers.id })
      .from(schema.homePapers)
      .where(
        and(
          eq(schema.homePapers.businessId, scope.businessId),
          eq(schema.homePapers.documentId, granted.documentId),
        ),
      );
    return row!.id;
  });
}

describe('a plan home’s papers through the worker', () => {
  it('sends the filed message, the expiry notice after the clock queues it, and the day-21 reminder unless marked updated', async () => {
    const phone = '+447700900981';
    const home = await withBusiness(t.db, business, async (scope) => {
      const writing = { by: BY, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone,
        kind: 'landlord',
      });
      const house = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '981 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      return { landlordId: landlord.landlordId, propertyId: house.propertyId };
    });
    await joinedPlan(t.db, business, { landlordId: home.landlordId, propertyIds: [home.propertyId], at: T0 });
    const gas = await filed(home, { kind: 'gas_safety', issuedOn: '2026-12-01', dueOn: '2027-01-15' });
    const electrical = await filed(home, { kind: 'electrical', dueOn: '2031-12-01' });
    const sent = () => providers.messaging.sent.filter((m) => m.to.endsWith(phone)).map((m) => m.body);

    await worker().runDue();
    expect(sent().filter((body) => body.includes('we have kept the new'))).toHaveLength(2);

    await withBusiness(t.db, business, (scope) => queueExpiringPapers(scope, now));
    await worker().runDue();
    expect(sent().filter((body) => body.includes('runs out on 15 January 2027'))).toHaveLength(1);

    await withBusiness(t.db, business, (scope) =>
      markEntryUpdated(scope, { ...home, paperId: electrical, by: BY }, now),
    );
    now = new Date(T0.getTime() + 21 * DAY);
    await worker().runDue();
    const reminders = sent().filter((body) => body.includes('was added 21 days ago'));
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toContain('gas safety record');
    expect(gas).not.toBe(electrical);
  });
});

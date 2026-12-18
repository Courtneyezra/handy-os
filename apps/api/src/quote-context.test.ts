/**
 * What a quote page says in the customer's own words and from the business's own finished jobs: the
 * deadline they gave, a welcome back, and local proof by postcode district shown only at five or
 * more. All people and postcodes are invented. An embedded Postgres, no keys, no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUOTE_PAGE_ROUTES, QuotePageView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakePaymentProvider, createFakeDocumentStore, memoryObjectStore } from '@handy-os/money';
import { reissueHeldLink } from '@handy-os/quoting';
import { importPastJob } from '@handy-os/orchestration';
import { samplePhoto } from '@handy-os/orchestration/testing';
import { ERASED_WORDS } from '@handy-os/compliance';
import { addHome, addLandlord } from '@handy-os/identity';
import { eq } from 'drizzle-orm';
import { createQuotePageRoutes } from './quote-page';
import {
  givePostcodeOnly,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
} from './quote-fixtures';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
});
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_test_only',
    publicBaseUrl: `${API}/`,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
});

async function newcomerQuote() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = await seedFixtureCustomer(t.db, seeded.first, 'Nia Newcomer');
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman, customer });
  return { handyman, customer, ...fixture };
}

async function page(token: string) {
  const response = await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

const finish = (jobId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: jobId,
      payload: { from: 'quoted', to: 'done' },
      idempotencyKey: `test:done:${jobId}`,
    });
  });

const pastJobsIn = async (district: string, count: number) => {
  const photo = await samplePhoto(40, 30);
  return withBusiness(t.db, seeded.first, async (scope) => {
    for (let i = 0; i < count; i++) {
      const sourceRef = `past-${district}-${randomUUID()}`;
      await importPastJob(
        scope,
        {
          sourceRef,
          title: 'Rehang a gate',
          parts: [{ title: 'Rehang a gate' }],
          district,
          postedAt: NOW,
          files: [{ bytes: photo, contentType: 'image/jpeg', media: 'photo' as const }],
        },
        BY,
        memoryObjectStore(),
      );
    }
  });
};

describe('the customer’s own words and local proof on the quote page', () => {
  it('says nothing extra for a customer with no deadline, no history and no local work', async () => {
    const { token } = await newcomerQuote();
    expect((await page(token)).context).toBeUndefined();
  });

  it('quotes the deadline back as the customer gave it, and leaves out "no rush"', async () => {
    const { token, jobId } = await newcomerQuote();
    const set = (customerTimeframe: typeof schema.jobs.$inferInsert.customerTimeframe) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx.update(schema.jobs).set({ customerTimeframe }).where(eq(schema.jobs.id, jobId));
        await appendEvent(scope, {
          type: 'job.customer_timeframe_recorded',
          actor: BY,
          subjectId: jobId,
          payload: {},
          idempotencyKey: `test:timeframe:${randomUUID()}`,
          jobId,
        });
      });
    await set({ urgency: 'by_date', byDate: '2026-10-09', label: 'before my in-laws come on Friday' });
    expect((await page(token)).context?.deadline).toEqual({
      label: 'before my in-laws come on Friday',
      byDate: '2026-10-09',
    });
    await set({ urgency: 'flexible', byDate: null, label: 'No rush' });
    expect((await page(token)).context).toBeUndefined();
  });

  it.each([
    ['an undated time frame', { urgency: 'urgent', byDate: null, label: 'Wanted urgently' }],
    ['an erased label', { urgency: 'by_date', byDate: '2026-10-09', label: ERASED_WORDS }],
  ] as const)('does not send %s as the customer’s words', async (_name, timeframe) => {
    const { token, jobId } = await newcomerQuote();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ customerTimeframe: { ...timeframe } })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: BY,
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:timeframe:${randomUUID()}`,
        jobId,
      });
    });
    expect((await page(token)).context).toBeUndefined();
  });

  it('does not show a tenant’s words to the landlord on a repair handed over', async () => {
    // A repair is a landlord's job at a home they let: its tenant is attached only there.
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const tenantPhone = '+447700900981';
    const { landlord, home } = await withBusiness(t.db, seeded.first, async (scope) => {
      const landlord = await addLandlord(scope, {
        by: BY,
        createdFrom: 'staff',
        name: 'Robin Example',
        phone: '+447700900980',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        by: BY,
        createdFrom: 'staff',
        landlordId: landlord.landlordId,
        address: '5 Context Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Tess Tenant', phone: tenantPhone }],
      });
      return { landlord, home };
    });
    const { jobId } = await seedQuoteFixture(t.db, seeded.first, {
      handyman,
      customer: landlord.partyId,
    });
    const tenant = await withBusiness(t.db, seeded.first, async (scope) => {
      const [live] = await scope.tx
        .select({ id: schema.tenancies.tenantPartyId })
        .from(schema.tenancies)
        .where(eq(schema.tenancies.propertyId, home.propertyId));
      return live!.id;
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({
          propertyId: home.propertyId,
          tenantPartyId: tenant,
          customerTimeframe: {
            urgency: 'by_date',
            byDate: '2026-10-09',
            label: 'the boiler is out and I have a baby',
          },
        })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: BY,
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:timeframe:${randomUUID()}`,
        jobId,
      });
    });
    // The fixture's original property has a different seeded holder, so the link it made was held before verification: the desk's check renews it.
    const token = await withBusiness(t.db, seeded.first, (scope) =>
      reissueHeldLink(scope, { jobId, repair: true, by: BY }),
    );
    expect(token).not.toBeNull();
    expect((await page(token!)).context).toBeUndefined();
  });

  it('shows local proof only from five finished jobs in the job’s own district, rounded down to five', async () => {
    const { token, jobId, handyman, customer } = await newcomerQuote();
    await givePostcodeOnly(t.db, seeded.first, jobId, 'NG2 5AA');
    await pastJobsIn('NG3', 9);
    await pastJobsIn('NG2', 4);
    expect((await page(token)).context).toBeUndefined();
    // The business's own finished job, at a postcode stored with its space as the desk stores it.
    const finishedHere = await seedQuoteFixture(t.db, seeded.first, { handyman, customer });
    await givePostcodeOnly(t.db, seeded.first, finishedHere.jobId, 'NG2 7QT');
    expect((await page(token)).context).toBeUndefined();
    await finish(finishedHere.jobId);
    expect((await page(token)).context?.localProof).toEqual({ district: 'NG2', jobs: 5 });
    await pastJobsIn('NG2', 4);
    expect((await page(token)).context?.localProof).toEqual({ district: 'NG2', jobs: 5 });
    await pastJobsIn('NG2', 1);
    expect((await page(token)).context?.localProof).toEqual({ district: 'NG2', jobs: 10 });
  });

  it('welcomes a customer back only once the business has finished an earlier job for them', async () => {
    const { token, customer, handyman } = await newcomerQuote();
    expect((await page(token)).context?.returning).toBeUndefined();
    const earlier = await seedQuoteFixture(t.db, seeded.first, { handyman, customer });
    expect((await page(token)).context?.returning).toBeUndefined();
    await finish(earlier.jobId);
    expect((await page(token)).context?.returning).toBe(true);
  });
});

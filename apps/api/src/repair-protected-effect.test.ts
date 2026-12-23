/**
 * A manager's revocation reaching a repair while the payment provider is being asked on their link, over a
 * real PostgreSQL. The captain's words: "A revoked manager loses access at once". The route reads the
 * manager's right and keeps it held for the provider call, so a revocation that has not committed waits for
 * the call, and one that has committed stops it (the latter is `tenant-repair-booking.test.ts`). The
 * provider is a fake that waits for the test. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { receiveMessage } from '@handy-os/comms';
import { QUOTE_PAGE_ROUTES, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  handRepairToLandlord,
  partyForTypedPhone,
  revokeRole,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { memoryObjectStore, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { createQuoteLink, draftAgentQuote, judgeInstantPrice, recordTenantDays } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const DAY = '2026-12-08';
const BY = systemActor('repair-protected-effect');
const writing = { by: BY, createdFrom: 'staff' as const };
const HOME = { latitude: 52.9254, longitude: -1.2155 };

let pg: RealPostgres;
let business: SeededBusiness;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;

const scoped = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(pg.db, business, work);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  pg = await realPostgres('repair_protected_effect');
  business = (await seedTestBusinesses(pg.db)).first;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => new Date() });
  const joiner = await addTestHandyman(pg.db, business, {
    skills: ['door_fitting'],
    base: HOME,
    radiusMiles: 10,
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
    displayName: 'Sam Lowe',
  });
  await scoped(async (scope) => {
    await vetHandyman(scope, { partyId: joiner, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
    await addIdentifier(scope, {
      partyId: joiner,
      address: { kind: 'phone_e164', value: '+447700900983' },
      source: 'test',
      by: BY,
    });
  });
  app = createApp({
    auth: {
      db: pg.db,
      provider: createStubAuthProvider({}),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos: memoryObjectStore(),
    notices: { providers, now: () => new Date() },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'whsec_protected_effect_test_only',
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  } as Parameters<typeof createApp>[0]);
}, 300_000);
afterAll(async () => {
  if (pg) await pg.close();
  vi.useRealTimers();
});

/** A tenant's repair at their landlord's home, priced, with the landlord's link to it. */
async function aPricedRepair(n: number) {
  const landlordPhone = `+4477009009${n}`;
  const tenantPhone = `+4477009009${n + 1}`;
  const home = await scoped(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [{ name: 'Maya Example', phone: tenantPhone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const tenantPartyId = (
    await scoped((scope) =>
      partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: tenantPhone }),
    )
  ).partyId;
  for (const [from, body] of [
    [tenantPhone, "The back door won't close."],
    [landlordPhone, 'Hello, I have added my flat.'],
  ] as const) {
    const arrived = await receiveMessage(
      pg.db,
      business,
      { channel: 'whatsapp', from, to: business.businessPhone, body, providerMessageId: `SM${randomUUID()}` },
      { now: () => new Date() },
    );
    expect(arrived.outcome).toBe('recorded');
  }
  const jobId = await addTestJob(pg.db, business, {
    customerPartyId: tenantPartyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
  });
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set({ latitude: HOME.latitude, longitude: HOME.longitude, locationSource: 'postcode' })
      .where(
        and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, home.propertyId)),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: home.propertyId,
      payload: {},
      idempotencyKey: `protected-effect:property:${home.propertyId}`,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `protected-effect:moved:${jobId}`,
      jobId,
    });
    expect(await handRepairToLandlord(scope, { jobId, by: BY })).toBe(true);
    await recordTenantDays(scope, { jobId, days: [{ day: DAY, slot: 'am' }], by: BY });
  });
  const drafted = await draftAgentQuote(
    pg.db,
    business,
    {
      jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'line_1',
          description: 'Rehang the back door',
          category: 'door_fitting',
          minutes: 90,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'Rehang the back door',
      flexDays: {},
      attemptKey: `protected-effect:${jobId}`,
    },
    new Date(),
  );
  await scoped((scope) =>
    judgeInstantPrice(scope, {
      quoteId: drafted.quoteId,
      jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: [0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `protected-effect:${jobId}`,
      now: new Date(),
    }),
  );
  const { token } = await scoped((scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
  return { jobId, token, landlordPartyId: home.landlordPartyId };
}

const bookInstant = (token: string) =>
  app.request(`${API}${QUOTE_PAGE_ROUTES.bookInstant.replace(':token', token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day: DAY, slot: 'am', paymentOption: 'pay_in_full' }),
  });

/** Holds the fake provider's payment request until `release`, and counts the requests made. */
function holdTheProvider() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const inProvider = new Promise<void>((resolve) => (reached = resolve));
  const asked: string[] = [];
  const original = payments.requestPayment;
  payments.requestPayment = async (request) => {
    asked.push(request.idempotencyKey);
    reached();
    await gate;
    return original.call(payments, request);
  };
  return { release, inProvider, asked, restore: () => (payments.requestPayment = original) };
}

/** Polls the database until a revocation of a role is waiting on a lock, or gives up after ten seconds. */
async function revocationWaitingOnALock(): Promise<boolean> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await pg.admin(
      `select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and query like '%update "role_assignments"%'`,
    );
    if (waiting.length > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

describe('a revocation reaching a repair while the payment provider is being asked', () => {
  // Intent: "A revoked manager loses access at once". The right the route read is held for the provider call,
  // so a revocation that starts during it commits only after the call, and the link then opens nothing.
  it('waits for the provider call the manager’s link started, then stops everything after it', async () => {
    const repair = await aPricedRepair(31);
    const provider = holdTheProvider();
    let revoked = false;
    try {
      const booking = bookInstant(repair.token);
      await provider.inProvider;
      const revocation = scoped((scope) =>
        revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY }),
      ).then((result) => {
        revoked = true;
        return result;
      });
      const waited = await revocationWaitingOnALock();
      // The provider call is still in flight: the revocation is waiting on the right the route holds.
      const committedDuringTheCall = revoked;
      provider.release();
      const [answer, revocationResult] = await Promise.all([booking, revocation]);

      expect(waited).toBe(true);
      expect(committedDuringTheCall).toBe(false);
      expect(revocationResult).toEqual({ revoked: true });
      expect(provider.asked).toHaveLength(1);
      // The page the manager was shown before the revocation is not handed out after it: either the whole
      // answer is a refusal, or it is a payment page asked for while the right was still theirs.
      expect([200, 404]).toContain(answer.status);

      // Everything the kept link is asked for afterwards is refused, and the provider is not asked again.
      expect((await bookInstant(repair.token)).status).toBe(404);
      expect(provider.asked).toHaveLength(1);
    } finally {
      provider.release();
      provider.restore();
    }
  });
});

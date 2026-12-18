/**
 * The landlord offer form submitted again while another request holds the landlord's person (review of
 * the consent capture, rule O6): the form writes its note before anything else on the landlord, so
 * the note must wait for the person's lock like every other landlord write. A request that holds the
 * person and then asks for the landlord's row (a number confirmation does) would otherwise wait on the
 * form while the form waits on it. Two sessions on a real PostgreSQL, the real route; everyone is
 * invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { landlordOfferPath, type LandlordOfferAccepted } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { realPostgres, seedTestBusinesses, type RealPostgres } from '@handy-os/db/testing';
import { createStubAuthProvider, landlordWithPhone } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';

const ORIGIN = 'https://api.handy-os.example.invalid';
/** Longest the test waits for the second submission to queue behind the person's lock. */
const LOCK_WAIT_MS = 10_000;

let pg: RealPostgres;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  pg = await realPostgres('landlord_offer_lock');
  seeded = await seedTestBusinesses(pg.db);
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

const providers = createFakeProviders();
const submit = (mobile: string) =>
  createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: 'https://app.handy-os.example.invalid' },
    auth: {
      db: pg.db,
      now: () => new Date('2026-12-07T10:00:00Z'),
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  }).request(`${ORIGIN}${landlordOfferPath(seeded.first.businessId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      submissionId: randomUUID(),
      name: 'Pat Example',
      mobile,
      kind: 'landlord',
      homes: 2,
      callFirst: false,
      elapsedMs: 9000,
      marketingConsent: true,
    }),
  });

it('answers an offer form sent again while another request holds the person and then asks for the landlord’s row', async () => {
  const mobile = '07700 900871';
  const first = await submit(mobile);
  expect(first.status).toBe(200);
  const landlord = await withBusiness(pg.db, seeded.first, (scope) => landlordWithPhone(scope, mobile));

  let holds = () => {};
  let goes = () => {};
  const holding = new Promise<void>((resolve) => (holds = resolve));
  const go = new Promise<void>((resolve) => (goes = resolve));
  const holder = withBusiness(pg.db, seeded.first, async (scope) => {
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, landlord!.partyId)))
      .for('update');
    holds();
    await go;
    await scope.tx
      .select({ id: schema.landlords.id })
      .from(schema.landlords)
      .where(
        and(eq(schema.landlords.businessId, scope.businessId), eq(schema.landlords.id, landlord!.landlordId)),
      )
      .for('update');
  });
  const held = holder.catch((error: unknown) => error);
  let second: Promise<Response | Error> = Promise.resolve(new Error('not sent'));
  try {
    await Promise.race([holding, held]);
    second = Promise.resolve(submit(mobile)).catch((error: unknown) => error as Error);
    const deadline = Date.now() + LOCK_WAIT_MS;
    let queued = false;
    while (!queued && Date.now() < deadline) {
      const [waiting] = await pg.admin<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`,
      );
      queued = waiting!.n > 0;
      if (!queued) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    goes();
    expect(queued).toBe(true);
    expect(await held).toBeUndefined();
    const answered = await second;
    expect(answered instanceof Error ? answered.message : answered.status).toBe(200);
    expect(((await (answered as Response).json()) as LandlordOfferAccepted).ok).toBe(true);
  } finally {
    // Both sessions end however the test goes.
    goes();
    await Promise.allSettled([holder, second]);
  }
}, 120_000);

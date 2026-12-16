import { Hono } from 'hono';
import { systemActor, LANDLORD_RECAP_API_PATH } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import { issueLandlordRecap, recordHomeIssue } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mountLandlordRecap } from './landlord-recap';

const BY = systemActor('recap-link-test');
const writing = { by: BY, createdFrom: 'staff' as const };
let t: TestDatabase;
let businesses: SeededBusinesses;
let app: Hono;
let planId: string;
let propertyId: string;
let tenantId: string;
let firstToken: string;
let secondToken: string;
let until: Date;
let now: Date;
const inFirst = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, businesses.first, run);

beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
  const created = await inFirst(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Priya Example',
      phone: '+447700900970',
      kind: 'landlord',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: '14 Test Road, Beeston, NG9 2AB',
      tenants: [{ name: 'Maya Example', phone: '+447700900971' }],
    });
    const tenant = await partyForTypedPhone(scope, {
      ...writing,
      name: 'Maya Example',
      phone: '+447700900971',
    });
    return { landlordId: landlord.landlordId, home: home.propertyId, tenant: tenant.partyId };
  });
  propertyId = created.home;
  tenantId = created.tenant;
  const from = new Date(Date.now() - 330 * 86_400_000);
  const joined = await joinedPlan(t.db, businesses.first, {
    landlordId: created.landlordId,
    propertyIds: [propertyId],
    at: from,
  });
  planId = joined.planId;
  await inFirst((scope) =>
    recordHomeIssue(scope, {
      tenantPartyId: tenantId,
      propertyId,
      kind: 'sorted',
      title: 'The reset stopped the leak',
      jobId: null,
      by: BY,
    }),
  );
  until = new Date(Date.now() + 86_400_000);
  now = new Date(until.getTime() + 1);
  const first = await inFirst((scope) => issueLandlordRecap(scope, { planId, from, until, now }));
  firstToken = first!.token;
  await inFirst((scope) =>
    recordHomeIssue(scope, {
      tenantPartyId: tenantId,
      propertyId,
      kind: 'sorted',
      title: 'The window now closes',
      jobId: null,
      by: BY,
    }),
  );
  const second = await inFirst((scope) => issueLandlordRecap(scope, { planId, from, until, now }));
  secondToken = second!.token;
  app = new Hono();
  mountLandlordRecap(app, t.db, () => now);
}, 300_000);
afterAll(() => t?.close());

const open = (token: string) => app.request(`https://api.example.invalid${LANDLORD_RECAP_API_PATH}/${token}`);

describe('HAO-568 recap links', () => {
  it('opens the saved snapshot without a login and preserves earlier links across retries', async () => {
    const first = await open(firstToken);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const firstView = (await first.json()) as { homes: { propertyId: string; sorted: number }[] };
    expect(firstView.homes).toEqual([expect.objectContaining({ propertyId, sorted: 1 })]);
    const second = await open(secondToken);
    expect(second.status).toBe(200);
    const secondView = (await second.json()) as { homes: { propertyId: string; sorted: number }[] };
    expect(secondView.homes).toEqual([expect.objectContaining({ propertyId, sorted: 2 })]);
  });
  it('refuses invalid, expired and other-business credentials', async () => {
    expect((await open(`${firstToken.slice(0, -1)}${firstToken.endsWith('A') ? 'B' : 'A'}`)).status).toBe(
      404,
    );
    const otherBusiness = await withBusiness(t.db, businesses.second, (scope) =>
      issueLandlordRecap(scope, { planId, from: new Date(until.getTime() - 60_000), until, now }),
    );
    expect(otherBusiness).toBeNull();
    now = new Date(now.getTime() + 366 * 86_400_000);
    expect((await open(firstToken)).status).toBe(404);
  });
  it('stops sharing a home when it no longer belongs to the landlord', async () => {
    now = new Date(until.getTime() + 1);
    expect((await open(firstToken)).status).toBe(200);
    await inFirst(async (scope) => {
      const next = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900972',
        kind: 'landlord',
      });
      await scope.tx
        .update(schema.properties)
        .set({ ownerPartyId: next.partyId })
        .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
      await appendEvent(scope, {
        type: 'property.landlord_recorded',
        actor: BY,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `recap-test:transfer:${propertyId}`,
      });
    });
    expect((await open(firstToken)).status).toBe(404);
  });
});

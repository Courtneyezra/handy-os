/**
 * Erasing a landlord or a tenant. The intent is changes 1 and 2 of the approved landlord plan (homes,
 * tenant repairs) under the standing erasure rule: a verified request removes what identifies the person, ends what hangs
 * on them and keeps the record. For a landlord on the plan (change 5, monthly fee: "leaving stops
 * charges") that ends the plan and drops the saved card. An embedded Postgres and the fake card
 * provider; everyone here is invented, on Ofcom's drama
 * numbers.
 */
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addHome,
  addLandlord,
  issueLandlordLink,
  landlordOfLink,
  liveTenanciesOf,
  noteLandlord,
  partyForTypedPhone,
} from '@handy-os/identity';
import { createFakePaymentProvider, runLandlordPlanClock } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { recordTenantDays } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eraseParty } from './erasure';

const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
const now = new Date('2026-10-20T10:00:00Z');
const files = { delete: async () => {} };

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A landlord with one home, one tenant, a note of Ben's and a live link. */
async function aLetHome(n: number) {
  const tenant = { name: `Odalys Brankworth${n}`, phone: `+44770090093${n}` };
  return withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: `Peregrine Ashcombe${n}`,
      phone: `+44770090094${n}`,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [tenant],
    });
    await noteLandlord(scope, {
      landlordId: landlord.landlordId,
      text: `Peregrine${n} prefers mornings`,
      spoke: true,
      by: writing.by,
    });
    const { token } = await issueLandlordLink(scope, {
      landlordId: landlord.landlordId,
      by: writing.by,
      now,
    });
    const { partyId } = await partyForTypedPhone(scope, { ...writing, ...tenant });
    return { ...landlord, propertyId, tenantPartyId: partyId, token };
  });
}

/** A repair a tenant reported, now closed: the landlord its customer, with the days the tenant gave. */
async function aFinishedRepair(landlordPartyId: string, tenantPartyId: string) {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Rehang the back door',
      requestedByPartyId: tenantPartyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: writing.by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: landlordPartyId,
      tenantPartyId,
      stage: 'closed',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: writing.by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'closed' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    await recordTenantDays(scope, { jobId, days: [{ day: '2026-10-22', slot: 'am' }], by: writing.by });
    return jobId;
  });
}

const erase = (partyId: string) =>
  eraseParty(
    t.db,
    business,
    { partyId, verifiedBy: 'call_back', by: partyActor(business.parties.operator), now },
    { files },
  );

const rows = <T extends Record<string, unknown>>(sql: string, id: string) => t.admin<T>(sql, [id]);

describe('erasing from a let home', () => {
  it('ends a tenant’s tenancy and takes the name they were added under off it', async () => {
    const home = await aLetHome(1);

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased', redacted: { tenancies: 1 } });

    expect(await withBusiness(t.db, business, (scope) => liveTenanciesOf(scope, home.tenantPartyId))).toEqual(
      [],
    );
    const [tenancy] = await rows<{ given_name: string }>(
      'select given_name from tenancies where tenant_party_id = $1',
      home.tenantPartyId,
    );
    expect(tenancy!.given_name).not.toContain('Odalys');
    // The landlord is somebody else: their link and Ben's note stay.
    expect(
      await withBusiness(t.db, business, (scope) => landlordOfLink(scope, home.token, now)),
    ).toMatchObject({ id: home.landlordId });
  });

  it('takes the days and the words off a repair the erased tenant reported, which the landlord paid for', async () => {
    const home = await aLetHome(3);
    const jobId = await aFinishedRepair(home.partyId, home.tenantPartyId);

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased' });

    const [job] = await rows<{ tenant_days: unknown; title: string }>(
      `select j.tenant_days, o.title from jobs j
         join objectives o on o.business_id = j.business_id and o.id = j.objective_id where j.id = $1`,
      jobId,
    );
    expect(job!.tenant_days).toBeNull();
    expect(job!.title).not.toContain('back door');
  });

  it('ends an erased landlord’s plan, drops the saved card and takes nothing more', async () => {
    const home = await aLetHome(4);
    let time = now;
    const provider = createFakePaymentProvider({ now: () => time });
    const { planId } = await joinedPlan(t.db, business, {
      landlordId: home.landlordId,
      propertyIds: [home.propertyId],
      at: now,
      provider,
    });
    // The second month fails, so a charge is still waiting on the card.
    provider.declineCards('insufficient_funds');
    time = new Date('2026-11-20T10:00:00Z');
    const money = { db: t.db, context: business, provider };
    await runLandlordPlanClock(money, time);

    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased' });
    provider.declineCards(null);
    time = new Date('2026-12-21T10:00:00Z');
    await runLandlordPlanClock(money, time);

    expect(provider.cardCharges().map((charge) => charge.amountPence)).toEqual([3000]);
    const [plan] = await rows(
      'select status, end_reason, card_customer, card_method, card_brand, card_last4 from landlord_plans where id = $1',
      planId,
    );
    expect(plan).toEqual({
      status: 'ended',
      end_reason: 'erased',
      card_customer: null,
      card_method: null,
      card_brand: null,
      card_last4: null,
    });
    const charges = await rows<{ status: string }>(
      'select status from landlord_charges where plan_id = $1 order by period_number',
      planId,
    );
    expect(charges.map((charge) => charge.status)).toEqual(['paid', 'void']);
  });

  it('stops an erased landlord’s link, removes Ben’s words about them and ends their tenancies', async () => {
    const home = await aLetHome(2);

    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased', redacted: { landlord_notes: 1 } });

    expect(await withBusiness(t.db, business, (scope) => landlordOfLink(scope, home.token, now))).toBeNull();
    const [note] = await rows<{ body: string }>(
      'select body from landlord_notes where landlord_id = $1',
      home.landlordId,
    );
    expect(note!.body).not.toContain('mornings');
    expect(await withBusiness(t.db, business, (scope) => liveTenanciesOf(scope, home.tenantPartyId))).toEqual(
      [],
    );
  });
});

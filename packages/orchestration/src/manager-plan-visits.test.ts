/**
 * HAO-1043 part 4: no visit is planned for a home on a property manager's plan without visits, while
 * a home on the same manager's plan with visits gets one. An embedded Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import { planHomeVisits } from '@handy-os/scheduling';

const TEST = systemActor('test');
const AT = new Date('2026-10-07T10:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t?.close());

async function aManagerWithOneHome(phone: string, number: number) {
  return withBusiness(t.db, business, async (scope) => {
    const writing = { by: TEST, createdFrom: 'staff' as const };
    const manager = await addLandlord(scope, {
      ...writing,
      name: 'Morgan Example',
      phone,
      kind: 'manager',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: manager.landlordId,
      address: `${number} Test Road, Beeston, NG9 2AB`,
      tenants: [],
    });
    return { landlordId: manager.landlordId, propertyId: home.propertyId };
  });
}

describe('visits on a manager plan', () => {
  it('plans none for a paid plan without visits, and one for a paid plan with them', async () => {
    const without = await aManagerWithOneHome('+447700900881', 4);
    const withVisits = await aManagerWithOneHome('+447700900882', 6);
    await joinedPlan(t.db, business, {
      landlordId: without.landlordId,
      propertyIds: [without.propertyId],
      at: AT,
      visits: false,
    });
    await joinedPlan(t.db, business, {
      landlordId: withVisits.landlordId,
      propertyIds: [withVisits.propertyId],
      at: AT,
    });
    await withBusiness(t.db, business, (scope) => planHomeVisits(scope, TEST, AT));
    const planned = async (landlordId: string) =>
      (await t.admin('select id from home_visits where landlord_id = $1', [landlordId])).length;
    expect(await planned(without.landlordId)).toBe(0);
    expect(await planned(withVisits.landlordId)).toBe(1);
  });
});

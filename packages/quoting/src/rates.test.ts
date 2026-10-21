/**
 * The rates the handyman sees, read-only, on his quote check (PRD requirement 17): his own rate card
 * when he has one, else the business's. Invented parties on the embedded database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setHandymanRateCard } from './rate-cards';
import { profileRates } from './rates';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

describe('his rates on the quote check (PRD requirement 17)', () => {
  it('are the business’s until he has a rate card, then his own', async () => {
    const business = seeded.first;
    const handyman = business.parties.vatContractor;
    const before = await withBusiness(t.db, business, (scope) =>
      profileRates(scope, handyman, ['plumbing_minor']),
    );
    expect(before.source).toBe('business');
    expect(before.payPencePerHour.plumbing_minor).toBeGreaterThan(0);

    await withBusiness(t.db, business, (scope) =>
      setHandymanRateCard(scope, {
        partyId: handyman,
        hourlyPence: 4200,
        minimumChargePence: 6000,
        materialsMarkupBps: 1500,
        by: systemActor('test'),
      }),
    );
    expect(
      await withBusiness(t.db, business, (scope) =>
        profileRates(scope, handyman, ['plumbing_minor', 'carpentry']),
      ),
    ).toEqual({
      source: 'profile',
      payPencePerHour: { plumbing_minor: 4200, carpentry: 4200 },
      materialsMarkupPercent: 15,
    });
  });
});

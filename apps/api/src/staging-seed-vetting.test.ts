import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import { systemActor, type ProductionConfig } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { vetHandyman } from '@handy-os/orchestration';
import { loadEmergencyRate, setQuotingSetting } from '@handy-os/quoting';
import { onCallNightsOf, vettedHandymen } from '@handy-os/scheduling';
import { DEMO_EMERGENCY_RATE, DEMO_ON_CALL_NIGHTS, seedStaging } from './staging-seed';

// HAO-840: on staging Handy's price stayed a draft (no vetted handyman) and a night make-safe could not
// start (no emergency rate, no one on call).
let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test.close();
});
const config = {
  staging: true,
  businessId: '00000000-0000-4000-8000-000000000010',
  businessSlug: 'staging-demo',
  businessTradingName: 'Invented Demo',
} as ProductionConfig;
const contractor = '00000000-0000-4000-8000-000000000003';
const at = new Date('2026-12-09T10:00:00Z');

it('vets the demo handyman, sets the emergency rate and marks the coming nights on call', async () => {
  await seedStaging(test.db, config, {}, at);
  await withBusiness(test.db, config, async (scope) => {
    expect((await vettedHandymen(scope, at)).map((handyman) => handyman.partyId)).toEqual([contractor]);
    expect(await loadEmergencyRate(scope)).toEqual(DEMO_EMERGENCY_RATE);
    const nights = await onCallNightsOf(scope, contractor, { from: '2026-12-01', to: '2027-02-28' });
    expect(nights).toHaveLength(DEMO_ON_CALL_NIGHTS);
    expect([nights[0], nights.at(-1)]).toEqual(['2026-12-09', '2027-01-07']);
  });
  expect(await test.admin('select insured_until::text as until from contractor_profiles')).toEqual([
    { until: '2027-12-09' },
  ]);
});

it('records nothing new when the seed runs again the same day', async () => {
  const before = await test.admin('select count(*)::int as count from events');
  await seedStaging(test.db, config, {}, at);
  expect(await test.admin('select count(*)::int as count from events')).toEqual(before);
});

it('keeps an emergency rate and an insurance date that Ben has since set', async () => {
  await withBusiness(test.db, config, async (scope) => {
    const by = systemActor('test');
    await setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 2, hourlyPence: 9900, minimumChargePence: 15_000 },
      by,
    );
    await vetHandyman(
      scope,
      { partyId: contractor, approved: true, insuredUntil: '2027-03-01', by },
      new Date('2026-12-09T11:00:00Z'),
    );
  });
  await seedStaging(test.db, config, {}, at);
  await withBusiness(test.db, config, async (scope) => {
    expect(await loadEmergencyRate(scope)).toEqual({
      version: 2,
      hourlyPence: 9900,
      minimumChargePence: 15_000,
    });
  });
  expect(await test.admin('select insured_until::text as until from contractor_profiles')).toEqual([
    { until: '2027-03-01' },
  ]);
});

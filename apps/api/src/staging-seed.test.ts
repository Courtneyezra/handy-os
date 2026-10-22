import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import type { ProductionConfig } from '@handy-os/contracts';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { matchJob, setContractorProfile, startOfferChain } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { dayCapacity, setStandingDay } from '@handy-os/scheduling';
import { handymanWork, NO_DRAFT_QUOTES } from './views/handyman';
import { seedStaging } from './staging-seed';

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
const customer = '00000000-0000-4000-8000-000000000004';
const now = new Date('2026-10-09T09:00:00Z');

it('seeds demo roles and development logins once, with events for every write', async () => {
  const subjects = {
    STAGING_CLERK_OWNER_SUBJECT: 'user_demo_owner',
    STAGING_CLERK_CONTRACTOR_SUBJECT: 'user_demo_contractor',
  };
  await seedStaging(test.db, config, subjects);
  const before = await test.admin('select count(*)::int as count from events');
  await seedStaging(test.db, config, subjects);
  expect(await test.admin('select count(*)::int as count from events')).toEqual(before);
  expect(await test.admin('select count(*)::int as count from parties')).toEqual([{ count: 4 }]);
  expect(await test.admin('select count(*)::int as count from role_assignments')).toEqual([{ count: 4 }]);
  expect(await test.admin('select subject from login_identities order by subject')).toEqual([
    { subject: 'user_demo_contractor' },
    { subject: 'user_demo_owner' },
  ]);
  expect(await test.admin('select count(*)::int as count from contractor_profiles')).toEqual([{ count: 1 }]);
  expect(await test.admin('select count(*)::int as count from availability_patterns')).toEqual([
    { count: 5 },
  ]);
});

it.each([
  { skills: ['plumbing'], location: { latitude: 52.98, longitude: -1.12 } },
  {
    skills: ['carpentry', 'tv_mounting', 'general_fixing', 'flat_pack'],
    location: { latitude: 52.92, longitude: -1.48 },
  },
])(
  'offers a fresh common job to the demo contractor and shows its pending quote ($skills)',
  async ({ skills, location }) => {
    const jobId = await addTestJob(test.db, config, {
      customerPartyId: customer,
      skills,
      location,
      priced: true,
    });
    await withBusiness(test.db, config, async (scope) => {
      expect(await matchJob(scope, { jobId }, now)).toEqual([
        expect.objectContaining({ contractorPartyId: contractor, freeDays: expect.any(Number) }),
      ]);
      const offered = await startOfferChain(scope, { jobId, by: systemActor('test-fixture') }, now);
      expect(offered).toMatchObject({ outcome: 'offered', contractorPartyId: contractor });
      const view = await handymanWork(scope, contractor, now, NO_DRAFT_QUOTES);
      expect(view.offers).toContainEqual(
        expect.objectContaining({
          job: expect.objectContaining({ jobId }),
          payPence: expect.any(Number),
        }),
      );
    });
  },
);

it('keeps the seeded contractor in his business and does not match regulated work', async () => {
  const other = { ...config, businessId: '00000000-0000-4000-8000-000000000020', businessSlug: 'other-demo' };
  await seedStaging(test.db, other, {});
  const jobId = await addTestJob(test.db, other, { customerPartyId: customer, skills: ['plumbing'] });
  await expect(withBusiness(test.db, config, (scope) => matchJob(scope, { jobId }, now))).rejects.toThrow(
    'not held by this business',
  );
  const regulated = await addTestJob(test.db, config, {
    customerPartyId: customer,
    skills: ['plumbing'],
    accreditations: ['gas_safe'],
  });
  expect(await withBusiness(test.db, config, (scope) => matchJob(scope, { jobId: regulated }, now))).toEqual(
    [],
  );
});

it('preserves later profile and standing week edits on redeploy', async () => {
  const by = systemActor('test-fixture');
  await withBusiness(test.db, config, async (scope) => {
    await setContractorProfile(scope, { partyId: contractor, skills: ['carpentry'], radiusMiles: 5, by });
    await setStandingDay(scope, {
      partyId: contractor,
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '12:00',
      isActive: false,
      by,
    });
  });
  const before = await test.admin('select count(*)::int as count from events');
  await seedStaging(test.db, config, {});
  expect(await test.admin('select count(*)::int as count from events')).toEqual(before);
  expect(
    await test.admin('select skills, radius_miles from contractor_profiles where business_id=$1', [
      config.businessId,
    ]),
  ).toEqual([{ skills: ['carpentry'], radius_miles: 5 }]);
  const capacity = await withBusiness(test.db, config, (scope) =>
    dayCapacity(scope, { contractorPartyId: contractor, day: '2026-10-12' }, now),
  );
  expect(capacity).toMatchObject({ offered: false });
});

it('refuses a production seed before database access', async () => {
  await expect(seedStaging({} as never, { ...config, staging: false }, {})).rejects.toThrow(
    'requires validated staging',
  );
});

it('gives the demo handyman an allowlisted test phone, once, and refuses any other number', async () => {
  const phoned = {
    ...config,
    businessId: '00000000-0000-4000-8000-000000000030',
    businessSlug: 'phoned-demo',
    stagingAllowlist: { phones: ['+447700900123'], emails: ['tester@example.invalid'] },
  } as ProductionConfig;
  const phones = () =>
    test.admin('select party_id, value from party_identifiers where business_id = $1 and kind = $2', [
      phoned.businessId,
      'phone_e164',
    ]);
  await expect(
    seedStaging(test.db, phoned, { STAGING_TEST_HANDYMAN_PHONE: '+447700900124' }),
  ).rejects.toThrow('STAGING_TEST_HANDYMAN_PHONE must be one of STAGING_ALLOWED_PHONES');
  expect(await test.admin('select id from businesses where id = $1', [phoned.businessId])).toEqual([]);
  await seedStaging(test.db, phoned, {});
  expect(await phones()).toEqual([]);
  await seedStaging(test.db, phoned, { STAGING_TEST_HANDYMAN_PHONE: '+447700900123' });
  const before = await test.admin('select count(*)::int as count from events');
  await seedStaging(test.db, phoned, { STAGING_TEST_HANDYMAN_PHONE: '+447700900123' });
  expect(await test.admin('select count(*)::int as count from events')).toEqual(before);
  expect(await phones()).toEqual([{ party_id: contractor, value: '+447700900123' }]);
  await expect(
    seedStaging(
      test.db,
      { ...phoned, stagingAllowlist: undefined },
      { STAGING_TEST_HANDYMAN_PHONE: '+447700900123' },
    ),
  ).rejects.toThrow('must be one of STAGING_ALLOWED_PHONES');
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import type { ProductionConfig } from '@handy-os/contracts';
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

it('seeds demo roles and development logins once, with events for every write', async () => {
  const subjects = { STAGING_CLERK_OWNER_SUBJECT: 'user_demo_owner' };
  await seedStaging(test.db, config, subjects);
  const before = await test.admin('select count(*)::int as count from events');
  await seedStaging(test.db, config, subjects);
  expect(await test.admin('select count(*)::int as count from events')).toEqual(before);
  expect(await test.admin('select count(*)::int as count from parties')).toEqual([{ count: 4 }]);
  expect(await test.admin('select count(*)::int as count from role_assignments')).toEqual([{ count: 4 }]);
  expect(await test.admin('select subject from login_identities')).toEqual([{ subject: 'user_demo_owner' }]);
});

it('refuses a production seed before database access', async () => {
  await expect(seedStaging({} as never, { ...config, staging: false }, {})).rejects.toThrow(
    'requires validated staging',
  );
});

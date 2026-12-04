/**
 * The credit alarm (ruling 198: "a balance alarm", separate and unconditional). The balances are
 * ones OpenRouter has really answered with. The people are invented, on Ofcom's drama numbers.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { alarmLowCredit } from './credit-alarm';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';
import { setWaitingNoticeSetting } from './waiting-notice';

const OWNER = '+447700900802';
const BEN = '+447700900801';

let t: TestDatabase;
let business: SeededBusiness;
let other: SeededBusiness;
let providers: FakeProviders;
let now: Date;
let serial = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  ({ first: business, second: other } = await seedTestBusinesses(t.db));
  await setTestSetting(t.db, business, 'call.ben_e164', BEN);
  await withBusiness(t.db, business, (scope) =>
    setWaitingNoticeSetting(scope, 'desk.waiting_notice.owner_e164', OWNER, systemActor('test')),
  );
}, 120_000);
afterAll(() => t.close());
const freshProviders = () => createFakeProviders(`credit-${serial++}-`);
beforeEach(() => {
  providers = freshProviders();
});

const alarm = (remaining: number) => alarmLowCredit(t.db, business, remaining, { providers, now: () => now });
const texted = () => providers.messaging.sent.map(({ channel, to }) => `${channel} ${to}`);
const BOTH = [`sms ${OWNER}`, `sms ${BEN}`];

it('texts the owner and Ben once as each level is passed, and again each morning while it is low', async () => {
  now = new Date('2026-12-04T17:01:00Z');
  await alarm(25.54);
  expect(texted()).toEqual([]);

  await alarm(8.2);
  await alarm(8.1);
  expect(texted()).toEqual(BOTH);
  expect(providers.messaging.sent[0]!.body).toBe(
    "Handy's OpenRouter credit is down to $8.20. When it runs out, Handy's AI stops. Top up: https://openrouter.ai/settings/credits",
  );

  await alarm(0.54);
  expect(texted()).toEqual([...BOTH, ...BOTH]);

  now = new Date('2026-12-05T07:59:00Z');
  await alarm(0.54);
  expect(texted()).toHaveLength(4);
  now = new Date('2026-12-05T08:01:00Z');
  await alarm(0.54);
  expect(texted()).toEqual([...BOTH, ...BOTH, ...BOTH]);
});

it('tries again on the next pass when a text does not go, and fails while nobody has been told', async () => {
  now = new Date('2026-12-08T12:00:00Z');
  providers.messaging.failNext('sms', OWNER, 30008);
  providers.messaging.failNext('sms', BEN, 30008);
  await expect(alarm(0.54)).rejects.toThrow('nobody could be texted');

  providers = freshProviders();
  await alarm(0.54);
  expect(texted()).toEqual(BOTH);
});

it('fails rather than staying quiet when the business has no number to text', async () => {
  now = new Date('2026-12-04T17:01:00Z');
  await expect(alarmLowCredit(t.db, other, 0.54, { providers, now: () => now })).rejects.toThrow(
    'nobody could be texted',
  );
});

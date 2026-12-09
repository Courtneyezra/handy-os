/**
 * The credit alarm (ruling 198: "a balance alarm", separate and unconditional), sent on WhatsApp and
 * never as a text message (the captain, 6 Dec 2026: "We dont need sms as as notification, just
 * whatsapp"). It goes as the account-alert template: Meta filed v1 as marketing and refused every
 * send of it to the owner (7 Dec 2026). The balances are ones OpenRouter has really answered with.
 * The people are invented, on Ofcom's drama numbers.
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
import { createFakePushProvider } from './providers/pushover';
import { setTestSetting } from './test-settings';
import { setWaitingNoticeSetting } from './waiting-notice';

const OWNER = '+447700900802';
const BEN = '+447700900801';
/** The ContentSids of the two alarm templates in the business's Twilio account. */
const V1_SID = 'HX1d740930b4c12cdc71d8150d302defc5';
const SID = 'HXc1c4364f518e0b47a790ecee5e1c0c6c';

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
  // As production holds it: the marketing-filed v1, which Meta would not deliver, beside v2.
  await setTestSetting(t.db, business, 'comms.approved_templates', {
    credit_alarm_v1: { id: V1_SID, approved: true },
    credit_alarm_v2: { id: SID, approved: true },
  });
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
const told = () => providers.messaging.sent.map(({ channel, to }) => `${channel} ${to}`);
const BOTH = [`whatsapp ${OWNER}`, `whatsapp ${BEN}`];

it('tells the owner and Ben once on WhatsApp, as the account alert, as each level is passed, and again each morning while it is low', async () => {
  now = new Date('2026-12-04T17:01:00Z');
  await alarm(25.54);
  expect(told()).toEqual([]);

  await alarm(8.2);
  await alarm(8.1);
  expect(told()).toEqual(BOTH);
  expect(providers.messaging.sent[0]).toMatchObject({
    template: { id: SID, variables: { '1': '$8.20' } },
  });

  await alarm(0.54);
  expect(told()).toEqual([...BOTH, ...BOTH]);

  now = new Date('2026-12-05T07:59:00Z');
  await alarm(0.54);
  expect(told()).toHaveLength(4);
  now = new Date('2026-12-05T08:01:00Z');
  await alarm(0.54);
  expect(told()).toEqual([...BOTH, ...BOTH, ...BOTH]);
});

it('tries again on the next pass when a WhatsApp does not go, and fails while nobody has been told', async () => {
  now = new Date('2026-12-08T12:00:00Z');
  providers.messaging.failNext('whatsapp', OWNER, 63018);
  providers.messaging.failNext('whatsapp', BEN, 63018);
  await expect(alarm(0.54)).rejects.toThrow('nobody could be texted');

  providers = freshProviders();
  await alarm(0.54);
  expect(told()).toEqual(BOTH);
});

it('fails rather than staying quiet when the business has no number to message', async () => {
  now = new Date('2026-12-04T17:01:00Z');
  await expect(alarmLowCredit(t.db, other, 0.54, { providers, now: () => now })).rejects.toThrow(
    'nobody could be texted',
  );
});

it('pushes to the call alert keys instead, once, when no WhatsApp reaches anyone', async () => {
  now = new Date('2026-12-10T12:00:00Z');
  const KEY = 'f'.repeat(30);
  await setTestSetting(t.db, business, 'call.alert_pushover_keys', [KEY]);
  providers.messaging.failNext('whatsapp', OWNER, 63018);
  providers.messaging.failNext('whatsapp', BEN, 63018);
  const push = createFakePushProvider();
  await alarmLowCredit(t.db, business, 0.54, { providers, push, now: () => now });
  expect(push.sent).toMatchObject([{ userKey: KEY, title: 'OpenRouter balance is low: $0.54' }]);
  await alarmLowCredit(t.db, business, 0.54, { providers, push, now: () => now });
  expect(push.sent).toHaveLength(1);
});

// Last: the refusal is kept on the record, so later sends to those numbers would read it.
it('never sends a text message, even when WhatsApp answers that the number is not on it', async () => {
  now = new Date('2026-12-09T12:00:00Z');
  providers.messaging.failNext('whatsapp', OWNER, 63024);
  providers.messaging.failNext('whatsapp', BEN, 63024);
  await expect(alarm(0.54)).rejects.toThrow('nobody could be texted');
  expect(told().filter((line) => line.startsWith('sms'))).toEqual([]);
});

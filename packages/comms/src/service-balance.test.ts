/**
 * The service balance alarm (HAO-753 piece 1; the captain, 8 Dec 2026: Twilio ran out and nothing
 * warned). Twilio warns below 20 and 5, Deepgram below $10 and $3, on WhatsApp as the account-alert
 * template, and a push goes to the call alert's keys when Twilio is out or no WhatsApp could be sent.
 * People are invented, on Ofcom's drama numbers.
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
import { BalanceReadError, type ServiceBalance } from './providers/balances';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { createFakePushProvider, type FakePushProvider } from './providers/pushover';
import { alarmServiceBalances, type WatchedService } from './service-balance';
import { setTestSetting } from './test-settings';
import { setWaitingNoticeSetting } from './waiting-notice';

const OWNER = '+447700900802';
const BEN = '+447700900801';
const SID = 'HXa1b2c3d4e5f60718293a4b5c6d7e8f90';
const KEY = 'f'.repeat(30);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let push: FakePushProvider;
let errors: Array<[WatchedService, unknown]>;
let now: Date;
let serial = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  ({ first: business } = await seedTestBusinesses(t.db));
  await setTestSetting(t.db, business, 'call.ben_e164', BEN);
  await setTestSetting(t.db, business, 'call.alert_pushover_keys', [KEY]);
  await setTestSetting(t.db, business, 'comms.approved_templates', {
    service_balance_alarm_v1: { id: SID, approved: true },
  });
  await withBusiness(t.db, business, (scope) =>
    setWaitingNoticeSetting(scope, 'desk.waiting_notice.owner_e164', OWNER, systemActor('test')),
  );
}, 120_000);
afterAll(() => t.close());
beforeEach(() => {
  providers = createFakeProviders(`balance-${serial++}-`);
  push = createFakePushProvider();
  errors = [];
});

type Reader = () => Promise<ServiceBalance>;
const watch = (readers: { Twilio?: Reader; Deepgram?: Reader }) =>
  alarmServiceBalances(t.db, business, {
    providers,
    readers,
    push,
    now: () => now,
    onError: (service, error) => errors.push([service, error]),
  });
const gbp =
  (amount: number): Reader =>
  async () => ({ amount, currency: 'GBP' });
const usd =
  (amount: number): Reader =>
  async () => ({ amount, currency: 'USD' });
const values = () => providers.messaging.sent.map((m) => (m.template ? m.template.variables : null));
const BOTH = (service: string, amount: string) => [
  { '1': service, '2': amount },
  { '1': service, '2': amount },
];

it('warns the owner and Ben once at each Twilio level in its own currency, and again each morning', async () => {
  now = new Date('2026-12-08T17:00:00Z');
  await watch({ Twilio: gbp(25) });
  expect(values()).toEqual([]);

  await watch({ Twilio: gbp(19.8) });
  await watch({ Twilio: gbp(19.5) });
  expect(values()).toEqual(BOTH('Twilio', '£19.80'));
  expect(providers.messaging.sent[0]).toMatchObject({ channel: 'whatsapp', to: OWNER });
  expect(providers.messaging.sent[0]!.template!.id).toBe(SID);

  await watch({ Twilio: gbp(4.2) });
  expect(values()).toHaveLength(4);

  now = new Date('2026-12-09T08:01:00Z');
  await watch({ Twilio: gbp(4.2) });
  expect(values()).toHaveLength(6);
  expect(push.sent).toEqual([]);
});

it('warns at Deepgram’s dollar levels', async () => {
  now = new Date('2026-12-08T17:00:00Z');
  await watch({ Deepgram: usd(12) });
  expect(values()).toEqual([]);
  await watch({ Deepgram: usd(9.5) });
  expect(values()).toEqual(BOTH('Deepgram', '$9.50'));
  await watch({ Deepgram: usd(2.5) });
  expect(values()).toHaveLength(4);
});

it('pushes one backup when Twilio is at zero, and a WhatsApp still goes to try', async () => {
  now = new Date('2026-12-10T17:00:00Z');
  await watch({ Twilio: gbp(0) });
  await watch({ Twilio: gbp(0) });
  expect(push.sent).toHaveLength(1);
  expect(push.sent[0]).toMatchObject({ userKey: KEY, urgent: true, title: 'Twilio is out of credit' });
  expect(values()[0]).toEqual({ '1': 'Twilio', '2': 'empty' });
});

it('treats a balance read refused as a suspended account as out, and pushes', async () => {
  now = new Date('2026-12-11T17:00:00Z');
  await watch({
    Twilio: async () => {
      throw new BalanceReadError('Account not active', 20005, 401);
    },
  });
  expect(errors).toEqual([]);
  expect(push.sent).toHaveLength(1);
  expect(values()[0]).toEqual({ '1': 'Twilio', '2': 'empty' });
});

it('does not push again after a restart: the backup is recorded once per service, level and day', async () => {
  now = new Date('2026-12-15T17:00:00Z');
  await watch({ Twilio: gbp(0) });
  push = createFakePushProvider();
  await watch({ Twilio: gbp(0) });
  expect(push.sent).toEqual([]);
  now = new Date('2026-12-16T08:01:00Z');
  await watch({ Twilio: gbp(0) });
  expect(push.sent).toHaveLength(1);
});

it('treats a send Twilio refused as a suspended account, in the last 5 minutes, as out though its balance reads fine', async () => {
  now = new Date();
  providers.messaging.failNext('whatsapp', OWNER, 20005);
  providers.messaging.failNext('whatsapp', BEN, 20005);
  await watch({ Deepgram: usd(0) });
  push = createFakePushProvider();
  errors = [];
  await watch({ Twilio: gbp(25) });
  expect(push.sent).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);

  now = new Date(now.getTime() + 6 * 60_000);
  push = createFakePushProvider();
  await watch({ Twilio: gbp(25) });
  expect(push.sent).toEqual([]);
});

it('pushes when no WhatsApp could be sent for a low balance, and retries the push if it fails', async () => {
  now = new Date('2026-12-12T17:00:00Z');
  providers.messaging.failNext('whatsapp', OWNER, 63018);
  providers.messaging.failNext('whatsapp', BEN, 63018);
  push.failFor(KEY);
  await watch({ Deepgram: usd(2) });
  expect(errors).toHaveLength(1);
  expect(errors[0]![0]).toBe('Deepgram');

  errors = [];
  push = createFakePushProvider();
  providers.messaging.failNext('whatsapp', OWNER, 63018);
  providers.messaging.failNext('whatsapp', BEN, 63018);
  await watch({ Deepgram: usd(2) });
  expect(errors).toEqual([]);
  expect(push.sent).toHaveLength(1);
});

it('reports a service that cannot be read and still checks the other', async () => {
  now = new Date('2026-12-13T17:00:00Z');
  await watch({
    Twilio: async () => {
      throw new BalanceReadError('Deepgram refused', null, 403);
    },
    Deepgram: usd(2),
  });
  expect(errors.map(([service]) => service)).toEqual(['Twilio']);
  expect(values()).toEqual(BOTH('Deepgram', '$2.00'));
  expect(push.sent).toEqual([]);
});

it('does nothing and throws nothing for a backup when there is no push provider and WhatsApp went', async () => {
  now = new Date('2026-12-14T17:00:00Z');
  await alarmServiceBalances(t.db, business, {
    providers,
    readers: { Twilio: gbp(0) },
    push: null,
    now: () => now,
    onError: (service, error) => errors.push([service, error]),
  });
  expect(values()).toHaveLength(2);
  expect(errors).toEqual([]);
});

/**
 * The credit alarm (ruling 198: "a balance alarm", separate and unconditional), sent on WhatsApp and
 * never as a text message (the captain, 6 Dec 2026: "We dont need sms as as notification, just
 * whatsapp"). The balances are ones OpenRouter has really answered with. The people are invented, on
 * Ofcom's drama numbers.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { CREDIT_ALARM_TEMPLATE, systemActor } from '@handy-os/contracts';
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
/** The ContentSid Meta's approval gives the template, as `comms.approved_templates` holds it. */
const SID = 'HX0c5e1a7d2b9f4e3c8a6b1d0f2e4c6a8b';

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
  await setTestSetting(t.db, business, 'comms.approved_templates', {
    [CREDIT_ALARM_TEMPLATE]: { id: SID, approved: true },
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

it('tells the owner and Ben once on WhatsApp as each level is passed, and again each morning while it is low', async () => {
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

// Last: the refusal is kept on the record, so later sends to those numbers would read it.
it('never sends a text message, even when WhatsApp answers that the number is not on it', async () => {
  now = new Date('2026-12-09T12:00:00Z');
  providers.messaging.failNext('whatsapp', OWNER, 63024);
  providers.messaging.failNext('whatsapp', BEN, 63024);
  await expect(alarm(0.54)).rejects.toThrow('nobody could be texted');
  expect(told().filter((line) => line.startsWith('sms'))).toEqual([]);
});

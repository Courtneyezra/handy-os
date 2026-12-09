/**
 * The service balance alarm (HAO-753 piece 1; the captain, 8 Dec 2026: Twilio ran out and nothing
 * warned). Twilio warns below 20 and 5, Deepgram below $10 and $3, on WhatsApp as the account-alert
 * template, and a push goes to the call alert's keys when Twilio is out or no WhatsApp could be sent.
 * People are invented, on Ofcom's drama numbers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { addIdentifier, createParty } from '@handy-os/identity';
import { randomUUID } from 'node:crypto';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { BalanceReadError, type ServiceBalance } from './providers/balances';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { createFakePushProvider, type FakePushProvider } from './providers/pushover';
import { DEFAULT_MISSED_CALL_TEXT } from './call-settings';
import { sendMessage } from './gate';
import { receiveMessage } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { alarmServiceBalances, newestBurst, type WatchedService } from './service-balance';
import { setTestSetting } from './test-settings';
import { setWaitingNoticeSetting } from './waiting-notice';

const OWNER = '+447700900802';
const BEN = '+447700900801';
const SID = 'HXa1b2c3d4e5f60718293a4b5c6d7e8f90';
const KEY = 'f'.repeat(30);

let t: TestDatabase;
let business: SeededBusiness;
/** The refused-send tests run on the wall clock (the gate stamps a failed send with the database's time), so they keep to a business of their own. */
let second: SeededBusiness;
let providers: FakeProviders;
let push: FakePushProvider;
let errors: Array<[WatchedService, unknown]>;
let now: Date;
let serial = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  ({ first: business, second } = await seedTestBusinesses(t.db));
  for (const each of [business, second]) {
    await setTestSetting(t.db, each, 'call.ben_e164', BEN);
    await setTestSetting(t.db, each, 'call.alert_pushover_keys', [KEY]);
    await setTestSetting(t.db, each, 'comms.approved_templates', {
      service_balance_alarm_v1: { id: SID, approved: true },
    });
    await withBusiness(t.db, each, (scope) =>
      setWaitingNoticeSetting(scope, 'desk.waiting_notice.owner_e164', OWNER, systemActor('test')),
    );
  }
}, 120_000);
afterAll(() => t.close());
beforeEach(() => {
  providers = createFakeProviders(`balance-${serial++}-`);
  push = createFakePushProvider();
  errors = [];
});

type Reader = () => Promise<ServiceBalance>;
const watch = (readers: { Twilio?: Reader; Deepgram?: Reader }, who: SeededBusiness = business) =>
  alarmServiceBalances(t.db, who, {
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
const values = () =>
  providers.messaging.sent.map((m) => (m.channel === 'whatsapp' && m.template ? m.template.variables : null));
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
  const first = providers.messaging.sent[0]!;
  expect(first.channel === 'whatsapp' ? first.template?.id : undefined).toBe(SID);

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

it('treats a Twilio balance read answered 401 or 403 as out, but not 429 or 5xx', async () => {
  now = new Date('2026-12-17T17:00:00Z');
  const refused =
    (status: number): Reader =>
    async () => {
      throw new BalanceReadError('refused', null, status);
    };
  await watch({ Twilio: refused(429) });
  await watch({ Twilio: refused(500) });
  expect(errors.map(([service]) => service)).toEqual(['Twilio', 'Twilio']);
  expect(push.sent).toEqual([]);
  await watch({ Twilio: refused(401) });
  expect(push.sent).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  now = new Date('2026-12-18T17:00:00Z');
  await watch({ Twilio: refused(403) });
  expect(push.sent).toHaveLength(2);
  expect(errors).toHaveLength(2);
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

const twilioWarnings = () => values().filter((v) => v?.['1'] === 'Twilio');

it('ignores a refused send once a WhatsApp has gone through after it, so a top-up is not warned about', async () => {
  now = new Date();
  providers.messaging.failNext('whatsapp', OWNER, 20005);
  providers.messaging.failNext('whatsapp', BEN, 20005);
  await watch({ Deepgram: usd(0) }, second);
  providers = createFakeProviders(`balance-after-top-up-${serial++}-`);
  await watch({ Deepgram: usd(2) }, second);
  expect(values()).toEqual(BOTH('Deepgram', '$2.00'));
  now = new Date();
  await watch({ Twilio: gbp(50) }, second);
  expect(twilioWarnings()).toEqual([]);
  expect(push.sent.filter((sent) => sent.title.startsWith('Twilio'))).toEqual([]);
});

it('treats a send Twilio refused as a suspended account, just now, as out though its balance reads fine', async () => {
  now = new Date();
  providers.messaging.failNext('whatsapp', OWNER, 20005);
  providers.messaging.failNext('whatsapp', BEN, 20005);
  await watch({ Twilio: gbp(4) }, second);
  push = createFakePushProvider();
  providers = createFakeProviders(`balance-refused-${serial++}-`);
  now = new Date();
  await watch({ Twilio: gbp(25) }, second);
  expect(push.sent).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  expect(twilioWarnings()).toHaveLength(2);
});

/**
 * A database of its own: today's Twilio-out push is already recorded in the shared two by the tests
 * above, and these tests count failed sends, which a neighbour's would add to.
 */
async function ownBusiness() {
  const own = await createTestDatabase();
  const { first } = await seedTestBusinesses(own.db);
  await setTestSetting(own.db, first, 'call.ben_e164', BEN);
  await setTestSetting(own.db, first, 'call.alert_pushover_keys', [KEY]);
  await setTestSetting(own.db, first, 'comms.approved_templates', {
    service_balance_alarm_v1: { id: SID, approved: true },
  });
  await withBusiness(own.db, first, (scope) =>
    setWaitingNoticeSetting(scope, 'desk.waiting_notice.owner_e164', OWNER, systemActor('test')),
  );
  const run = (readers: { Twilio?: Reader; Deepgram?: Reader }, laterMinutes = 0) =>
    alarmServiceBalances(own.db, first, {
      providers,
      readers,
      push,
      now: () => new Date(Date.now() + laterMinutes * 60_000),
      onError: (service, error) => errors.push([service, error]),
    });
  return { own, first, run };
}
const twilioPushes = () => push.sent.filter((sent) => sent.title.startsWith('Twilio'));

it('treats three sends failed with no provider code in 5 minutes as Twilio down, but not two', async () => {
  const { own, run } = await ownBusiness();
  try {
    providers.messaging.failNext('whatsapp', OWNER, null);
    providers.messaging.failNext('whatsapp', BEN, null);
    await run({ Deepgram: usd(5) });
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toEqual([]);
    // Ben's send alone fails this time, after the owner's goes through: one more failure, the third.
    providers = createFakeProviders(`balance-codeless-${serial++}-`);
    providers.messaging.failNext('whatsapp', BEN, null);
    await run({ Deepgram: usd(5) });
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  } finally {
    await own.close();
  }
}, 120_000);

it('counts three texts that failed with no code and no reason as Twilio down, and two as nothing', async () => {
  const { own, first, run } = await ownBusiness();
  try {
    // The gate records such a send as failed with no provider code and no WhatsApp failure; the captain chose to count three.
    for (const n of [1, 2, 3]) {
      const phone = `+441632960${100 + n}`;
      const arrived = await receiveMessage(
        own.db,
        first,
        {
          channel: 'sms',
          from: phone,
          to: first.businessPhone,
          body: 'Hello by SMS',
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now: () => new Date() },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the text was ${arrived.outcome}`);
      providers.messaging.lineTypes.set(phone, 'landline');
      const result = await sendMessage(
        own.db,
        first,
        {
          sender: 'system.call_bridge',
          preparedThrough: await withBusiness(own.db, first, (scope) =>
            customerInputSequence(scope, arrived.partyId),
          ),
          approver: systemActor('call_bridge'),
          toPartyId: arrived.partyId,
          channel: 'sms',
          body: DEFAULT_MISSED_CALL_TEXT,
          idempotencyKey: `landline-withheld:${serial}:${n}`,
        },
        { providers },
      );
      expect(result).toMatchObject({ outcome: 'failed' });
      if (n === 2) {
        await run({ Twilio: gbp(50) });
        expect(twilioPushes()).toEqual([]);
      }
    }
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  } finally {
    await own.close();
  }
}, 120_000);

it('counts three WhatsApps Twilio failed with no code as Twilio down when each fell back to a failed text', async () => {
  const { own, first, run } = await ownBusiness();
  try {
    const phone = '+441632960160';
    const arrived = await receiveMessage(
      own.db,
      first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${first.businessPhone}`,
        body: 'Hi, can you fix my tap?',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date() },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
    // The invoice falls back to a text when its WhatsApp fails; the gate then records the row on 'sms'.
    providers.messaging.failNext('whatsapp', phone, null);
    providers.messaging.failNext('sms', phone, null);
    for (const n of [1, 2, 3]) {
      const result = await sendMessage(
        own.db,
        first,
        {
          sender: 'system.invoice',
          approver: systemActor('invoice'),
          preparedThrough: await withBusiness(own.db, first, (scope) =>
            customerInputSequence(scope, arrived.partyId),
          ),
          toPartyId: arrived.partyId,
          body: 'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
          idempotencyKey: `fallback-failed:${serial}:${n}`,
        },
        { providers },
      );
      expect(result).toMatchObject({ outcome: 'failed' });
      if (n === 2) {
        await run({ Twilio: gbp(50) });
        expect(twilioPushes()).toEqual([]);
      }
    }
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  } finally {
    await own.close();
  }
}, 120_000);

it("counts three code-less texts that failed within 5 minutes of one another but before this pass's last 5 minutes", async () => {
  const { own, first, run } = await ownBusiness();
  try {
    for (const n of [1, 2, 3]) {
      const phone = `+441632960${170 + n}`;
      const arrived = await receiveMessage(
        own.db,
        first,
        {
          channel: 'sms',
          from: phone,
          to: first.businessPhone,
          body: 'Hello by SMS',
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now: () => new Date() },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the text was ${arrived.outcome}`);
      providers.messaging.lineTypes.set(phone, 'landline');
      const result = await sendMessage(
        own.db,
        first,
        {
          sender: 'system.call_bridge',
          preparedThrough: await withBusiness(own.db, first, (scope) =>
            customerInputSequence(scope, arrived.partyId),
          ),
          approver: systemActor('call_bridge'),
          toPartyId: arrived.partyId,
          channel: 'sms',
          body: DEFAULT_MISSED_CALL_TEXT,
          idempotencyKey: `straddle:${serial}:${n}`,
        },
        { providers },
      );
      expect(result).toMatchObject({ outcome: 'failed' });
    }
    // Eleven minutes on, the failures are older than the pass's 10 minutes: no push.
    await run({ Twilio: gbp(50) }, 11);
    expect(twilioPushes()).toEqual([]);
    // Seven minutes on, they are out of a 5-minute window but inside the last pass's reach: push.
    await run({ Twilio: gbp(50) }, 7);
    expect(twilioPushes()).toMatchObject([{ title: 'Twilio is out of credit', urgent: true }]);
  } finally {
    await own.close();
  }
}, 120_000);

it('does not count three sends to a number known not to be on WhatsApp as Twilio down', async () => {
  const { own, first, run } = await ownBusiness();
  try {
    const phone = '+441632960150';
    const arrived = await receiveMessage(
      own.db,
      first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${first.businessPhone}`,
        body: 'Hi, can you fix my tap?',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date() },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
    providers.messaging.lineTypes.set(phone, 'landline');
    providers.messaging.failNext('whatsapp', phone, 63003);
    // The first send learns the number is not on WhatsApp; the next three never reach Twilio.
    const results = [];
    for (const n of [0, 1, 2, 3]) {
      results.push(
        await sendMessage(
          own.db,
          first,
          {
            sender: 'desk.human_reply',
            preparedThrough: await withBusiness(own.db, first, (scope) =>
              customerInputSequence(scope, arrived.partyId),
            ),
            approver: partyActor(first.parties.operator),
            toPartyId: arrived.partyId,
            body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
            idempotencyKey: `not-on-whatsapp:${serial}:${n}`,
          },
          { providers },
        ),
      );
    }
    expect(results.map((r) => r.outcome)).toEqual(['failed', 'failed', 'failed', 'failed']);
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toEqual([]);
  } finally {
    await own.close();
  }
}, 120_000);

it('does not count three failed emails in 5 minutes as Twilio down', async () => {
  const { own, first, run } = await ownBusiness();
  try {
    for (const n of [1, 2, 3]) {
      const to = `pat.${serial}.${n}@example.invalid`;
      const toPartyId = await withBusiness(own.db, first, async (scope) => {
        const partyId = await createParty(scope, {
          displayName: 'Test Person',
          createdFrom: 'staff',
          by: systemActor('test'),
        });
        await addIdentifier(scope, {
          partyId,
          address: { kind: 'email', value: to },
          source: 'staff',
          by: systemActor('test'),
        });
        return partyId;
      });
      providers.email.failNext(to);
      const result = await sendMessage(
        own.db,
        first,
        {
          sender: 'system.service_balance_alarm',
          approver: systemActor('service_balance_alarm'),
          toPartyId,
          channel: 'email',
          subject: 'Account alert',
          body: 'Test',
          idempotencyKey: `email-failure:${serial}:${n}`,
        },
        { providers },
      );
      expect(result).toMatchObject({ outcome: 'failed' });
    }
    await run({ Twilio: gbp(50) });
    expect(twilioPushes()).toEqual([]);
  } finally {
    await own.close();
  }
}, 120_000);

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
      throw new BalanceReadError('Twilio unavailable', null, 503);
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

describe('newestBurst', () => {
  const at = (...minutes: number[]) =>
    minutes.map((m) => ({ at: new Date(Date.UTC(2026, 11, 8, 13, 0) + m * 60_000) }));
  it('finds three failures 4 minutes apart, and names the newest of them', () => {
    const rows = at(44, 42, 40);
    expect(newestBurst(rows)).toBe(rows[0]);
  });
  it('finds nothing in three failures 6 minutes apart, though they sit inside a 10-minute look-back', () => {
    expect(newestBurst(at(46, 43, 40))).toBeUndefined();
  });
  it('skips an older failure that cannot join a burst and finds the newer three', () => {
    const rows = at(49, 42, 41, 40);
    expect(newestBurst(rows)).toBe(rows[1]);
  });
});

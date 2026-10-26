/**
 * Ruling 281: a bare hello that goes quiet gets one follow-up two hours after the greeting line,
 * on WhatsApp inside its 24-hour window, and never a second one. Wired as the production worker
 * wires it: the case router at the intake, then the queue's clock.
 *
 * The embedded test Postgres with its two seeded businesses, the fake providers and scripted models:
 * no key is read and nothing is spent. Everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import { conversationOf, receiveMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { GREETING_FOLLOW_UP_MS, queueGreetingFollowUp } from './greeting-follow-up';
import { createHandymanNotifier } from './handyman-notifier';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-23T09:15:00Z').getTime();
const now = () => new Date(clock);
const MINUTE = 60_000;
const pass = (ms: number) => void (clock += ms);
let serial = 300;
const mobile = () => `+447700900${serial++}`;

const client = new FakeModelClient({
  router: (call) =>
    call.system === CASE_ROUTER_SYSTEM
      ? {
          intent: 'new_enquiry',
          case_id: null,
          urgency: 'none',
          confidence: 0.9,
          entities: { job: null, location: null, when: null },
        }
      : routerReading(),
  specialist: () =>
    scopingReading({ facts: [{ key: 'job_type', value: 'flat pack' }], answeredSubjects: ['job'] }),
  composer: () => composerWrites('Yep, we do flat pack. What is it you need putting together?'),
});

const desk = (): DeskWorkerDeps => ({
  providers,
  now,
  quietMs: 0,
  desk: { client },
  caseRouter: true,
  holdingReply: true,
});

async function writesIn(
  from: string,
  body: string,
  channel: 'whatsapp' | 'sms' = 'whatsapp',
  process = true,
) {
  const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: `${prefix}${from}`,
      to: `${prefix}${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  if (process) await workDeskQueue(t.db, business, desk());
  return arrived;
}

/** The queue runs whatever has come due on the clock. */
async function queuePass() {
  await createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      notifier: createHandymanNotifier(t.db, providers),
    }),
  }).runDue();
}

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to).map((m) => m.body);
const FOLLOW_UP = DEFAULT_FIXED_LINES.greeting_follow_up;

describe('the follow-up to a bare hello (ruling 281)', () => {
  it('goes once, two hours after the greeting line, and never again', async () => {
    const phone = mobile();
    await writesIn(phone, 'Hiya');
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);

    pass(90 * MINUTE);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);

    pass(GREETING_FOLLOW_UP_MS - 90 * MINUTE + MINUTE);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting, FOLLOW_UP]);
    expect(FOLLOW_UP).toBe('Hi, just checking in. What can we help you with?');

    pass(3 * 24 * 60 * MINUTE);
    await queuePass();
    expect(sentTo(phone)).toHaveLength(2);

    // A second bare hello later gets the greeting line again, but no second follow-up.
    await writesIn(phone, 'Hello?');
    pass(GREETING_FOLLOW_UP_MS + MINUTE);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting, FOLLOW_UP, DEFAULT_FIXED_LINES.greeting]);
  });

  it('retries a pending greeting and waits two hours from its late delivery', async () => {
    const phone = mobile();
    const hi = await writesIn(phone, 'Hiya', 'whatsapp', false);
    await withBusiness(t.db, business, (scope) =>
      queueGreetingFollowUp(scope, { id: hi.turnId, channel: 'whatsapp' }, now()),
    );

    pass(GREETING_FOLLOW_UP_MS);
    await queuePass();
    expect(sentTo(phone)).toEqual([]);
    const jobs = await t.admin(
      'select status, attempts from queue.jobs where business_id=$1 and dedupe_key=$2',
      [business.businessId, `greeting_follow_up:${hi.turnId}`],
    );
    expect(jobs).toEqual([{ status: 'pending', attempts: 1 }]);

    pass(60 * MINUTE);
    await workDeskQueue(t.db, business, desk());
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);

    pass(GREETING_FOLLOW_UP_MS - 1);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);
    pass(1);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting, FOLLOW_UP]);
    pass(GREETING_FOLLOW_UP_MS);
    await queuePass();
    expect(sentTo(phone)).toHaveLength(2);
  });

  it('is not sent once the customer has written again', async () => {
    const phone = mobile();
    await writesIn(phone, 'Hi');
    pass(30 * MINUTE);
    await writesIn(phone, 'Just wondering if you do flat pack?');
    const before = sentTo(phone);
    pass(GREETING_FOLLOW_UP_MS);
    await queuePass();
    expect(sentTo(phone)).toEqual(before);
    expect(sentTo(phone)).not.toContain(FOLLOW_UP);
  });

  it('is not sent once Ben has taken the customer over', async () => {
    const phone = mobile();
    const hi = await writesIn(phone, 'Hello');
    await withBusiness(t.db, business, async (scope) =>
      setConversationControl(scope, {
        conversationId: (await conversationOf(scope, hi.partyId))!.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
      }),
    );
    pass(GREETING_FOLLOW_UP_MS + MINUTE);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);
  });

  it('is not sent once the WhatsApp window has shut', async () => {
    const phone = mobile();
    await writesIn(phone, 'Hey');
    // The worker was down: by the time the clock is read, a day has gone since the hello.
    pass(25 * 60 * MINUTE);
    await queuePass();
    expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting]);
  });

  it('is never put on the clock for an SMS', async () => {
    const phone = mobile();
    const hi = await writesIn(phone, 'Hi', 'sms');
    const jobs = await t.admin(
      "select id from queue.jobs where business_id=$1 and type='greeting.follow_up' and payload->>'turnId'=$2",
      [business.businessId, hi.turnId],
    );
    expect(jobs).toEqual([]);
    pass(GREETING_FOLLOW_UP_MS + MINUTE);
    await queuePass();
    expect(sentTo(phone)).not.toContain(FOLLOW_UP);
  });
});

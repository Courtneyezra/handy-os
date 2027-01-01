/**
 * The offer to refuse quote reminders on the desk as the production worker runs it (HAO-2015): the
 * real desk and case router over the one gate, with scripted models and in-memory providers. The gate
 * puts the offer on the first reply to each address and on no reply after it, a receipt for photos
 * included, and the desk's own record keeps it as said.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, createMediaDescriber } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import { receiveMessage, type InboundMedia } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { REMINDER_OPT_OUT_LINE } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { CUSTOMER_MEDIA_REVIEW_TEXT, DEFAULT_FIXED_LINES, openCaseFileOf } from '@handy-os/desk';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { memoryObjectStore } from '@handy-os/money';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
let serial = 800;
const mobile = () => `+447700900${serial++}`;

const image = {
  bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
  contentType: 'image/jpeg',
};

const reading = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
  ...over,
});

/** A bare "Hi" reads as unclear, as the live bench read it (case-routing.test.ts); anything else as an enquiry. */
const models = () =>
  new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? call.user.endsWith('\nHi')
          ? reading({ intent: 'unclear', confidence: 0.3 })
          : reading()
        : routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'dripping kitchen tap' }],
        answeredSubjects: ['job'],
      }),
    composer: () => composerWrites("Thanks, I can help with that. What's the postcode for the job?"),
  });

/** The worker as production runs it for these turns, with the offer switched on. */
function worker(client: FakeModelClient): DeskWorkerDeps {
  const store = memoryObjectStore({ durability: 'stored' });
  // No model key: a photo is held for a person and the customer gets the receipt for it.
  const describe = createMediaDescriber({ env: {}, read: (path) => store.get(path), onFailure: () => {} });
  return {
    providers,
    now,
    quietMs: 0,
    caseRouter: true,
    reminderOffer: true,
    media: { store, provider: { read: async () => image } },
    desk: { client, scoping: { describe } },
  };
}

async function writesIn(phone: string, body: string, media: InboundMedia[] = []) {
  clock += 60_000;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      media,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

const sentTo = (phone: string) => providers.messaging.sent.filter((m) => m.to === phone).map((m) => m.body);

it("puts the offer on the desk's first reply, and not on the receipt for the photos sent after it", async () => {
  const phone = mobile();
  const client = models();
  const asked = await writesIn(phone, 'My kitchen tap is dripping');
  await workDeskQueue(t.db, business, worker(client));
  expect(sentTo(phone).at(-1)).toBe(REMINDER_OPT_OUT_LINE);
  const replied = sentTo(phone).length;

  await writesIn(phone, '', [{ contentType: image.contentType, ref: 'photo' }]);
  await workDeskQueue(t.db, business, worker(client));
  await workDeskQueue(t.db, business, worker(client));
  expect(sentTo(phone).slice(replied)).toContain(CUSTOMER_MEDIA_REVIEW_TEXT);
  expect(sentTo(phone).filter((body) => body === REMINDER_OPT_OUT_LINE)).toHaveLength(1);

  // The desk's own record of what it said holds the offer once, on its first reply.
  const held = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, asked.partyId));
  const said = held!.file.turns.filter((turn) => turn.direction === 'outbound');
  expect(said.map((turn) => turn.body.includes(REMINDER_OPT_OUT_LINE))).toEqual([
    true,
    ...said.slice(1).map(() => false),
  ]);
});

it("puts the offer under the router's greeting, and on no reply after it", async () => {
  const phone = mobile();
  const client = models();
  await writesIn(phone, 'Hi');
  await workDeskQueue(t.db, business, worker(client));
  expect(sentTo(phone)).toEqual([DEFAULT_FIXED_LINES.greeting, REMINDER_OPT_OUT_LINE]);

  await writesIn(phone, 'My kitchen tap is dripping');
  await workDeskQueue(t.db, business, worker(client));
  expect(sentTo(phone).length).toBeGreaterThan(2);
  expect(sentTo(phone).filter((body) => body === REMINDER_OPT_OUT_LINE)).toHaveLength(1);
});

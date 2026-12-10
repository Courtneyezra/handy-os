/**
 * Intent: the spam choice the captain picked for Ben's card on 10 Dec 2026, after a sales message
 * from an unknown number: "it closes the card and ignores the number, with an undo".
 *
 * Played through the real inbound recording, desk queue, stall watch and API, on the embedded test
 * Postgres with a scripted model. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createApp, type Auth } from '@handy-os/api';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type ApiRouteKey } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { CUSTOMER_WAITING_MS, raiseCustomerWaiting } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { watchCustomerWaiting, workDeskQueue } from '@handy-os/worker';

let t: TestDatabase;
let business: SeededBusiness;
let auth: Auth;
let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
const providers = createFakeProviders();
const model = new FakeModelClient({
  router: (call) =>
    call.system === CASE_ROUTER_SYSTEM
      ? {
          intent: 'supplier_or_spam',
          case_id: null,
          urgency: 'none',
          confidence: 0.97,
          entities: { job: null, location: null, when: null },
        }
      : routerReading(),
});

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) =>
    linkLogin(scope, {
      partyId: business.parties.operator,
      provider: 'clerk',
      subject: 'user_seedoperator',
      by: systemActor('test'),
    }),
  );
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      ben: { provider: 'clerk', subject: 'user_seedoperator', expiresAt: new Date('2030-01-01T00:00:00Z') },
    }),
    clerkWebhookSigningSecret: null,
    now,
  };
}, 180_000);
afterAll(() => t.close());

async function api(key: ApiRouteKey, params: Record<string, string> = {}) {
  const route: { path: string; method?: string } = API_ROUTES[key];
  const path = Object.entries(params).reduce(
    (filled, [name, value]) => filled.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
  const response = await createApp({ auth }).request(`https://api.example.invalid${path}`, {
    method: route.method ?? 'GET',
    headers: {
      authorization: 'Bearer ben',
      [BUSINESS_HEADER]: business.businessId,
      'content-type': 'application/json',
    },
    ...(route.method === 'POST' ? { body: '{}' } : {}),
  });
  return { status: response.status, body: (await response.json()) as Record<string, never> };
}

async function writesIn(from: string, body: string) {
  clock += 60_000;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

/** The message is read by the worker, and the stall watch looks once its bound has passed. */
async function deskReads() {
  const pass = await workDeskQueue(t.db, business, {
    providers,
    now,
    quietMs: 0,
    desk: { client: model },
    caseRouter: true,
  });
  clock += CUSTOMER_WAITING_MS + 1_000;
  const watch = await watchCustomerWaiting(t.db, business, { now: now() });
  return { turns: pass.turns, carded: watch.raised };
}

interface Card {
  id: string;
  recovery?: { conversationId: string; customerPartyId: string; senderToIgnore?: string };
}
const cardOf = async (conversationId: string) =>
  ((await api('deskExceptions')).body as unknown as { items: Card[] }).items.find(
    (item) => item.recovery?.conversationId === conversationId,
  );
/** Who Activity still says is waiting for a first reply. */
const leads = async () =>
  ((await api('deskExceptions')).body as unknown as { leads: { conversationId: string }[] }).leads.map(
    (lead) => lead.conversationId,
  );
const ignoredOf = async (partyId: string) =>
  ((await api('deskCustomer', { partyId })).body as { ignored?: { addresses: string[]; since: string } })
    .ignored;

it('closes the card as spam, hears nothing more from that number, and Undo hears it again', async () => {
  const phone = '+447700900801';
  const other = '+447700900802';
  const pitch = await writesIn(phone, 'We offer a free accounts review for your business');
  const second = await writesIn(other, 'Cheap leads for trades, reply today');
  expect((await deskReads()).carded.sort()).toEqual([pitch.turnId, second.turnId].sort());

  const card = (await cardOf(pitch.conversationId))!;
  expect(card.recovery!.senderToIgnore).toBe(phone);
  const partyId = card.recovery!.customerPartyId;
  expect(await leads()).toContain(pitch.conversationId);
  const closedAt = new Date(clock).toISOString();
  expect((await api('closeAsSpam', { exceptionId: card.id })).status).toBe(200);
  expect(await cardOf(pitch.conversationId)).toBeUndefined();
  expect(await leads()).not.toContain(pitch.conversationId);
  expect(await ignoredOf(partyId)).toEqual({ addresses: [phone], since: closedAt });

  // A second sender ignored later leaves the first one's date alone.
  const otherCard = (await cardOf(second.conversationId))!;
  clock += 60_000;
  expect((await api('closeAsSpam', { exceptionId: otherCard.id })).status).toBe(200);
  expect((await ignoredOf(partyId))?.since).toBe(closedAt);

  const callsBefore = model.calls.length;
  const again = await writesIn(phone, 'Following up on our free review');
  const ignored = await deskReads();
  expect(ignored.turns).toContainEqual({
    turnId: again.turnId,
    outcome: { outcome: 'skipped', reason: 'prefiltered' },
  });
  expect(model.calls.length).toBe(callsBefore);
  expect(ignored.carded).toEqual([]);
  expect(providers.messaging.sent).toEqual([]);

  expect((await api('stopIgnoringSender', { partyId })).status).toBe(200);
  expect(await ignoredOf(partyId)).toBeUndefined();
  expect(await leads()).toContain(pitch.conversationId);
  expect(await ignoredOf(otherCard.recovery!.customerPartyId)).toMatchObject({ addresses: [other] });
  const after = await writesIn(phone, 'Are you still there');
  expect((await deskReads()).carded).toEqual([after.turnId]);
  expect(model.calls.length).toBeGreaterThan(callsBefore);
}, 180_000);

// The same choice must never be offered for someone who may be a customer.
it('offers no spam choice, and refuses one, unless the router read a stranger as not a customer', async () => {
  const phone = '+447700900803';
  const arrived = await writesIn(phone, 'The shower is still dripping');
  await withBusiness(t.db, business, (scope) =>
    raiseCustomerWaiting(scope, {
      jobId: null,
      conversationId: arrived.conversationId,
      turnId: arrived.turnId,
      lastReason: 'no_reply_drafted',
      by: systemActor('test'),
      at: now(),
    }),
  );
  const card = (await cardOf(arrived.conversationId))!;
  expect(card.recovery!.senderToIgnore).toBeUndefined();
  expect((await api('closeAsSpam', { exceptionId: card.id })).status).toBe(400);
  expect(await cardOf(arrived.conversationId)).toBeDefined();
  expect(await ignoredOf(card.recovery!.customerPartyId)).toBeUndefined();
}, 180_000);

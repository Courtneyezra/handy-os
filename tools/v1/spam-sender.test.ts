/**
 * Intent: the spam choice the captain picked for Ben's card on 10 Dec 2026, after a sales message
 * from an unknown number: "it closes the card and ignores the number, with an undo". And their ask
 * of the same day, "We need future suspected spams to be tagged and we can un-tick after manually
 * checking", with the floor of 70% they picked and the builder spec of HAO-937's piece 2.
 *
 * Played through the real inbound recording, desk queue, stall watch and API, on the embedded test
 * Postgres with a scripted model. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createApp, type Auth } from '@handy-os/api';
import { receiveMessage, setSpamTagFloor } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  REMINDER_OPT_OUT_LINE,
  systemActor,
  type ApiRouteKey,
  type DeskSpamTag,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { CUSTOMER_WAITING_MS, raiseCustomerWaiting } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { PRODUCTION_DESK_FLAGS, watchCustomerWaiting, workDeskQueue } from '@handy-os/worker';
import { leadScript, leadSend } from './scripted-production';

let t: TestDatabase;
let business: SeededBusiness;
let auth: Auth;
let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
const providers = createFakeProviders();
/** How sure the scripted case router is that what it reads is a sales message. */
let sure = 0.97;
const model = new FakeModelClient({
  router: (call) =>
    call.system === CASE_ROUTER_SYSTEM
      ? {
          intent: 'supplier_or_spam',
          case_id: null,
          urgency: 'none',
          confidence: sure,
          entities: { job: null, location: null, when: null },
        }
      : routerReading(),
  lead: leadScript(() => [leadSend('Thanks, we have your message. What needs doing?')]),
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
const spamOf = async (partyId: string) =>
  (
    (await api('deskCustomer', { partyId })).body as {
      spam?: { ticked: boolean; addresses: string[]; since: string };
    }
  ).spam;
const tags = async () => (await api('deskSpamTags')).body as unknown as { tags: DeskSpamTag[] };
const tagOf = async (address: string) => (await tags()).tags.find((tag) => tag.address === address);
const briefLines = async () => ((await api('deskBrief')).body as unknown as { lines: string[] }).lines;
// The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
// reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
const sentTo = (phone: string) =>
  providers.messaging.sent.filter(
    (message) => message.to === phone && message.body !== REMINDER_OPT_OUT_LINE,
  );

/** The desk as production runs it: the case router reads, then the lead agent answers. */
async function productionDeskReads() {
  return workDeskQueue(t.db, business, {
    providers,
    now,
    quietMs: 0,
    desk: { client: model },
    ...PRODUCTION_DESK_FLAGS,
  });
}

it('tags a stranger read as selling at 70% sure by default: no reply, no card, and later messages unread', async () => {
  const phone = '+447700900811';
  sure = 0.7;
  const pitch = await writesIn(phone, 'We can bring your business more leads every week');
  const read = await deskReads();
  expect(read.turns).toContainEqual({
    turnId: pitch.turnId,
    outcome: { outcome: 'skipped', reason: 'spam_tagged' },
  });
  expect(read.carded).toEqual([]);
  expect(await cardOf(pitch.conversationId)).toBeUndefined();
  expect(sentTo(phone)).toEqual([]);
  const tag = (await tagOf(phone))!;
  // No name came with the message, so their number is what Ben tells them apart by.
  expect(tag).toMatchObject({ name: phone, status: 'tagged', sure: 70, again: 0, call: false });
  expect(await spamOf(tag.partyId)).toMatchObject({ ticked: true, addresses: [phone] });
  expect(await briefLines()).toContain('1 sender tagged as spam to check.');

  const calls = model.calls.length;
  const again = await writesIn(phone, 'Did you see our offer');
  const unread = await deskReads();
  expect(unread.turns).toContainEqual({
    turnId: again.turnId,
    outcome: { outcome: 'skipped', reason: 'prefiltered' },
  });
  expect(model.calls.length).toBe(calls);
  expect(unread.carded).toEqual([]);
  expect((await tagOf(phone))!.again).toBe(1);

  // A stop in so many words still counts.
  await writesIn(phone, 'STOP');
  await deskReads();
  expect((await api('deskCustomer', { partyId: tag.partyId })).body).toMatchObject({
    stopContact: expect.anything() as unknown,
  });
  expect(sentTo(phone)).toEqual([]);

  // Looks right: the tag stays and nothing is left to check.
  expect((await api('confirmSpam')).status).toBe(200);
  expect((await tagOf(phone))!.status).toBe('checked');
  expect((await briefLines()).join(' ')).not.toContain('tagged as spam');
}, 180_000);

it('tags nobody under the floor in Business settings, and never a customer with a job', async () => {
  await withBusiness(t.db, business, (scope) => setSpamTagFloor(scope, 0.9, systemActor('test'), now()));
  const phone = '+447700900812';
  sure = 0.89;
  const unsure = await writesIn(phone, 'We could help with your marketing');
  expect((await deskReads()).carded).toEqual([unsure.turnId]);
  expect(await tagOf(phone)).toBeUndefined();

  sure = 0.99;
  await writesIn(business.customerPhone, 'We could help with your marketing');
  await deskReads();
  expect(await tagOf(business.customerPhone)).toBeUndefined();
}, 180_000);

it('unticking answers the latest message once, through the desk', async () => {
  const phone = '+447700900813';
  sure = 0.97;
  await writesIn(phone, 'My side gate needs a new latch, can you help');
  await productionDeskReads();
  const tag = (await tagOf(phone))!;
  expect(tag.status).toBe('tagged');
  expect(sentTo(phone)).toEqual([]);

  clock += 60_000;
  expect((await api('stopIgnoringSender', { partyId: tag.partyId })).status).toBe(200);
  expect((await api('stopIgnoringSender', { partyId: tag.partyId })).status).toBe(200);
  expect(await tagOf(phone)).toBeUndefined();
  await productionDeskReads();
  await productionDeskReads();
  expect(sentTo(phone)).toHaveLength(1);
  expect(await spamOf(tag.partyId)).toMatchObject({ ticked: false });

  // Ben's untick is the last word: the same reading never tags them again.
  const after = await writesIn(phone, 'Any time on Friday suits me');
  const read = await productionDeskReads();
  expect(read.turns).not.toContainEqual({
    turnId: after.turnId,
    outcome: { outcome: 'skipped', reason: 'spam_tagged' },
  });
  expect(await tagOf(phone)).toBeUndefined();

  const done = ((await api('deskHome')).body as unknown as { done: { kind: string; sure?: number }[] }).done;
  expect(done.map((item) => item.kind)).toEqual(expect.arrayContaining(['spam_tagged', 'spam_unticked']));
  expect(done.find((item) => item.kind === 'spam_tagged')?.sure).toBeDefined();
}, 180_000);

it('takes an untick again after a re-tick, before the desk has read anything', async () => {
  const phone = '+447700900814';
  sure = 0.97;
  await writesIn(phone, 'My fence panel came down in the wind, can you help');
  await productionDeskReads();
  const { partyId } = (await tagOf(phone))!;
  for (const press of ['stopIgnoringSender', 'tagSender', 'stopIgnoringSender'] as const) {
    clock += 60_000;
    expect((await api(press, { partyId })).status).toBe(200);
  }
  expect(await tagOf(phone)).toBeUndefined();
  await productionDeskReads();
  expect(sentTo(phone)).toHaveLength(1);
}, 180_000);

it('closes the card as spam, hears nothing more from that number, and Undo hears it again', async () => {
  // Under the floor the desk tags nobody itself, so the choice is Ben's on the card.
  await withBusiness(t.db, business, (scope) => setSpamTagFloor(scope, 1, systemActor('test'), now()));
  sure = 0.97;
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
  expect(await spamOf(partyId)).toEqual({ ticked: true, addresses: [phone], since: closedAt });

  // A second sender ignored later leaves the first one's date alone.
  const otherCard = (await cardOf(second.conversationId))!;
  clock += 60_000;
  expect((await api('closeAsSpam', { exceptionId: otherCard.id })).status).toBe(200);
  expect((await spamOf(partyId))?.since).toBe(closedAt);

  const callsBefore = model.calls.length;
  const again = await writesIn(phone, 'Following up on our free review');
  const ignored = await deskReads();
  expect(ignored.turns).toContainEqual({
    turnId: again.turnId,
    outcome: { outcome: 'skipped', reason: 'prefiltered' },
  });
  expect(model.calls.length).toBe(callsBefore);
  expect(ignored.carded).toEqual([]);
  expect(sentTo(phone)).toEqual([]);

  expect((await api('stopIgnoringSender', { partyId })).status).toBe(200);
  expect(await spamOf(partyId)).toMatchObject({ ticked: false, addresses: [phone] });
  expect(await leads()).toContain(pitch.conversationId);
  expect(await spamOf(otherCard.recovery!.customerPartyId)).toMatchObject({ addresses: [other] });
  const after = await writesIn(phone, 'Are you still there');
  // Undo queued what they sent while ignored, so the desk takes it up with the new message.
  const heard = await deskReads();
  expect(heard.turns[0]!.outcome).toMatchObject({
    outcome: 'handled',
    turnIds: expect.arrayContaining([again.turnId, after.turnId]) as unknown,
  });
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
  expect(await spamOf(card.recovery!.customerPartyId)).toBeUndefined();
}, 180_000);

/**
 * Ben's Messages inbox (`GET /v1/desk/messages`): every current customer conversation, newest
 * activity first, with its last message, who sent it and since when the customer has waited. An
 * embedded Postgres with two businesses, the seeded conversation and a fresh enquiry. Every person
 * here is invented.
 */
import { randomUUID } from 'node:crypto';
import { receiveMessage } from '@handy-os/comms';
import { API_ROUTES, BUSINESS_HEADER, DeskMessagesView, systemActor, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

/** Wednesday 7 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-07T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('desk-messages-test');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let enquiry: string;
let clock = NOW;

const LOGINS = ['ben', 'handyman', 'customer'] as const;
type Login = (typeof LOGINS)[number];

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2026-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  });

const get = (path: string, as: Login) =>
  app().request(`${ORIGIN}${path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });
const read = (as: Login) => get(API_ROUTES.deskMessages.path, as);
const inbox = async () => DeskMessagesView.parse(await (await read('ben')).json());
const seededRow = async () =>
  (await inbox()).rows.find((row) => row.conversationId === seeded.first.conversationId);

/** One more turn on the seeded customer's conversation. */
async function addTurn(turn: {
  direction: 'inbound' | 'outbound';
  at: Date;
  body: string;
  status?: 'pending' | 'failed';
  approver?: Actor;
  channel?: 'whatsapp' | 'call';
}) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    const channel = turn.channel ?? 'whatsapp';
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId: seeded.first.conversationId,
      direction: turn.direction,
      approver: turn.direction === 'outbound' ? (turn.approver ?? by) : null,
      channel,
      jobId: seeded.first.jobId,
      occurredAt: turn.at,
      body: turn.body,
      status: turn.status ?? (turn.direction === 'inbound' ? 'received' : 'sent'),
      retentionClass: 'conversation',
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: by,
      subjectId: id,
      jobId: seeded.first.jobId,
      payload: {
        conversationId: seeded.first.conversationId,
        direction: turn.direction,
        channel,
        jobId: seeded.first.jobId,
      },
      idempotencyKey: `desk-messages-turn:${id}`,
    });
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
      // The seed's two turns share the seed's own moment: put them on this test's clock, in order.
      for (const [id, minutesAgo] of [
        [business.inboundTurnId, 40],
        [business.outboundTurnId, 39],
      ] as const) {
        await scope.tx
          .update(schema.turns)
          .set({ occurredAt: ago(minutesAgo) })
          .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, id)));
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: by,
          subjectId: id,
          jobId: business.jobId,
          payload: {
            conversationId: business.conversationId,
            direction: id === business.inboundTurnId ? 'inbound' : 'outbound',
            channel: 'whatsapp',
            jobId: business.jobId,
          },
          idempotencyKey: `desk-messages-clock:${id}`,
        });
      }
    });
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [login, partyId] of Object.entries({
      ben: seeded.first.parties.operator,
      handyman: seeded.first.parties.contractor,
      customer: seeded.first.parties.customer,
    }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by });
  });
  const turn = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: 'whatsapp:+447700900411',
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hi, could you put a TV up\non the wall this week?',
      profileName: 'Robin Example',
      providerMessageId: randomUUID(),
    },
    { now: () => ago(5) },
  );
  if (turn.outcome !== 'recorded') throw new Error(turn.outcome);
  enquiry = turn.conversationId;
});

afterAll(() => t.close());

describe('the Messages inbox', () => {
  it('lists current customer conversations, newest activity first, with the last message and who sent it', async () => {
    const response = await read('ben');
    expect(response.status).toBe(200);
    const view = DeskMessagesView.parse(await response.json());
    expect(view.rows.map((row) => row.conversationId)).toEqual([enquiry, seeded.first.conversationId]);
    // A fresh enquiry: no job yet, her words on one line, and she waits on us.
    expect(view.rows[0]).toMatchObject({
      jobId: null,
      customerName: 'Robin Example',
      title: null,
      stage: null,
      holder: 'desk',
      holderName: null,
      last: {
        at: ago(5).toISOString(),
        from: 'customer',
        fromName: null,
        channel: 'whatsapp',
        body: 'Hi, could you put a TV up on the wall this week?',
      },
      waitingSince: ago(5).toISOString(),
    });
    // The seeded job: Ben wrote last, so nobody waits.
    expect(view.rows[1]).toMatchObject({
      jobId: seeded.first.jobId,
      customerName: 'Test Customer',
      stage: 'scoping',
      last: { at: ago(39).toISOString(), from: 'staff', channel: 'whatsapp' },
      waitingSince: null,
    });
    expect(view.rows[1]!.title).toEqual(expect.any(String));
    expect(view.rows[1]!.last.fromName).toEqual(expect.any(String));
  });

  it('carries no number and no email address', async () => {
    const json = JSON.stringify(await inbox());
    for (const hidden of [
      seeded.first.customerPhone,
      seeded.first.contractorPhone,
      seeded.first.customerEmail,
      '+447700900411',
    ])
      expect(json).not.toContain(hidden);
  });

  it('says the customer waits from her first unanswered message until words reach her', async () => {
    await addTurn({ direction: 'inbound', at: ago(30), body: 'It is the spout.' });
    await addTurn({ direction: 'inbound', at: ago(28), body: 'Any news?' });
    expect((await seededRow())?.waitingSince).toBe(ago(30).toISOString());
    // A reply still sending, and one that failed, answer nobody.
    await addTurn({ direction: 'outbound', at: ago(27), body: 'On it.', status: 'pending' });
    await addTurn({ direction: 'outbound', at: ago(26), body: 'On it.', status: 'failed' });
    expect((await seededRow())?.waitingSince).toBe(ago(30).toISOString());
    // The agent's reply reaches her.
    await addTurn({
      direction: 'outbound',
      at: ago(20),
      body: 'Thanks, a handyman will be in touch.',
      approver: 'agent:lead',
    });
    expect(await seededRow()).toMatchObject({
      last: { from: 'ai', fromName: null, body: 'Thanks, a handyman will be in touch.' },
      waitingSince: null,
    });
    // A call she makes is not a written message waiting on a reply.
    await addTurn({ direction: 'inbound', at: ago(15), body: '[Customer]: Hello', channel: 'call' });
    expect(await seededRow()).toMatchObject({
      last: { from: 'customer', channel: 'call' },
      waitingSince: null,
    });
  });

  it('names the handyman when he wrote last, and shows it on the thread too', async () => {
    await addTurn({
      direction: 'outbound',
      at: ago(10),
      body: 'I can come Thursday morning.',
      approver: `party:${seeded.first.parties.contractor}`,
    });
    const row = await seededRow();
    expect(row?.last).toMatchObject({ from: 'handyman', body: 'I can come Thursday morning.' });
    expect(row?.last.fromName).toEqual(expect.any(String));
    const thread = API_ROUTES.deskThread.response.parse(
      await (
        await get(API_ROUTES.deskThread.path.replace(':conversationId', seeded.first.conversationId), 'ben')
      ).json(),
    );
    expect(thread.messages.at(-1)).toMatchObject({
      from: 'handyman',
      fromName: row?.last.fromName,
      channel: 'whatsapp',
    });
    expect(thread.messages.find((message) => message.body === 'It is the spout.')).toMatchObject({
      from: 'customer',
    });
  });

  it('never lists a handyman’s or a staff member’s own thread, or another business’s', async () => {
    // The handyman writes to the business number himself.
    const own = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${seeded.first.contractorPhone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Running ten minutes late.',
        providerMessageId: randomUUID(),
      },
      { now: () => ago(2) },
    );
    if (own.outcome !== 'recorded') throw new Error(own.outcome);
    const ids = (await inbox()).rows.map((row) => row.conversationId);
    expect(ids).not.toContain(own.conversationId);
    expect(ids).not.toContain(seeded.second.conversationId);
    expect(ids).toHaveLength(2);
  });

  it('drops a conversation once its job is done with, and once a fortnight passes with no message', async () => {
    clock = new Date(NOW.getTime() + 15 * 24 * 60 * 60_000);
    expect((await inbox()).rows).toEqual([]);
    clock = NOW;
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'cancelled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, seeded.first.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: by,
        subjectId: seeded.first.jobId,
        jobId: seeded.first.jobId,
        payload: { from: 'scoping', to: 'cancelled' },
        idempotencyKey: `desk-messages-cancel:${seeded.first.jobId}`,
      });
    });
    expect((await inbox()).rows.map((row) => row.conversationId)).toEqual([enquiry]);
  });

  it('is Ben’s: a handyman or a customer cannot read it', async () => {
    expect((await read('handyman')).status).toBe(403);
    expect((await read('customer')).status).toBe(403);
  });
});

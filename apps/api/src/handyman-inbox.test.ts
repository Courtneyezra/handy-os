/** Inbox projection uses real scoped rows and the existing thread reader. */
import { randomUUID } from 'node:crypto';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { seedDashboardFixtures } from './fixtures';

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let fixtures: Awaited<ReturnType<typeof seedDashboardFixtures>>;
let app: ReturnType<typeof createApp>;
const now = new Date('2026-10-11T10:00:00Z');
const photos = memoryObjectStore();
const by = systemActor('inbox-test');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  fixtures = await seedDashboardFixtures(t.db, seeded.first, now);
  await withBusiness(t.db, seeded.first, async (scope) => {
    // Seed history must precede the fixed-clock assignment and subsequent turns.
    for (const [id, minutesAgo] of [
      [seeded.first.inboundTurnId, 40],
      [seeded.first.outboundTurnId, 39],
    ] as const) {
      await scope.tx
        .update(schema.turns)
        .set({ occurredAt: new Date(now.getTime() - minutesAgo * 60_000) })
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, id)));
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: id,
        jobId: seeded.first.jobId,
        payload: {
          conversationId: seeded.first.conversationId,
          direction: id === seeded.first.inboundTurnId ? 'inbound' : 'outbound',
          channel: 'whatsapp',
          jobId: seeded.first.jobId,
        },
        idempotencyKey: `inbox-seed-clock:${id}`,
      });
    }
    // Pin the seed's default-now assignment to the same clock as these messages.
    const [assignment] = await scope.tx
      .select()
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, seeded.first.jobId),
          eq(schema.assignments.contractorPartyId, seeded.first.parties.contractor),
        ),
      );
    if (!assignment) throw new Error('seed has no assignment');
    await scope.tx
      .update(schema.assignments)
      .set({ assignedAt: new Date('2026-10-11T09:30:00Z') })
      .where(
        and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.id, assignment.id)),
      );
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: by,
      subjectId: assignment.id,
      jobId: seeded.first.jobId,
      payload: {
        jobId: seeded.first.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        role: 'lead',
      },
      idempotencyKey: `inbox-assignment:${assignment.id}`,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'inbox-handyman',
      by,
    });
    await linkLogin(scope, {
      partyId: fixtures.otherHandyman,
      provider: 'clerk',
      subject: 'inbox-other',
      by,
    });
  });
  app = createApp({
    photos,
    auth: {
      db: t.db,
      now: () => now,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          ['handyman', 'other'].map((person) => [
            person,
            {
              provider: 'clerk',
              subject: `inbox-${person}`,
              expiresAt: new Date('2026-10-12T10:00:00Z'),
            },
          ]),
        ),
      ),
    },
  });
});
afterAll(() => t.close());

async function inbox(person = 'handyman', businessId = seeded.first.businessId) {
  return app.request(API_ROUTES.handymanInbox.path, {
    headers: {
      authorization: `Bearer ${person}`,
      [BUSINESS_HEADER]: businessId,
    },
  });
}

async function addTurn(
  jobId: string,
  direction: 'inbound' | 'outbound',
  at: Date,
  status?: 'pending' | 'failed',
) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const [original] = await scope.tx
      .select()
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.jobId, seeded.first.jobId)))
      .limit(1);
    if (!original) throw new Error('seed has no conversation');
    const id = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId: original.conversationId,
      direction,
      approver: direction === 'outbound' ? by : null,
      channel: 'whatsapp',
      jobId,
      occurredAt: at,
      body: direction === 'inbound' ? 'The side gate is open.' : 'Thanks, see you shortly.',
      status: status ?? (direction === 'inbound' ? 'received' : 'sent'),
      retentionClass: 'conversation',
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: by,
      subjectId: id,
      jobId,
      payload: { conversationId: original.conversationId, direction, channel: 'whatsapp', jobId },
      idempotencyKey: `inbox-turn:${id}`,
    });
    return id;
  });
}

describe('the handyman inbox', () => {
  it('lists only existing threads of his live lead assignments and exposes no contact identifiers', async () => {
    const response = await inbox();
    expect(response.status).toBe(200);
    const view = API_ROUTES.handymanInbox.response.parse(await response.json());
    expect(view.conversations.map((row) => row.jobId)).toEqual([seeded.first.jobId]);
    expect(view.conversations[0]).toMatchObject({ customerName: 'Test Customer', photoUrl: null });
    // The seeded job's quote is a draft waiting for him: her card carries the way into the check.
    expect(view.conversations[0]!.quoteToCheck).toBe(true);
    const json = JSON.stringify(view);
    for (const hidden of [
      seeded.first.customerPhone,
      seeded.first.contractorPhone,
      seeded.first.customerEmail,
    ])
      expect(json).not.toContain(hidden);
    expect(
      API_ROUTES.handymanInbox.response.parse(await (await inbox('other')).json()).conversations,
    ).toEqual([]);
    expect((await inbox('handyman', seeded.second.businessId)).status).toBe(401);
    expect(
      (
        await app.request(API_ROUTES.handymanInbox.path, {
          headers: { [BUSINESS_HEADER]: seeded.first.businessId },
        })
      ).status,
    ).toBe(401);
  });

  it('puts unanswered customer turns first; pending and failed sends do not clear the hint', async () => {
    // A newer answered conversation comes after the one that needs him.
    await addTurn(fixtures.jobs.worktop, 'inbound', new Date('2026-10-11T09:50:00Z'));
    await addTurn(fixtures.jobs.worktop, 'outbound', new Date('2026-10-11T09:51:00Z'));
    await addTurn(seeded.first.jobId, 'inbound', new Date('2026-10-11T09:40:00Z'));
    await addTurn(seeded.first.jobId, 'outbound', new Date('2026-10-11T09:41:00Z'), 'pending');
    await addTurn(seeded.first.jobId, 'outbound', new Date('2026-10-11T09:42:00Z'), 'failed');
    let view = API_ROUTES.handymanInbox.response.parse(await (await inbox()).json());
    expect(view.conversations.map((row) => [row.jobId, row.needsReply])).toEqual([
      [seeded.first.jobId, true],
      [fixtures.jobs.worktop, false],
    ]);
    expect(view.conversations[0]?.lastMessage.status).toBe('pending');
    await addTurn(seeded.first.jobId, 'outbound', new Date('2026-10-11T09:55:00Z'));
    view = API_ROUTES.handymanInbox.response.parse(await (await inbox()).json());
    expect(view.conversations.every((row) => !row.needsReply)).toBe(true);
    expect(view.conversations.map((row) => row.jobId)).toEqual([seeded.first.jobId, fixtures.jobs.worktop]);
  });

  it('does not turn pre-assignment messages into requests for this handyman', async () => {
    await addTurn(fixtures.jobs.grout, 'inbound', new Date('2026-10-10T00:00:00Z'));
    const view = API_ROUTES.handymanInbox.response.parse(await (await inbox()).json());
    expect(view.conversations.find((row) => row.jobId === fixtures.jobs.grout)?.needsReply).toBe(false);
  });
  it('returns a signed available job photo after an absent fixture photo', async () => {
    const storageKey = 'synthetic/inbox-photo.png';
    await photos.put(storageKey, new Uint8Array([1, 2, 3]), 'image/png');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.documents).values({
        id,
        businessId: scope.businessId,
        jobId: fixtures.jobs.grout,
        kind: 'customer_photo',
        storageKey,
        durability: 'local_only',
        retentionClass: 'job_record',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: by,
        subjectId: id,
        jobId: fixtures.jobs.grout,
        payload: { kind: 'customer_photo' },
        idempotencyKey: `inbox-photo:${id}`,
      });
    });
    const view = API_ROUTES.handymanInbox.response.parse(await (await inbox()).json());
    const url = view.conversations.find((row) => row.jobId === fixtures.jobs.grout)?.photoUrl;
    expect(url).toMatch(/^http:\/\/localhost\/object-reads\//);
    const response = await app.request(url!);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('the job thread', () => {
  it("carries the customer's photo on her message, as a link he can open", async () => {
    const storageKey = 'synthetic/thread-photo.png';
    await photos.put(storageKey, new Uint8Array([4, 5, 6]), 'image/png');
    const turnId = await withBusiness(t.db, seeded.first, async (scope) => {
      const documentId = randomUUID();
      await scope.tx.insert(schema.documents).values({
        id: documentId,
        businessId: scope.businessId,
        jobId: seeded.first.jobId,
        kind: 'customer_photo',
        storageKey,
        durability: 'local_only',
        retentionClass: 'job_record',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: by,
        subjectId: documentId,
        jobId: seeded.first.jobId,
        payload: { kind: 'customer_photo' },
        idempotencyKey: `thread-photo:${documentId}`,
      });
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId: seeded.first.conversationId,
        direction: 'inbound',
        approver: null,
        channel: 'whatsapp',
        jobId: seeded.first.jobId,
        occurredAt: new Date('2026-10-11T09:58:00Z'),
        body: '',
        media: [documentId],
        status: 'received',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: id,
        jobId: seeded.first.jobId,
        payload: {
          conversationId: seeded.first.conversationId,
          direction: 'inbound',
          channel: 'whatsapp',
          jobId: seeded.first.jobId,
        },
        idempotencyKey: `thread-photo-turn:${id}`,
      });
      return id;
    });
    const response = await app.request(API_ROUTES.handymanThread.path.replace(':jobId', seeded.first.jobId), {
      headers: { authorization: 'Bearer handyman', [BUSINESS_HEADER]: seeded.first.businessId },
    });
    expect(response.status).toBe(200);
    const view = API_ROUTES.handymanThread.response.parse(await response.json());
    const message = view.messages.find((row) => row.id === turnId);
    expect(message?.media).toEqual([{ url: expect.stringMatching(/object-reads\//), kind: 'photo' }]);
    const photo = await app.request(message!.media![0]!.url);
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]));
    // A message with words only carries no media at all.
    expect(view.messages.filter((row) => row.id !== turnId).every((row) => !row.media)).toBe(true);
  });

  it('puts a call the office took for him at the top of his inbox until he answers on the job', async () => {
    await addTurn(seeded.first.jobId, 'outbound', new Date('2026-10-11T09:59:00Z'));
    const answered = () =>
      inbox().then(async (response) => {
        const view = API_ROUTES.handymanInbox.response.parse(await response.json());
        return view.conversations.find((row) => row.jobId === seeded.first.jobId)!;
      });
    expect((await answered()).needsReply).toBe(false);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const turnId = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id: turnId,
        businessId: scope.businessId,
        conversationId: seeded.first.conversationId,
        direction: 'inbound',
        approver: null,
        channel: 'call',
        jobId: seeded.first.jobId,
        occurredAt: new Date('2026-10-11T09:59:30Z'),
        body: '[Customer]: Is he still coming?\n[Ben]: Yes, I will ask him to text you.',
        status: 'received',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: turnId,
        jobId: seeded.first.jobId,
        payload: {
          conversationId: seeded.first.conversationId,
          direction: 'inbound',
          channel: 'call',
          jobId: seeded.first.jobId,
        },
        idempotencyKey: `office-call-turn:${turnId}`,
      });
      const bridgeId = randomUUID();
      await scope.tx.insert(schema.bridgeCalls).values({
        id: bridgeId,
        businessId: scope.businessId,
        direction: 'inbound',
        status: 'completed',
        whisper: '',
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        customerPartyId: seeded.first.parties.customer,
        turnId,
      });
      await appendEvent(scope, {
        type: 'bridge.noted',
        actor: by,
        subjectId: bridgeId,
        payload: {},
        idempotencyKey: `office-call-bridge:${bridgeId}`,
      });
    });
    const row = await answered();
    expect(row.needsReply).toBe(true);
    expect(row.lastMessage).toMatchObject({ call: true, office: true });
    await addTurn(seeded.first.jobId, 'outbound', new Date('2026-10-11T09:59:50Z'));
    expect((await answered()).needsReply).toBe(false);
  });
});

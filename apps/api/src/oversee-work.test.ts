/**
 * Intent: HAO-1819 part skill-records. Oversee's work read (`GET /v1/desk/oversee/work`) groups the
 * business's jobs and commitments by the work itself: who holds it now, what is next, what closes it,
 * the incoming lead's conversation and stage, and a message as delivered only once its provider said so.
 *
 * An embedded Postgres with two businesses, a stub login and the real app. Every person is invented.
 */
import { API_ROUTES, BUSINESS_HEADER, exceptionKey, OverseeWork, systemActor } from '@handy-os/contracts';
import { raiseException, resolveException } from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { holdCommitment, readCommitments, syncCommitments } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('oversee-test');
const LOGINS = ['ben', 'handyman'] as const;

let t: TestDatabase;
let seeded: SeededBusinesses;

const request = (as: (typeof LOGINS)[number]) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-01-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  }).request(`${ORIGIN}${API_ROUTES.deskOverseeWork.path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });

const read = async () => {
  const response = await request('ben');
  expect(response.status).toBe(200);
  return OverseeWork.parse(await response.json());
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handyman',
      by,
    });
    await raiseException(scope, {
      jobId: seeded.first.jobId,
      kind: 'held',
      reason: 'lead_flag_x',
      context: {},
      key: `held:oversee:${seeded.first.jobId}`,
      by,
      at: NOW,
    });
    await raiseException(scope, {
      conversationId: seeded.first.conversationId,
      kind: 'held',
      reason: 'call_task',
      context: {
        callTask: { dueAt: '2026-12-30T12:00:00.000Z', outOfHours: false, mediaCount: 0, formFields: [] },
      },
      key: exceptionKey.callTask(seeded.first.conversationId),
      by,
      at: NOW,
    });
    await syncCommitments(scope, NOW);
  });
  // The other business has a card of its own, which the first business never sees.
  await withBusiness(t.db, seeded.second, async (scope) => {
    await raiseException(scope, {
      jobId: seeded.second.jobId,
      kind: 'held',
      reason: 'lead_flag_x',
      context: {},
      key: `held:oversee:${seeded.second.jobId}`,
      by,
      at: NOW,
    });
    await syncCommitments(scope, NOW);
  });
}, 120_000);
afterAll(() => t.close());

describe('Oversee work, read through the API', () => {
  it('groups the business by work, with the lead overview, stage and who is next', async () => {
    const work = await read();
    expect(work.business).toBe(seeded.first.businessId);
    const job = work.items.find((i) => i.id === seeded.first.jobId)!;
    // Handy's own skill holds the job's card, so it waits on Handy; the call is a person's.
    expect(job.state).toBe('queued');
    // The call is due first, so it is the next step.
    expect(job.nextStep).toBe('Call the customer back');
    expect(job.nextHolder).toMatch(/^Handy · /);
    expect(job.steps.map((x) => x.label).sort()).toEqual([
      'Call the customer back',
      'Check the payment',
      'Resolve the card',
    ]);
    expect(job.closes).toBe('The call is recorded on the card');
    expect(job.dueLabel).toBe('Review by Wed 30 Dec, 12:00');
    expect(job.lead!.overview).toEqual([
      '2 messages: 1 from the customer, 1 from Handy.',
      'Asked: “Hi, my kitchen tap is dripping. Can you take a look?”',
      'Handy last said: “Thanks for getting in touch. Is it dripping from the spout or the base?”',
    ]);
    const [row] = await t.admin<{ stage: string }>(`select stage from jobs where id = $1`, [
      seeded.first.jobId,
    ]);
    expect(['enquiry', 'quoted', 'booked', 'done']).toContain(job.lead!.stage);
    expect(row!.stage).toBeTruthy();
    expect(work.needsPerson).toBe(0);
    expect(work.items.every((i) => i.id !== seeded.second.jobId)).toBe(true);
  });

  it('does not take a sent message, or one the provider only accepted, for a delivery', async () => {
    expect((await read()).items.find((i) => i.id === seeded.first.jobId)!.receipt).toEqual({
      label: 'Sent; the provider has sent no receipt',
      delivered: false,
    });
    const accept = (status: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const [turn] = await scope.tx
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(
            and(
              eq(schema.turns.businessId, scope.businessId),
              eq(schema.turns.conversationId, seeded.first.conversationId),
              eq(schema.turns.direction, 'outbound'),
            ),
          );
        await scope.tx
          .update(schema.turns)
          .set({
            deliveryReceipts: [
              { channel: 'whatsapp', deliveryId: 'SM-oversee', status: status as 'accepted' },
            ],
          })
          .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turn!.id)));
        await appendEvent(scope, {
          type: 'turn.delivery_receipt_reconciled',
          actor: by,
          subjectId: turn!.id,
          payload: { channel: 'whatsapp', deliveryId: 'SM-oversee', status: 'delivered' },
          idempotencyKey: `oversee-test:${status}`,
          channel: 'whatsapp',
        });
      });
    await accept('accepted');
    expect((await read()).items.find((i) => i.id === seeded.first.jobId)!.receipt).toEqual({
      label: 'Accepted by the whatsapp provider; delivery not confirmed',
      delivered: false,
    });
    await accept('delivered');
    expect((await read()).items.find((i) => i.id === seeded.first.jobId)!.receipt).toEqual({
      label: 'Delivered on whatsapp',
      delivered: true,
    });
  });

  it('counts a step a person holds as the human workload', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const call = (await readCommitments(scope)).find((r) => r.conversationId && r.state === 'open')!;
      await holdCommitment(scope, {
        commitmentId: call.id,
        holder: 'seat:calls',
        holderPartyId: seeded.first.parties.operator,
        at: new Date(NOW.getTime() + 30_000),
      });
    });
    const work = await read();
    expect(work.needsPerson).toBe(1);
    expect(work.items.find((i) => i.id === seeded.first.jobId)).toMatchObject({
      state: 'needs_person',
      nextHolder: 'A person at the desk',
      nextStep: 'Call the customer back',
    });
  });

  it('shows what closed each step, and no human workload once all are closed', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await resolveException(scope, {
        key: exceptionKey.callTask(seeded.first.conversationId),
        resolution: 'cleared',
        by,
        at: new Date(NOW.getTime() + 60_000),
      });
      await resolveException(scope, {
        key: `held:oversee:${seeded.first.jobId}`,
        resolution: 'cleared',
        by,
        at: new Date(NOW.getTime() + 60_000),
      });
      await syncCommitments(scope, new Date(NOW.getTime() + 60_000));
    });
    const work = await read();
    const job = work.items.find((i) => i.id === seeded.first.jobId)!;
    // Both cards are closed, but the job's stage is not over, so the work waits on the next event.
    expect(job.state).toBe('waiting');
    // The two cards raised here, and the seeded receipt check Ben had already made.
    expect(job.steps.map((x) => x.closedBy).sort()).toEqual([
      'The card was resolved: checked',
      'The card was resolved: cleared',
      'The card was resolved: cleared',
    ]);
    // The seeded reply went out after the cards closed, and it is the latest thing done.
    expect(job.doneBy).toMatch(/^A person at the desk sent a message, /);
    expect(work.needsPerson).toBe(0);
  });

  it('refuses a handyman, who has no desk', async () => {
    expect((await request('handyman')).status).toBe(403);
  });
});

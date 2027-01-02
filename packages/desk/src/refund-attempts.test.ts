/**
 * Intent: HAO-453 review, the provider's late answer to an older try on a refund card, already refused,
 * does not wipe the newer try the provider may still confirm. It was read at the API until each attempt
 * carried one effect key (HAO-1774 part effect-keys), which a second press cannot ask under again while
 * the first is out; the record that keeps a stale answer off a newer attempt is the desk's, so it is
 * read here. Since the first mate's call at HAO-2170's review, no refund failure noted in this release
 * moves a card to a newer try: only a release from before it does, as it recorded a refusal.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EARLIER_REFUND_OUTSTANDING, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import {
  noteRefundFailed,
  prepareRefundAttempt,
  raiseRefund,
  refundAttemptKey,
  REFUND_PENDING,
} from './exceptions';

const BY = systemActor('test');
const at = new Date('2026-10-07T12:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

describe('a late answer to an older refund attempt', () => {
  it('records nothing once a newer attempt is on the card, which keeps its pending refund', async () => {
    // A newer attempt comes only from a refusal a release from before this one recorded before this
    // release's migration fenced it (`events_refund_key_fence`): the fence is off for this history.
    await t.admin('alter table events disable trigger events_refund_key_fence');
    const result = await withBusiness(t.db, seeded.first, async (scope) => {
      const card = await raiseRefund(scope, {
        jobId: seeded.first.jobId,
        subjectId: randomUUID(),
        amountPence: 1_000,
        guarantee: true,
        reason: 'cancelled',
        by: BY,
        at,
      });
      const attempt = {
        key: card.key,
        id: card.id,
        reason: 'cancelled' as const,
        by: BY,
        at,
        amountPence: 1_000,
        paymentReferences: ['fake_card_pay_1'],
      };
      const answer = (tried: string) =>
        noteRefundFailed(scope, {
          key: card.key,
          id: card.id,
          attempt: tried,
          reason: REFUND_PENDING,
          amountPence: 1_000,
          by: BY,
          at,
        });
      const older = (await prepareRefundAttempt(scope, attempt))!;
      // A release from before this one records the provider's refusal of the older try as it did: the
      // reason on the card, and a refund failure, which moves the card to a newer try.
      await scope.tx
        .update(schema.exceptions)
        .set({ context: { ...card.context, refundFailed: 'insufficient_funds' } })
        .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, card.id)));
      await appendEvent(scope, {
        type: 'exception.refund_failed',
        actor: BY,
        subjectId: card.id,
        payload: { reason: 'insufficient_funds' },
        idempotencyKey: `exception.refund_failed:${card.id}:0`,
        occurredAt: at,
        jobId: seeded.first.jobId,
      });
      const newer = (await prepareRefundAttempt(scope, attempt))!;
      const pending = await answer(newer);
      const stale = await answer(older);
      return { older, newer, pending: pending?.context, stale };
    }).finally(() => t.admin('alter table events enable trigger events_refund_key_fence'));
    expect(result.newer).not.toBe(result.older);
    expect(result.pending).toMatchObject({ refundFailed: REFUND_PENDING, pendingPence: 1_000 });
    expect(result.stale).toBeNull();
  });
});

// The first mate's call at HAO-2170's review: a refund failure noted on a card, whatever its reason,
// leaves the card's refund on the key it has, so no press asks for it again under a new one.
describe('a refund failure noted on a card', () => {
  it.each([
    ['another refund on the job is out, before any try', EARLIER_REFUND_OUTSTANDING, false],
    ['the provider refused its try', 'insufficient_funds', true],
  ])('keeps the card on its attempt key: %s', async (_, reason, tried) => {
    const result = await withBusiness(t.db, seeded.first, async (scope) => {
      const card = await raiseRefund(scope, {
        jobId: seeded.first.jobId,
        subjectId: randomUUID(),
        amountPence: 1_000,
        reason: 'goodwill',
        by: BY,
        at,
      });
      const attempt = tried
        ? await prepareRefundAttempt(scope, {
            key: card.key,
            id: card.id,
            reason: 'goodwill',
            by: BY,
            at,
            amountPence: 1_000,
            paymentReferences: ['fake_card_pay_1'],
          })
        : undefined;
      const noted = await noteRefundFailed(scope, {
        key: card.key,
        id: card.id,
        ...(attempt ? { attempt } : {}),
        reason,
        amountPence: 1_000,
        by: BY,
        at,
      });
      return { id: card.id, noted: noted?.context, key: await refundAttemptKey(scope, card.id) };
    });
    expect(result.noted).toMatchObject({ refundFailed: reason });
    expect(result.noted).not.toHaveProperty('pendingPence');
    expect(result.key).toBe(`refund:${result.id}:0`);
  });
});

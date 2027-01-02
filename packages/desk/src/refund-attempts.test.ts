/**
 * Intent: HAO-453 review, the provider's late answer to an older try on a refund card, already refused,
 * does not wipe the newer try the provider may still confirm. It was read at the API until each attempt
 * carried one effect key (HAO-1774 part effect-keys), which a second press cannot ask under again while
 * the first is out; the record that keeps a stale answer off a newer attempt is the desk's, so it is
 * read here.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { noteRefundFailed, prepareRefundAttempt, raiseRefund, REFUND_PENDING } from './exceptions';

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
      const answer = (tried: string, reason: string) =>
        noteRefundFailed(scope, {
          key: card.key,
          id: card.id,
          attempt: tried,
          reason,
          amountPence: 1_000,
          by: BY,
          at,
        });
      const older = (await prepareRefundAttempt(scope, attempt))!;
      await answer(older, 'insufficient_funds');
      const newer = (await prepareRefundAttempt(scope, attempt))!;
      const pending = await answer(newer, REFUND_PENDING);
      const stale = await answer(older, 'insufficient_funds');
      return { older, newer, pending: pending?.context, stale };
    });
    expect(result.newer).not.toBe(result.older);
    expect(result.pending).toMatchObject({ refundFailed: REFUND_PENDING, pendingPence: 1_000 });
    expect(result.stale).toBeNull();
  });
});

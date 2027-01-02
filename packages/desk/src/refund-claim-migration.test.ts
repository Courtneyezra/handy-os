/**
 * Intent: the review of HAO-1848, on the cutover. A release from before the refund claim keeps the
 * attempt it asked the provider for in the card's context, and asks again under it, without writing,
 * when it finds it there. The migration moves every recorded attempt, in every business, open card or
 * closed, to the card's claim, where this release reads it; such a release then finds none, has to
 * record one, and the database refuses it, so it never reaches the provider.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor, type RefundReason } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openException, raiseRefund, refundAttemptKey, refundOut } from './exceptions';

const BY = systemActor('test');
const at = new Date('2026-10-07T12:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase({ before: '0209_refund_claim_barrier' });
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

/**
 * What a release from before the claim wrote for a refund press, before asking the provider: the
 * attempt in the card's context, unless it found the card's current attempt there, and its event.
 * Answers the attempt it would then have asked the provider for.
 */
const olderReleaseRecords = async (
  scope: BusinessScope,
  cardId: string,
  reason: RefundReason,
  amountPence?: number,
) => {
  const [row] = await scope.tx
    .select()
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, cardId)))
    .for('update');
  const context = row!.context as { refundAttempt?: { key: string } };
  const attempt = await refundAttemptKey(scope, cardId);
  if (context.refundAttempt?.key === attempt) return attempt;
  await scope.tx
    .update(schema.exceptions)
    .set({
      context: {
        ...context,
        refundAttempt: { key: attempt, reason, ...(amountPence === undefined ? {} : { amountPence }) },
      },
    })
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, cardId)));
  await appendEvent(scope, {
    type: 'exception.refund_requested',
    actor: BY,
    subjectId: cardId,
    payload: { attempt, refundReason: reason },
    idempotencyKey: `exception.refund_requested:${attempt}`,
    occurredAt: at,
    jobId: row!.jobId!,
  });
  return attempt;
};

const refund = (scope: BusinessScope, jobId: string, amountPence: number) =>
  raiseRefund(scope, { jobId, subjectId: randomUUID(), amountPence, by: BY, at });

it("moves every attempt an older release recorded to its card's claim, and refuses that release's retry", async () => {
  // As an older release left them: an attempt out with the provider on an open card in each business,
  // and one asked before attempts kept their amount on a card it has since closed.
  const first = await withBusiness(t.db, seeded.first, async (scope) => {
    const open = await refund(scope, seeded.first.jobId, 1500);
    const closed = await refund(scope, seeded.first.jobId, 900);
    const attempt = await olderReleaseRecords(scope, open.id, 'customer_request', 1500);
    const closedAttempt = await olderReleaseRecords(scope, closed.id, 'goodwill');
    await scope.tx
      .update(schema.exceptions)
      .set({ resolvedAt: at, resolvedBy: BY, resolution: 'refunded' })
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, closed.id)));
    await appendEvent(scope, {
      type: 'exception.resolved',
      actor: BY,
      subjectId: closed.id,
      payload: { resolution: 'refunded', refundReason: 'goodwill' },
      idempotencyKey: `exception.resolved:${closed.id}`,
      occurredAt: at,
      jobId: seeded.first.jobId,
    });
    return { open, closed, attempt, closedAttempt };
  });
  const second = await withBusiness(t.db, seeded.second, async (scope) => {
    const open = await refund(scope, seeded.second.jobId, 700);
    return { open, attempt: await olderReleaseRecords(scope, open.id, 'quality', 700) };
  });

  await t.migrate();

  const cards = await t.admin<{ id: string; context: Record<string, unknown>; claim: unknown }>(
    'select id, context, refund_claim as claim from exceptions where id = any($1)',
    [[first.open.id, first.closed.id, second.open.id]],
  );
  expect(
    Object.fromEntries(cards.map((card) => [card.id, { context: card.context, claim: card.claim }])),
  ).toEqual({
    [first.open.id]: {
      context: { amountPence: 1500 },
      claim: { key: first.attempt, reason: 'customer_request', amountPence: 1500 },
    },
    [first.closed.id]: {
      context: { amountPence: 900 },
      claim: { key: first.closedAttempt, reason: 'goodwill' },
    },
    [second.open.id]: {
      context: { amountPence: 700 },
      claim: { key: second.attempt, reason: 'quality', amountPence: 700 },
    },
  });

  await withBusiness(t.db, seeded.first, async (scope) => {
    // This release reads the moved attempt as still out with the provider, for what it asked.
    const open = await openException(scope, first.open.key);
    expect(await refundOut(scope, open as Parameters<typeof refundOut>[1])).toEqual({ amountPence: 1500 });
  });
  // The older release's retry finds no attempt in the context, so it has to record one: refused.
  expect(
    await failure(
      withBusiness(t.db, seeded.first, (scope) =>
        olderReleaseRecords(scope, first.open.id, 'customer_request', 1500),
      ),
    ),
  ).toMatch(/carries a refund attempt in its context/);
  expect(
    await failure(
      withBusiness(t.db, seeded.second, (scope) =>
        olderReleaseRecords(scope, second.open.id, 'quality', 700),
      ),
    ),
  ).toMatch(/carries a refund attempt in its context/);
});

/**
 * Ben's queue: one open row per key, ranked by what is at stake and then by age, and a refund
 * above £250 is the founder's. Two businesses, so a missing filter would show the other's row.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  clearPaymentFailed,
  escalationsInHold,
  listOpenExceptions,
  raiseAnomaly,
  raiseCommunicationRecovery,
  raiseComplaint,
  raiseConversationHolds,
  raiseEscalation,
  raiseException,
  raisePaymentFailed,
  raiseReceiptToCheck,
  raiseRefund,
  reassignException,
  resolveException,
} from './exceptions';
import { readRefundLimit, RefundLimitError, setRefundLimit } from './refund-limit';

const BY = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const keysOf = async () => (await inFirst(listOpenExceptions)).map((row) => row.key);

describe('raiseException', () => {
  it('raises once while it is open, and again after it is resolved, with a new idempotency key', async () => {
    const jobId = seeded.first.jobId;
    const subjectId = randomUUID();
    const first = await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId, by: BY }));
    const again = await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId, by: BY }));
    expect(again.id).toBe(first.id);
    expect(await keysOf()).toContain(first.key);

    const raised = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where subject_id = $1 and type = 'exception.raised'`,
      [first.id],
    );
    expect(raised[0]!.n).toBe(1);

    expect(
      await inFirst((scope) => resolveException(scope, { key: first.key, resolution: 'cleared', by: BY })),
    ).toMatchObject({
      id: first.id,
    });
    expect(await keysOf()).not.toContain(first.key);
    // Resolving a row that is already closed does nothing.
    expect(
      await inFirst((scope) => resolveException(scope, { key: first.key, resolution: 'cleared', by: BY })),
    ).toBeNull();

    const second = await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId, by: BY }));
    expect(second.id).not.toBe(first.id);
    const keys = await t.admin<{ idempotency_key: string }>(
      `select idempotency_key from events where type = 'exception.raised' and subject_id in ($1, $2) order by seq`,
      [first.id, second.id],
    );
    expect(keys.map((row) => row.idempotency_key)).toEqual([
      `exception.raised:${first.key}`,
      `exception.raised:${first.key}:1`,
    ]);
    await inFirst((scope) => resolveException(scope, { key: second.key, resolution: 'cleared', by: BY }));
  });

  it('refuses a reason that is a sentence', async () => {
    await expect(
      inFirst((scope) =>
        raiseException(scope, {
          jobId: seeded.first.jobId,
          kind: 'held',
          reason: 'The customer is upset',
          context: {},
          key: `held:${randomUUID()}`,
          by: BY,
        }),
      ),
    ).rejects.toThrow(/word/);
  });

  it('ranks by urgency, and by age when the urgency is the same', async () => {
    const jobId = seeded.first.jobId;
    const early = randomUUID();
    const later = randomUUID();
    const receipt = randomUUID();
    const t0 = new Date('2026-10-06T08:00:00Z');
    const t1 = new Date('2026-10-06T09:00:00Z');
    await inFirst((scope) => raiseReceiptToCheck(scope, { jobId, documentId: receipt, by: BY, at: t0 }));
    await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId: later, by: BY, at: t1 }));
    await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId: early, by: BY, at: t0 }));

    const open = (await inFirst(listOpenExceptions)).map((row) => row.key);
    const complaints = open.filter((key) => key.startsWith('complaint:'));
    expect(complaints.slice(0, 2)).toEqual([`complaint:${early}`, `complaint:${later}`]);
    expect(open.indexOf(`complaint:${early}`)).toBeLessThan(open.indexOf(`receipt_to_check:${receipt}`));

    for (const key of [`complaint:${early}`, `complaint:${later}`, `receipt_to_check:${receipt}`])
      await inFirst((scope) => resolveException(scope, { key, resolution: 'cleared', by: BY }));
  });

  it('does not raise a receipt again once Ben has checked it', async () => {
    const jobId = seeded.first.jobId;
    const receipt = randomUUID();
    const key = `receipt_to_check:${receipt}`;
    const raised = await inFirst((scope) =>
      raiseReceiptToCheck(scope, { jobId, documentId: receipt, by: BY }),
    );
    expect(raised?.key).toBe(key);
    await inFirst((scope) => resolveException(scope, { key, resolution: 'cleared', by: BY }));

    const again = await inFirst((scope) =>
      raiseReceiptToCheck(scope, { jobId, documentId: receipt, by: BY }),
    );
    expect(again).toBeNull();
    expect((await inFirst(listOpenExceptions)).map((row) => row.key)).not.toContain(key);
  });

  it("gives a refund past the business's own limit to the founder, once it has set one", async () => {
    const jobId = seeded.second.jobId;
    const inSecond = <T>(work: (scope: BusinessScope) => Promise<T>) =>
      withBusiness(t.db, seeded.second, work);
    await expect(inSecond((scope) => setRefundLimit(scope, { pence: 100_001, by: BY }))).rejects.toThrow(
      RefundLimitError,
    );
    await inSecond((scope) => setRefundLimit(scope, { pence: 10_000, by: BY }));
    expect(await inSecond(readRefundLimit)).toBe(10_000);
    const above = await inSecond((scope) =>
      raiseRefund(scope, { jobId, subjectId: randomUUID(), amountPence: 10_001, by: BY }),
    );
    expect(above.assignee).toBe('founder');
    // The first business keeps £250.
    expect(await inFirst(readRefundLimit)).toBe(25_000);
  });

  it('gives a refund above £250 to the founder, and one of £250 to the desk', async () => {
    const jobId = seeded.first.jobId;
    const above = await inFirst((scope) =>
      raiseRefund(scope, { jobId, subjectId: randomUUID(), amountPence: 25_001, by: BY }),
    );
    const atLimit = await inFirst((scope) =>
      raiseRefund(scope, { jobId, subjectId: randomUUID(), amountPence: 25_000, by: BY }),
    );
    expect(above.assignee).toBe('founder');
    expect(atLimit.assignee).toBe('desk');
    expect(above.context).toEqual({ amountPence: 25_001 });

    const moved = await inFirst((scope) => reassignException(scope, { key: above.key, to: 'desk', by: BY }));
    expect(moved?.assignee).toBe('desk');
    // The same place again is not a second move.
    expect(
      await inFirst((scope) => reassignException(scope, { key: above.key, to: 'desk', by: BY })),
    ).toMatchObject({
      assignee: 'desk',
    });
    const moves = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where subject_id = $1 and type = 'exception.reassigned'`,
      [above.id],
    );
    expect(moves[0]!.n).toBe(1);
    // Back and forth, the same way twice over: each move is its own.
    for (const to of ['founder', 'desk', 'founder', 'desk'] as const)
      expect(
        await inFirst((scope) => reassignException(scope, { key: above.key, to, by: BY })),
      ).toMatchObject({
        assignee: to,
      });
    expect(
      await inFirst((scope) =>
        reassignException(scope, { key: `refund:${randomUUID()}`, to: 'founder', by: BY }),
      ),
    ).toBeNull();

    await inFirst(async (scope) => {
      await resolveException(scope, { key: above.key, resolution: 'refunded', by: BY });
      await resolveException(scope, { key: atLimit.key, resolution: 'refunded', by: BY });
    });
  });

  it('is one business’s queue only', async () => {
    const subjectId = randomUUID();
    const raised = await inFirst((scope) =>
      raiseComplaint(scope, { jobId: seeded.first.jobId, subjectId, by: BY }),
    );
    const theirs = await withBusiness(t.db, seeded.second, listOpenExceptions);
    expect(theirs.map((row) => row.key)).not.toContain(raised.key);
    await inFirst((scope) => resolveException(scope, { key: raised.key, resolution: 'cleared', by: BY }));
  });
});

describe('the ops console kinds (WP9; PRD section 6 requirement 26)', () => {
  const resolvedPayload = async (id: string) =>
    (
      await t.admin<{ payload: unknown }>(
        `select payload from events where subject_id = $1 and type = 'exception.resolved'`,
        [id],
      )
    ).map((row) => row.payload);

  it('reads the escalations a router hold names, and nothing from any other hold', () => {
    expect(escalationsInHold('router_escalation: complaint, urgent')).toEqual(['complaint', 'urgent']);
    expect(escalationsInHold('router_escalation: low_confidence')).toEqual(['low_confidence']);
    expect(escalationsInHold('callback: asked to be rung')).toEqual([]);
    expect(escalationsInHold(undefined)).toEqual([]);
  });

  // The founder's decision of 18 Nov 2026: what the desk hands Ben itself is an escalation, ranked as one, not a generic hold.
  it('reads the escalation in what the desk handed to Ben, and none for a hand-over that is no escalation', () => {
    expect(escalationsInHold('to ben, complaint: the fence was left half done')).toEqual(['complaint']);
    expect(escalationsInHold('to ben, legal: asks about their rights')).toEqual(['legal']);
    expect(escalationsInHold("to ben, anger: the customer's words carry anger (ruling 238)")).toEqual([
      'anger',
    ]);
    expect(escalationsInHold('to ben, minor: may be a child')).toEqual(['minor']);
    expect(escalationsInHold('to ben, pricing: asks for instalments')).toEqual([]);
    expect(escalationsInHold('to ben, no_dates: the diary has no day to offer this job')).toEqual([]);
    expect(escalationsInHold('router_notice: safety')).toEqual(['safety']);
    expect(escalationsInHold('router_escalation: anger')).toEqual(['anger']);
  });

  // The founder's instruction of 23 Nov 2026: a hand-over that names a complaint, a refund or a
  // safety matter in its note is ranked as that, whatever reason word the lead filed it under.
  // 24 Nov 2026: a refund is its own word, not a complaint; a note naming both is a complaint.
  it('reads a complaint, a refund or a safety matter named in the note of a hand-over filed under another word', () => {
    expect(escalationsInHold('to ben, other: she wants to complain about the mess left behind')).toEqual([
      'complaint',
    ]);
    expect(escalationsInHold('to ben, pricing: asks for a refund of the deposit')).toEqual(['refund']);
    expect(escalationsInHold('to ben, other: wants his money back')).toEqual(['refund']);
    expect(escalationsInHold('to ben, refund: wants the deposit back')).toEqual(['refund']);
    expect(escalationsInHold('to ben, other: says the shelf is unsafe and wants a refund')).toEqual([
      'safety',
      'refund',
    ]);
    // A complaint and a refund together are a complaint, whichever word the hand-over was filed under.
    expect(
      escalationsInHold('to ben, other: complains the fence was left half done and wants a refund'),
    ).toEqual(['complaint']);
    expect(escalationsInHold('to ben, complaint: wants her money back')).toEqual(['complaint']);
    expect(escalationsInHold('to ben, refund: she complained about the mess and wants it back')).toEqual([
      'complaint',
    ]);
    expect(escalationsInHold('To Ben, Complaint: the fence was left half done')).toEqual(['complaint']);
    // Whole words only, and a note that names none stays a hold.
    expect(escalationsInHold('to ben, pricing: asks whether the deposit is refundable')).toEqual([]);
    expect(escalationsInHold('to ben, other: wants a different day')).toEqual([]);
  });

  it('replaces a generic held-message card with the escalation its hold names, leaving the item held', async () => {
    const itemId = `held_${randomUUID()}`;
    const reason = 'to ben, complaint: the fence was left half done';
    // The card as it was raised before the hold's reason was read as an escalation.
    await inFirst((scope) =>
      raiseCommunicationRecovery(scope, {
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        sourceId: itemId,
        failureKind: 'unresolved_hold',
        itemId,
        by: BY,
      }),
    );
    expect(await keysOf()).toContain(`held:communication:unresolved_hold:${itemId}`);
    const project = () =>
      inFirst((scope) =>
        raiseConversationHolds(scope, {
          jobId: seeded.first.jobId,
          conversationId: seeded.first.conversationId,
          held: [{ id: itemId, exception: null, asked: 'words', reason }],
          by: BY,
        }),
      );
    await project();
    await project();
    const open = (await inFirst(listOpenExceptions)).filter((row) =>
      JSON.stringify(row.context).includes(itemId),
    );
    expect(open.map((c) => ({ kind: c.kind, reason: c.reason, urgency: c.urgency }))).toEqual([
      { kind: 'escalation', reason: 'complaint', urgency: 88 },
    ]);
    await inFirst((scope) =>
      raiseConversationHolds(scope, {
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        held: [],
        released: [{ itemId, reason }],
        by: BY,
      }),
    );
    expect(await keysOf()).not.toContain(`escalation:${itemId}`);
  });

  it('raises tree work held for a hand price as its own card, and resolves it when the hold is released', async () => {
    const itemId = `held_${randomUUID()}`;
    const reason = 'tree_work_priced_by_hand: the enquiry is for felling an oak';
    const project = (extra: object) =>
      inFirst((scope) =>
        raiseConversationHolds(scope, {
          jobId: seeded.first.jobId,
          conversationId: seeded.first.conversationId,
          held: [],
          by: BY,
          ...extra,
        }),
      );
    await project({ held: [{ id: itemId, exception: null, asked: 'words', reason }] });
    expect(await keysOf()).toContain(`held:tree_work_priced_by_hand:${itemId}`);
    const open = (await inFirst(listOpenExceptions)).find(
      (row) => row.key === `held:tree_work_priced_by_hand:${itemId}`,
    );
    expect({ kind: open?.kind, reason: open?.reason }).toEqual({
      kind: 'held',
      reason: 'tree_work_priced_by_hand',
    });
    await project({ released: [{ itemId, reason }] });
    expect(await keysOf()).not.toContain(`held:tree_work_priced_by_hand:${itemId}`);
  });

  it.each([
    ['to ben, complaint: the fence was left half done', 'complaint', 88],
    ['to ben, legal: asks about their rights', 'legal', 88],
    ["to ben, anger: the customer's words carry anger (ruling 238)", 'anger', 88],
    ["to ben, stress: the customer's words carry stress (ruling 238)", 'stress', 85],
    // The founder, 24 Nov 2026: a refund is its own card, ranked just under a complaint.
    ['to ben, other: wants a refund of the deposit', 'refund', 87],
    ['to ben, other: complains about the mess and wants a refund', 'complaint', 88],
  ] as const)(
    'raises a lead hand-over as an escalation card above every hold: %s',
    async (reason, expected, urgency) => {
      const itemId = `held_${randomUUID()}`;
      await inFirst((scope) =>
        raiseConversationHolds(scope, {
          jobId: seeded.first.jobId,
          conversationId: seeded.first.conversationId,
          held: [{ id: itemId, exception: null, asked: 'words', reason }],
          by: BY,
        }),
      );
      const open = (await inFirst(listOpenExceptions)).filter((row) =>
        JSON.stringify(row.context).includes(itemId),
      );
      expect(open.map((c) => ({ kind: c.kind, reason: c.reason, urgency: c.urgency }))).toEqual([
        { kind: 'escalation', reason: expected, urgency },
      ]);
      // A generic hold (`raiseCommunicationRecovery`) ranks at 60.
      expect(urgency).toBeGreaterThan(60);
      await inFirst((scope) =>
        raiseConversationHolds(scope, {
          jobId: seeded.first.jobId,
          conversationId: seeded.first.conversationId,
          held: [],
          released: [{ itemId, reason }],
          by: BY,
        }),
      );
      expect(await keysOf()).not.toContain(`escalation:${itemId}`);
    },
  );

  it('ranks an escalation by what is at stake, and raises it from the case file’s hold, once', async () => {
    const itemId = `held_${randomUUID()}`;
    const hold = (released: { itemId: string; reason: string }[] = []) =>
      inFirst((scope) =>
        raiseConversationHolds(scope, {
          jobId: seeded.first.jobId,
          conversationId: seeded.first.conversationId,
          held: released.length
            ? []
            : [
                {
                  id: itemId,
                  exception: null,
                  asked: 'gas smell',
                  reason: 'router_escalation: complaint, safety',
                },
              ],
          released,
          by: BY,
        }),
      );
    await hold();
    await hold();
    const cards = (await inFirst(listOpenExceptions)).filter((row) => row.kind === 'escalation');
    expect(
      cards.map((c) => ({ key: c.key, reason: c.reason, urgency: c.urgency, context: c.context })),
    ).toEqual([
      {
        key: `escalation:${itemId}`,
        reason: 'safety',
        urgency: 95,
        context: { escalations: ['safety', 'complaint'], itemId },
      },
    ]);
    const raised = await t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and subject_id = $2 and type = 'exception.raised'`,
      [seeded.first.businessId, cards[0]!.id],
    );
    expect(raised).toEqual([
      {
        payload: expect.objectContaining({
          kind: 'escalation',
          reason: 'safety',
          escalations: ['safety', 'complaint'],
        }),
      },
    ]);
    // The desk releasing the hold closes the card.
    await hold([{ itemId, reason: 'router_escalation: complaint, safety' }]);
    expect(await keysOf()).not.toContain(`escalation:${itemId}`);
    await expect(
      inFirst((scope) =>
        raiseEscalation(scope, { jobId: seeded.first.jobId, subjectId: 'x', escalations: [], by: BY }),
      ),
    ).rejects.toThrow(TypeError);
  });

  it('keeps one failed-payment card per job and stage, which the payment going through clears', async () => {
    const jobId = seeded.first.jobId;
    const failed = (paymentKey: string) =>
      inFirst((scope) =>
        raisePaymentFailed(scope, { jobId, stage: 'deposit', amountPence: 6_900, paymentKey, by: BY }),
      );
    const card = await failed('pay_1');
    expect((await failed('pay_2')).id).toBe(card.id);
    expect(card).toMatchObject({ kind: 'payment_failed', reason: 'deposit_failed', urgency: 75 });
    await inFirst((scope) => clearPaymentFailed(scope, { jobId, stage: 'deposit', by: BY }));
    expect(await keysOf()).not.toContain(card.key);
    expect(await resolvedPayload(card.id)).toEqual([{ resolution: 'cleared' }]);
  });

  it('records why a refund was given on the close, from the card when Ben names none', async () => {
    const jobId = seeded.first.jobId;
    const asked = await inFirst((scope) =>
      raiseRefund(scope, { jobId, subjectId: randomUUID(), amountPence: 1_000, reason: 'quality', by: BY }),
    );
    await inFirst((scope) => resolveException(scope, { key: asked.key, resolution: 'refunded', by: BY }));
    expect(await resolvedPayload(asked.id)).toEqual([{ resolution: 'refunded', refundReason: 'quality' }]);
    const named = await inFirst((scope) => raiseComplaint(scope, { jobId, subjectId: randomUUID(), by: BY }));
    await inFirst((scope) =>
      resolveException(scope, { key: named.key, resolution: 'refunded', refundReason: 'goodwill', by: BY }),
    );
    expect(await resolvedPayload(named.id)).toEqual([{ resolution: 'refunded', refundReason: 'goodwill' }]);
  });

  it('raises an anomaly once per check and job, with ids and pence only', async () => {
    const jobId = seeded.first.jobId;
    const raise = () =>
      inFirst((scope) =>
        raiseAnomaly(scope, {
          jobId,
          check: 'payout_exceeds_receipts',
          expectedPence: 100,
          actualPence: 900,
          by: BY,
        }),
      );
    const first = await raise();
    expect((await raise()).id).toBe(first.id);
    expect(first).toMatchObject({
      key: `anomaly:payout_exceeds_receipts:${jobId}`,
      reason: 'payout_exceeds_receipts',
      context: { check: 'payout_exceeds_receipts', expectedPence: 100, actualPence: 900 },
    });
  });
});

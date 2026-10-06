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
  listOpenExceptions,
  raiseComplaint,
  raiseException,
  raiseReceiptToCheck,
  raiseRefund,
  reassignException,
  resolveException,
} from './exceptions';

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

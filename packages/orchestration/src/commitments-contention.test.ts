/**
 * Intent: HAO-1780's review. A sweep that read a booking before its replacement existed and a sweep that
 * folds the replacement contend on separate database sessions; the callback key makes the second wait
 * for the first, and the two converge on the one commitment at the agreed time. A real PostgreSQL, since
 * PGlite has one connection and cannot make two sessions wait.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseException, resolveException } from '@handy-os/desk';
import { foldCard } from './commitment-sync';

const BY = systemActor('test');
const T0 = new Date('2026-10-06T10:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const nothing = () => ({ opened: 0, held: 0, closed: 0 });
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await realPostgres('commitments_contention');
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterAll(async () => t?.close());

const cardRow = (scope: BusinessScope, id: string) =>
  scope.tx
    .select()
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, id)))
    .then((rows) => rows[0]!);

const waiters = async () =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )
  )[0]!.n;

describe('a stale booking fold and a replacement fold on separate sessions', () => {
  it('contend for the callback key and leave one commitment, at the agreed time, on the replacement', async () => {
    const conversationId = seeded.first.conversationId;
    const bookedKey = `callback:${conversationId}:${randomUUID()}`;
    const slot = (from: number) => ({
      callback: { startsAt: minutes(from).toISOString(), endsAt: minutes(from + 30).toISOString() },
    });
    const first = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
    const booked = await first((scope) =>
      raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'callback_booked',
        context: slot(90),
        key: bookedKey,
        by: BY,
        at: minutes(1),
      }),
    );
    const staleBooking = await first((scope) => cardRow(scope, booked.id));
    const replacement = await first(async (scope) => {
      const raised = await raiseException(scope, {
        conversationId,
        kind: 'held',
        reason: 'call_back_now',
        context: { ...slot(95), replaces: booked.id },
        key: `call_back_now:${conversationId}:${randomUUID()}`,
        urgency: 95,
        by: BY,
        at: minutes(91),
      });
      await resolveException(scope, { key: bookedKey, resolution: 'cleared', by: BY, at: minutes(91) });
      return raised;
    });

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const bookingFolded = new Promise<void>((resolve) => (inserted = resolve));
    // Session A inserts the booking's commitment and keeps its transaction open.
    const stale = first(async (scope) => {
      await foldCard(scope, staleBooking, minutes(92), nothing());
      inserted();
      await held;
    });
    await bookingFolded;
    // Session B folds the replacement; its insert meets A's uncommitted one under the callback key.
    const winner = first(async (scope) =>
      foldCard(scope, await cardRow(scope, replacement.id), minutes(93), nothing()),
    );
    let waited = false;
    for (let i = 0; i < 60 && !waited; i++) {
      waited = (await waiters()) > 0;
      if (!waited) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    release();
    await Promise.all([stale, winner]);

    const rows = await t.admin<{ source_key: string; due_at: Date; due_basis: string; state: string }>(
      `select source_key, due_at, due_basis, state from commitments where business_id = $1 and conversation_id = $2`,
      [seeded.first.businessId, conversationId],
    );
    expect(rows).toHaveLength(1);
    expect(waited).toBe(true);
    expect(rows[0]).toMatchObject({
      source_key: `card:${replacement.id}`,
      due_at: minutes(90),
      due_basis: 'agreed',
      state: 'open',
    });
  });
});

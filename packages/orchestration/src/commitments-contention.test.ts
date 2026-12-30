/**
 * Intent: HAO-1780's review. Sweeps that overlap on separate database sessions converge on the one
 * commitment of a missed callback, through the unique callback key. A real PostgreSQL, since PGlite has
 * one connection and cannot make two sessions contend.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseException, resolveException } from '@handy-os/desk';
import { readCommitments, syncCommitments } from './index';

const BY = systemActor('test');
const T0 = new Date('2026-10-06T10:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await realPostgres('commitments_contention');
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterAll(async () => t?.close());

describe('overlapping commitment sweeps on separate sessions', () => {
  it('leave one live commitment for a booking and the card that replaces it', async () => {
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
    await first(async (scope) => {
      await raiseException(scope, {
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
    });
    await Promise.all([0, 1, 2, 3].map((n) => first((scope) => syncCommitments(scope, minutes(92 + n)))));
    const mine = (await first(readCommitments)).filter((r) => r.callbackKey === `callback:${booked.id}`);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ dueAt: minutes(90), dueBasis: 'agreed', state: 'open' });
  });
});

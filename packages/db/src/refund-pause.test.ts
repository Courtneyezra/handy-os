/**
 * Intent: HAO-1848, the captain's choice for the held payment refund release: refunds pause during an
 * update, from before the new code serves until the older build has gone; a refund already asked still
 * finishes and is recorded; refunds restart only once every refund already started is accounted for; the
 * older build cannot send, and never under a key moved past one already asked (the first mate's call on
 * that choice, and HAO-2170's finding that a key moved just before the fence could still be sent).
 * Migration 0209 holds all of it in the database; the older build's send is `dispatchEffect` without this
 * release's read of the earlier keys, as main's money code calls it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimEffect,
  dispatchEffect,
  readEffect,
  recordEffect,
  settleEffect,
  withBusiness,
  type BusinessScope,
} from './index';
import { createTestDatabase, seedTestBusinesses, type SeededBusiness, type TestDatabase } from './testing';

let t: TestDatabase;
let business: SeededBusiness;
const card = '7d1f3c2a-0000-4000-8000-00000000c0de';
const now = () => new Date();
/** Longer ago than the ten minutes a sender may still be asking within. */
const longAgo = () => new Date(Date.now() - 60 * 60 * 1000);

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const refund = (effectKey: string, at = now()) => ({
  effectKey,
  kind: 'refund' as const,
  operation: 'refund_payment',
  subjectRef: 'job:0001',
  amountPence: 1500,
  provider: 'stripe',
  at,
});
const paused = async () =>
  (await t.admin<{ paused: boolean }>('select handy_refunds_paused() as paused'))[0]!.paused;
const rowOf = (key: string) => withBusiness(t.db, business, (scope) => readEffect(scope, key));

/** A send as the older build makes it: record, claim and ask, with no read of earlier keys. */
const olderBuildSends = (effectKey: string, asked: string[]) =>
  dispatchEffect(t.db, business, {
    ...refund(effectKey),
    send: async () => {
      asked.push(effectKey);
      return { status: 'confirmed' as const, providerReference: `re_${asked.length}` };
    },
  });

/** A refund claimed and answered, as a send that finished at `at`. */
const sentAndAnswered = async (effectKey: string, state: 'confirmed' | 'failed', at: Date) => {
  await withBusiness(t.db, business, (scope) => recordEffect(scope, refund(effectKey, at)));
  await withBusiness(t.db, business, (scope) => claimEffect(scope, effectKey, at));
  await withBusiness(t.db, business, (scope) => settleEffect(scope, effectKey, { state }, at));
};

describe('refunds paused for an update', () => {
  it('starts a database that holds a business paused, and one that holds none running', async () => {
    const older = await createTestDatabase({ before: '0209_refund_key_fence' });
    try {
      await seedTestBusinesses(older.db);
      await older.migrate();
      const [row] = await older.admin<{ paused: boolean }>('select handy_refunds_paused() as paused');
      expect(row!.paused).toBe(true);
    } finally {
      await older.close();
    }
    expect(await paused()).toBe(false);
  });

  it('refuses every refund send while paused and asks nothing, but records what the provider already did', async () => {
    await t.admin('select handy_pause_refunds()');
    try {
      const asked: string[] = [];
      await expect(olderBuildSends(`refund:refund:${card}:0`, asked)).rejects.toThrow(
        /refunds are paused for an update/,
      );
      await expect(
        dispatchEffect(t.db, business, {
          ...refund(`refund:refund:${card}-vouched:0`),
          earlierKeysRead: true,
          send: async () => {
            asked.push('vouched');
            return { status: 'confirmed' as const };
          },
        }),
      ).rejects.toThrow(/refunds are paused for an update/);
      expect(asked).toEqual([]);
      expect(await rowOf(`refund:refund:${card}:0`)).toBeNull();

      // The provider's own word on a refund nobody here had claimed: claimed and settled in one transaction.
      const told = `refund:refund:${card}-told:0`;
      await withBusiness(t.db, business, async (scope) => {
        await recordEffect(scope, refund(told));
        await claimEffect(scope, told, now());
        await settleEffect(scope, told, { state: 'confirmed', providerReference: 're_told' }, now());
      });
      expect((await rowOf(told))?.state).toBe('confirmed');

      // A card payment's refund is not a desk refund, and is not paused.
      await dispatchEffect(t.db, business, {
        ...refund(`card-refund:${card}`),
        operation: 'refund_saved_card',
        send: async () => ({ status: 'confirmed' as const }),
      });
      expect((await rowOf(`card-refund:${card}`))?.state).toBe('confirmed');
    } finally {
      // The switch itself, past the resume's check: the refund told of above was answered just now.
      await t.admin('alter table effect_intents disable trigger effect_intents_refund_pause');
    }
  });

  it('resumes only once no sender may still be asking, and then sends once', async () => {
    // Its own database, so no refund another test answered just now holds the pause.
    const own = await createTestDatabase();
    const first = (await seedTestBusinesses(own.db)).first;
    const inOwn = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(own.db, first, work);
    try {
      const out = `refund:refund:${card}:0`;
      await inOwn((scope) => recordEffect(scope, refund(out, longAgo())));
      await inOwn((scope) => claimEffect(scope, out, longAgo()));
      await own.admin('select handy_pause_refunds()');
      await expect(own.admin('select handy_resume_refunds()')).rejects.toThrow(
        `refunds stay paused: a sender may still be asking the payment provider under ${out}`,
      );
      await inOwn((scope) => settleEffect(scope, out, { state: 'failed' }, longAgo()));
      await own.admin('select handy_resume_refunds()');
      const [row] = await own.admin<{ paused: boolean }>('select handy_refunds_paused() as paused');
      expect(row!.paused).toBe(false);

      const asked: string[] = [];
      const next = `refund:refund:${card}-next:0`;
      const sent = await dispatchEffect(own.db, first, {
        ...refund(next),
        send: async () => {
          asked.push(next);
          return { status: 'failed' as const };
        },
      });
      expect([sent.sent, asked]).toEqual([true, [next]]);

      // A refund answered within the last ten minutes may have a sender still asking for its next part.
      await own.admin('select handy_pause_refunds()');
      await expect(own.admin('select handy_resume_refunds()')).rejects.toThrow(`under ${next}`);
    } finally {
      await own.close();
    }
  });
});

describe('a refund under a key moved past one already asked', () => {
  it('refuses the older build’s send under it and asks nothing, and takes one that read the earlier keys', async () => {
    await sentAndAnswered(`refund:refund:${card}-moved:0`, 'failed', longAgo());
    const asked: string[] = [];
    await expect(olderBuildSends(`refund:refund:${card}-moved:1`, asked)).rejects.toThrow(
      `refund refund:refund:${card}-moved:1 is under a key moved past one already asked of the payment provider`,
    );
    expect(asked).toEqual([]);
    expect(await rowOf(`refund:refund:${card}-moved:1`)).toBeNull();

    const read = await dispatchEffect(t.db, business, {
      ...refund(`refund:refund:${card}-moved:1`),
      earlierKeysRead: true,
      send: async () => {
        asked.push('read');
        return { status: 'confirmed' as const };
      },
    });
    expect([read.sent, read.intent.state, asked]).toEqual([true, 'confirmed', ['read']]);
  });

  it('lets the older build send under a key moved from one nothing was asked under', async () => {
    const asked: string[] = [];
    const sent = await olderBuildSends(`refund:refund:${card}-unasked:1`, asked);
    expect([sent.sent, sent.intent.state, asked]).toEqual([
      true,
      'confirmed',
      [`refund:refund:${card}-unasked:1`],
    ]);
  });
});

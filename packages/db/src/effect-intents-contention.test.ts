/**
 * Intent: HAO-1783, the contention test. Two workers claim the same effect key at once against a real
 * PostgreSQL: exactly one is told to ask the provider, and the other reads the held effect.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { claimEffect, readEffect, recordEffect, settleEffect, withBusiness } from './index';
import { realPostgres, seedTestBusinesses, type SeededBusiness, type TestDatabase } from './testing';

let t: TestDatabase;
let business: SeededBusiness;
const at = new Date('2026-12-01T10:00:00Z');
beforeAll(async () => {
  t = await realPostgres('effect_contention');
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(async () => t?.close());

const intent = (effectKey: string) => ({
  effectKey,
  kind: 'message' as const,
  operation: 'agent.desk',
  subjectRef: 'turn:0001',
  provider: 'whatsapp',
  at,
});

it('lets one of two workers ask the provider for one key', async () => {
  let release!: () => void;
  const answer = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  let loserReturned = false;
  const worker = async () => {
    const claimed = await withBusiness(t.db, business, async (scope) => {
      await recordEffect(scope, intent('message:two-workers'));
      return (await claimEffect(scope, 'message:two-workers', at)).claimed;
    });
    if (!claimed) {
      loserReturned = true;
      return false;
    }
    calls += 1;
    await answer;
    await withBusiness(t.db, business, (scope) =>
      settleEffect(scope, 'message:two-workers', { state: 'confirmed', providerReference: 'SM_1' }, at),
    );
    return true;
  };
  const both = Promise.all([worker(), worker()]);
  // The losing worker has answered, held, while the winner's provider call is still out: it waited for
  // nothing and asked nothing.
  await expect.poll(() => loserReturned).toBe(true);
  expect(calls).toBe(1);
  release();
  expect((await both).sort()).toEqual([false, true]);
  expect(calls).toBe(1);
  const stored = await withBusiness(t.db, business, (scope) => readEffect(scope, 'message:two-workers'));
  expect([stored!.state, stored!.submissions, stored!.providerReference]).toEqual(['confirmed', 1, 'SM_1']);
});

it('makes the second claim of a key wait for the first, then read it as claimed', async () => {
  await withBusiness(t.db, business, (scope) => recordEffect(scope, intent('message:claim-race')));
  let firstHolds!: () => void;
  const hold = new Promise<void>((resolve) => (firstHolds = resolve));
  let firstClaimed!: () => void;
  const claimedFirst = new Promise<void>((resolve) => (firstClaimed = resolve));
  const first = withBusiness(t.db, business, async (scope) => {
    const claim = await claimEffect(scope, 'message:claim-race', at);
    firstClaimed();
    await hold;
    return claim.claimed;
  });
  await claimedFirst;
  let secondDone = false;
  const second = withBusiness(t.db, business, (scope) => claimEffect(scope, 'message:claim-race', at)).then(
    (claim) => ((secondDone = true), claim.claimed),
  );
  // The second claim is either waiting on the first's row lock or has already answered.
  await expect
    .poll(async () => {
      const [waiting] = await t.admin<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
      );
      return secondDone || waiting!.n > 0;
    })
    .toBe(true);
  firstHolds();
  expect([await first, await second]).toEqual([true, false]);
});

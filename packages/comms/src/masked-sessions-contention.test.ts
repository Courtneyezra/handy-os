import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { createParty } from '@handy-os/identity';
import { closeMaskedSession, endMaskedSession, maskedSessionAt, openMaskedSession } from './masked-sessions';

const BY = systemActor('test');
const NOW = new Date('2026-10-06T09:00:00Z');
const POOL = ['+447700900581', '+447700900582'];
let t: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(async () => {
  await t?.close();
});
const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
const person = () =>
  inside((scope) => createParty(scope, { displayName: 'Invented Person', createdFrom: 'staff', by: BY }));
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

it.each(['customer', 'handyman'] as const)(
  'concurrent jobs sharing a %s get distinct free numbers',
  async (shared) => {
    const [a, b, c] = await Promise.all([person(), person(), person()]);
    const pairs =
      shared === 'customer'
        ? [
            { customerPartyId: a!, contractorPartyId: b! },
            { customerPartyId: a!, contractorPartyId: c! },
          ]
        : [
            { customerPartyId: a!, contractorPartyId: c! },
            { customerPartyId: b!, contractorPartyId: c! },
          ];
    const inputs = await Promise.all(
      pairs.map((pair) =>
        inside(async (scope) => ({
          ...pair,
          jobId: (await openEnquiryJob(scope, { customerPartyId: pair.customerPartyId, by: BY })).jobId,
          pool: POOL,
          preferred: POOL[0],
          by: BY,
        })),
      ),
    );
    const opened = latch();
    const release = latch();
    const first = inside(async (scope) => {
      const session = await openMaskedSession(scope, inputs[0]!, NOW);
      opened.release();
      await release.promise;
      return session;
    });
    await opened.promise;
    const second = inside((scope) => openMaskedSession(scope, inputs[1]!, NOW));
    const settled = Promise.allSettled([first, second]);
    try {
      await expect
        .poll(
          async () => {
            const rows = await t.admin<{ n: number }>(
              'select count(*)::integer n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
            );
            return rows[0]!.n;
          },
          { timeout: 5000, interval: 25 },
        )
        .toBeGreaterThan(0);
    } finally {
      release.release();
      await settled;
    }
    const sessions = await Promise.all([first, second]);
    expect(sessions.map((session) => session?.poolNumber)).toEqual(POOL);
    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i]!;
      expect(
        await inside((scope) =>
          maskedSessionAt(
            scope,
            {
              poolNumber: session!.poolNumber,
              fromPartyId: shared === 'customer' ? a! : c!,
            },
            NOW,
          ),
        ),
      ).toMatchObject({ jobId: inputs[i]!.jobId });
    }
  },
);

it('claims an expired session once when two transactions close it', async () => {
  const customerPartyId = await person();
  const contractorPartyId = await person();
  const jobId = await inside(
    async (scope) => (await openEnquiryJob(scope, { customerPartyId, by: BY })).jobId,
  );
  const session = await inside((scope) =>
    openMaskedSession(scope, { jobId, customerPartyId, contractorPartyId, pool: POOL, by: BY }, NOW),
  );
  await inside((scope) => endMaskedSession(scope, { jobId, graceDays: 0, by: BY }, NOW));
  const closed = latch();
  const release = latch();
  const input = { jobId, reason: 'expired' as const, by: BY };
  const first = inside(async (scope) => {
    const result = await closeMaskedSession(scope, input, NOW);
    closed.release();
    await release.promise;
    return result;
  });
  await closed.promise;
  const second = inside((scope) => closeMaskedSession(scope, input, NOW));
  const settled = Promise.allSettled([first, second]);
  try {
    await expect
      .poll(
        async () => {
          const rows = await t.admin<{ n: number }>(
            'select count(*)::integer n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
          );
          return rows[0]!.n;
        },
        { timeout: 5000, interval: 25 },
      )
      .toBeGreaterThan(0);
  } finally {
    release.release();
    await settled;
  }
  expect(await Promise.all([first, second])).toEqual([true, false]);
  expect(
    await t.admin<{ type: string }>(
      "select type from events where subject_id = $1 and type = 'masking.session_closed'",
      [session!.id],
    ),
  ).toEqual([{ type: 'masking.session_closed' }]);
});

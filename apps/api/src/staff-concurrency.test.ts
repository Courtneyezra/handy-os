/**
 * Two owners removed at the same moment, against a private real PostgreSQL (PGlite runs one query
 * at a time, so it cannot show an overlap): the business keeps one who can sign in, whichever way
 * each is removed. Source: the task goal, "refuses to remove or demote the last owner".
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { realPostgres, seedTestBusinesses, type RealPostgres } from '@handy-os/db/testing';
import { assignRole, linkLogin, loadPrincipal, revokeStaff, StaffRefusedError } from '@handy-os/identity';

let t: RealPostgres;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  t = await realPostgres();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const by = systemActor('staff-concurrency-test');

const twoOwners = async () => {
  const [a, b] = [seeded.first.parties.owner, seeded.first.parties.admin];
  await withBusiness(t.db, seeded.first, async (scope) => {
    await assignRole(scope, { partyId: a, role: 'owner', by });
    await assignRole(scope, { partyId: b, role: 'owner', by });
    for (const [partyId, subject] of [
      [a, `user_a_${randomUUID()}`],
      [b, `user_b_${randomUUID()}`],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by });
  });
  return [a, b] as const;
};

const remove = (partyId: string, what: 'role' | 'logins') =>
  withBusiness(t.db, seeded.first, (scope) =>
    revokeStaff(scope, {
      partyId,
      by: partyActor(seeded.first.parties.operator),
      ...(what === 'role' ? { what, role: 'owner' as const } : { what }),
    }),
  );

it.each([
  ['both owner roles', 'role', 'role'],
  ['both sets of logins', 'logins', 'logins'],
  ['one role and the other’s logins', 'role', 'logins'],
] as const)('removing %s at once leaves one owner who can sign in', async (_name, first, second) => {
  const [a, b] = await twoOwners();
  const settled = await Promise.allSettled([remove(a, first), remove(b, second)]);
  expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const refused = settled.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  expect(refused.reason).toBeInstanceOf(StaffRefusedError);
  expect(refused.reason).toMatchObject({ refusal: 'last_owner' });
  const survivors = await withBusiness(t.db, seeded.first, async (scope) => {
    const out: string[] = [];
    for (const partyId of [a, b]) {
      const holdsOwner = (await loadPrincipal(scope, partyId))?.roles.includes('owner');
      const [login] = await scope.tx
        .select({ id: schema.loginIdentities.id })
        .from(schema.loginIdentities)
        .where(
          and(
            eq(schema.loginIdentities.businessId, scope.businessId),
            eq(schema.loginIdentities.partyId, partyId),
            isNull(schema.loginIdentities.revokedAt),
            isNotNull(schema.loginIdentities.linkedAt),
          ),
        );
      if (holdsOwner && login) out.push(partyId);
    }
    return out;
  });
  expect(survivors).toHaveLength(1);
});

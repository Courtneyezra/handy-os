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
import {
  assignRole,
  claimLogin,
  inviteStaff,
  linkLogin,
  lockStaff,
  listStaff,
  loadPrincipal,
  revokeStaff,
  StaffRefusedError,
} from '@handy-os/identity';
import { setHandymanActive } from './handymen';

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

let counter = 0;
/** A person invited as owner who is also a handyman with a login of his own. */
const handymanInvitedAsOwner = async () => {
  counter += 1;
  const phone = `07700 9003${String(counter).padStart(2, '0')}`;
  const subject = `user_h_${randomUUID()}`;
  const principal = {
    businessId: seeded.first.businessId,
    partyId: seeded.first.parties.operator,
    roles: ['operator' as const],
  };
  const made = await withBusiness(t.db, seeded.first, async (scope) => {
    const invited = await inviteStaff(scope, { name: 'Hal Example', phone, role: 'owner', by });
    await assignRole(scope, { partyId: invited.partyId, role: 'contractor', by });
    await linkLogin(scope, { partyId: invited.partyId, provider: 'clerk', subject, by });
    return invited;
  });
  return { partyId: made.partyId, subject, principal, loginId: made.loginId, contact: made.to!.value };
};

it('stopping a handyman leaves a staff invitation to him standing', async () => {
  const { partyId, principal } = await handymanInvitedAsOwner();
  await setHandymanActive(t.db, principal, partyId, false, {});
  const [standing] = await withBusiness(t.db, seeded.first, (scope) => listStaff(scope, new Date(), partyId));
  expect(standing).toMatchObject({ invitedAs: 'owner' });
});

it('a handyman stop waits for a staff change in progress, then sees the owner role it gave', async () => {
  const { partyId, subject, principal, loginId, contact } = await handymanInvitedAsOwner();
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => (release = resolve));
  let holding!: () => void;
  const holds = new Promise<void>((resolve) => (holding = resolve));
  // A staff change takes the lock and keeps it while the stop is started.
  const claim = withBusiness(t.db, seeded.first, async (scope) => {
    await lockStaff(scope);
    holding();
    await mayFinish;
    return claimLogin(scope, { loginId, provider: 'clerk', subject, by, verifiedContacts: [contact] });
  });
  await holds;
  let stop: Promise<unknown> = Promise.resolve();
  try {
    let stopped = false;
    const stopping = setHandymanActive(t.db, principal, partyId, false, {}).finally(() => {
      stopped = true;
    });
    stop = stopping;
    // Wait until the stop is queued on the lock, not for a fixed time.
    let waiting = 0;
    for (let tries = 0; tries < 200 && !waiting; tries += 1) {
      const [row] = await t.admin<{ n: number }>(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted",
      );
      waiting = row!.n;
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(waiting).toBeGreaterThan(0);
    expect(stopped).toBe(false);
    release();
    expect(await claim).toBe('already_linked');
    await expect(stopping).resolves.toMatchObject({ active: false });
    const outcome = await withBusiness(t.db, seeded.first, async (scope) => {
      const logins = await scope.tx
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
      return { roles: (await loadPrincipal(scope, partyId))?.roles, signsIn: logins.length > 0 };
    });
    // The stop ran after the claim, saw the owner role, and so left the login he needs.
    expect(outcome).toEqual({ roles: ['owner'], signsIn: true });
  } finally {
    // A failed assertion must not leave the claim's transaction open.
    release();
    await Promise.allSettled([claim, stop]);
  }
});

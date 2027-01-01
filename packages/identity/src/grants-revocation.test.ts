/**
 * Intent: HAO-2022 finding 5, revoking races an act. A command that acts under a grant checks it with
 * `requireGrant` and writes its act in the same transaction. A revocation that arrives between the two,
 * on a separate session of a real PostgreSQL, waits until that transaction ends; one that committed
 * first refuses the check. PGlite has one connection and cannot make two sessions wait.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  failure,
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { grantScoped, requireGrant, revokeScoped, setScopedGrants } from './grants';

const OP = 'tell_tenant';
let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await realPostgres('grants_revocation');
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) =>
    setScopedGrants(scope, { on: true, by: systemActor('grants-revocation-test'), at: new Date() }),
  );
}, 300_000);
afterAll(async () => t?.close());

const run = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

async function aGrant() {
  const subject = randomUUID();
  const { grantId } = await run((scope) =>
    grantScoped(scope, {
      grantorPartyId: business.parties.owner,
      holderPartyId: business.parties.operator,
      subjects: [subject],
      operations: [OP],
      validFrom: new Date(Date.now() - 60_000),
      at: new Date(),
    }),
  );
  return { subject, grantId };
}

const revoke = (grantId: string) =>
  run((scope) => revokeScoped(scope, { grantorPartyId: business.parties.owner, grantId, at: new Date() }));

const sessionsWaitingOnALock = async () =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )
  )[0]!.n;

it('a revocation that arrives while a command holds the grant waits until the command’s transaction ends', async () => {
  const { subject, grantId } = await aGrant();
  let release!: () => void;
  let checked!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const grantChecked = new Promise<void>((resolve) => (checked = resolve));

  const acting = run(async (scope) => {
    const { grant } = await requireGrant(scope, business.parties.operator, { operation: OP, subject });
    checked();
    await released;
    return grant.id;
  });
  await grantChecked;

  let revoked = false;
  const revoking = revoke(grantId).then((result) => {
    revoked = true;
    return result;
  });
  try {
    // Until the revocation is seen waiting on the command's lock, or lands without waiting.
    const deadline = Date.now() + 10_000;
    while (!revoked && (await sessionsWaitingOnALock()) === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(revoked, 'the revocation landed while the command still acted under the grant').toBe(false);
    expect(await sessionsWaitingOnALock()).toBeGreaterThan(0);
  } finally {
    // A failed reading still ends the command's transaction, so the file's connections close.
    release();
  }
  expect(await acting).toBe(grantId);
  expect(await revoking).toEqual({ revoked: true, version: 2 });
});

it('a revocation that committed first refuses the check', async () => {
  const { subject, grantId } = await aGrant();
  await revoke(grantId);
  const check = run((scope) => requireGrant(scope, business.parties.operator, { operation: OP, subject }));
  expect(await failure(check)).toMatch(/may not tell_tenant/);
});

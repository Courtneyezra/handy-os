/**
 * Scoped grants (split from HAO-1784): the permission check answers by subject as well as by role, a
 * grant is issued by one command, refused while the switch is off, and revoked by another, and a
 * command's check reads the grants at its own clock, not at a time its caller names. Fixtures are the
 * seeded businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, withBusiness } from '@handy-os/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  grantScoped,
  loadPrincipalWithGrants,
  readGrants,
  requireGrant,
  revokeScoped,
  scopedGrantsOn,
  setScopedGrants,
} from './grants';
import { can, PermissionDeniedError } from './permissions';

let t: TestDatabase;
let seeded: SeededBusinesses;
const BY = systemActor('grants-test');
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setScopedGrants(scope, { on: true, by: BY, at: new Date() }),
  );
});
afterAll(() => t.close());
afterEach(() => vi.useRealTimers());

const OP = 'tell_tenant';
const T0 = new Date('2027-04-16T22:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

const give = (over: Partial<Parameters<typeof grantScoped>[1]> & { subject: string }) => {
  const { subject, ...rest } = over;
  return withBusiness(t.db, seeded.first, (scope) =>
    grantScoped(scope, {
      grantorPartyId: seeded.first.parties.owner,
      holderPartyId: seeded.first.parties.operator,
      subjects: [subject],
      operations: [OP],
      validFrom: T0,
      at: T0,
      ...rest,
    }),
  );
};

const asks = (partyId: string, subject: string, at: Date, operation = OP) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const principal = await loadPrincipalWithGrants(scope, partyId);
    return principal ? can(principal, { operation, subject, at }) : false;
  });

/** What `requireGrant` answers with the clock at `at`. */
const checkAt = (at: Date, subject: string) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  return withBusiness(t.db, seeded.first, (scope) =>
    requireGrant(scope, seeded.first.parties.operator, { operation: OP, subject }),
  );
};

describe('can answers a scoped request by the grants, never by a role', () => {
  it('allows the named holder, operation and subject inside the window, and nothing else', async () => {
    const subject = randomUUID();
    const other = randomUUID();
    await give({ subject, validUntil: minutes(60) });
    const operator = seeded.first.parties.operator;
    expect(await asks(operator, subject, minutes(5))).toBe(true);
    expect(await asks(operator, other, minutes(5))).toBe(false);
    expect(await asks(operator, subject, minutes(5), 'another_operation')).toBe(false);
    expect(await asks(operator, subject, minutes(-1))).toBe(false);
    expect(await asks(operator, subject, minutes(60))).toBe(false);
    expect(await asks(seeded.first.parties.tenant, subject, minutes(5))).toBe(false);
  });

  it('refuses the owner, who holds every capability, a scoped operation no grant names', async () => {
    expect(await asks(seeded.first.parties.owner, randomUUID(), T0)).toBe(false);
  });

  it('stops allowing the operation at the next check after the grant is revoked', async () => {
    const subject = randomUUID();
    const { grantId } = await give({ subject });
    expect((await checkAt(minutes(1), subject)).grant.id).toBe(grantId);
    const revoked = await withBusiness(t.db, seeded.first, (scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(2) }),
    );
    expect(revoked).toEqual({ revoked: true, version: 2 });
    expect(await failure(checkAt(minutes(3), subject))).toMatch(/may not tell_tenant/);
    const again = await withBusiness(t.db, seeded.first, (scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(3) }),
    );
    expect(again).toEqual({ revoked: false, version: 2 });
  });
});

describe('the check a command makes', () => {
  it('reads the grant at its own clock: a window that has closed refuses, and the act is dated when it was checked', async () => {
    const subject = randomUUID();
    await give({ subject, validUntil: minutes(30) });
    const inside = await checkAt(minutes(10), subject);
    expect(inside.at).toEqual(minutes(10));
    // The ask carries no time, so a caller cannot date its act back into the window.
    expect(await failure(checkAt(minutes(31), subject))).toMatch(/may not tell_tenant/);
    expect(await failure(checkAt(minutes(-1), subject))).toMatch(/may not tell_tenant/);
  });
});

describe('the command that issues a grant', () => {
  it('records the grant and a grant.issued event by the grantor, once for the same id and content', async () => {
    const subject = randomUUID();
    const id = randomUUID();
    const first = await give({ subject, id });
    const again = await give({ subject, id });
    expect(first).toEqual({ grantId: id, granted: true });
    expect(again).toEqual({ grantId: id, granted: false });
    const events = await t.admin<{ actor: string; party_id: string }>(
      `select actor, party_id from events where subject_id = $1 and type = 'grant.issued'`,
      [id],
    );
    expect(events).toEqual([
      { actor: `party:${seeded.first.parties.owner}`, party_id: seeded.first.parties.operator },
    ]);
  });

  it('refuses the same id for a different grant', async () => {
    const id = randomUUID();
    await give({ subject: randomUUID(), id });
    expect(await failure(give({ subject: randomUUID(), id }))).toMatch(/already used for a different grant/);
  });

  it('refuses a grantor who cannot manage roles, a holder of another business, and a grant with no subject or a wildcard', async () => {
    const subject = randomUUID();
    const byTenant = give({ subject, grantorPartyId: seeded.first.parties.tenant });
    await expect(byTenant).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(await failure(byTenant)).toMatch(/may not roles.manage/);
    await expect(give({ subject, holderPartyId: seeded.second.parties.operator })).rejects.toThrow(
      /holder is not a party of this business/,
    );
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        grantScoped(scope, {
          grantorPartyId: seeded.first.parties.owner,
          holderPartyId: seeded.first.parties.operator,
          subjects: [],
          operations: [OP],
          validFrom: T0,
          at: T0,
        }),
      ),
    ).rejects.toThrow(/at least one subject/);
    await expect(give({ subject, operations: ['*'] })).rejects.toThrow(/not an operation word/);
  });

  it('issues nothing while the switch is off, as it is in a business that never turned it on', async () => {
    const second = seeded.second;
    expect(await withBusiness(t.db, second, scopedGrantsOn)).toBe(false);
    const issue = withBusiness(t.db, second, (scope) =>
      grantScoped(scope, {
        grantorPartyId: second.parties.owner,
        holderPartyId: second.parties.operator,
        subjects: [randomUUID()],
        operations: [OP],
        validFrom: T0,
        at: T0,
      }),
    );
    expect(await failure(issue)).toMatch(/scoped grants are switched off/);
    const stored = await t.admin<{ n: number }>(
      `select count(*)::int as n from access_grants where business_id = $1 and operations ? $2`,
      [second.businessId, OP],
    );
    expect(stored).toEqual([{ n: 0 }]);
  });

  it('shows a holder their own grants and a manager anyone’s, and nobody else', async () => {
    const subject = randomUUID();
    await give({ subject, scope: 'the repair at the flat' });
    const read = (reader: string) =>
      withBusiness(t.db, seeded.first, (scope) => readGrants(scope, reader, seeded.first.parties.operator));
    expect((await read(seeded.first.parties.operator)).some((g) => g.subjects.includes(subject))).toBe(true);
    expect((await read(seeded.first.parties.owner)).some((g) => g.scope?.includes('the flat'))).toBe(true);
    expect(await failure(read(seeded.first.parties.tenant))).toMatch(/may not roles.manage/);
  });
});

describe('a grant has one home, and the build before it still runs', () => {
  it('keeps role_assignments.scopes, so a role written as the build before writes it still lands, and no role carries rights in it', async () => {
    // The build before this one names the column in its insert of a role, as drizzle writes a defaulted column.
    const id = randomUUID();
    const { businessId, parties } = seeded.first;
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.execute(
        sql`insert into role_assignments (id, business_id, party_id, role, scopes, granted_by)
            values (${id}, ${businessId}, ${parties.tenant}, 'customer', default, ${BY})`,
      );
      await appendEvent(scope, {
        type: 'role.assigned',
        actor: BY,
        subjectId: id,
        payload: { partyId: parties.tenant, role: 'customer' },
        idempotencyKey: `role.assigned:${id}`,
      });
    });
    const scoped = await t.admin<{ n: number }>(
      `select count(*)::int as n from role_assignments where scopes <> '{}'::jsonb`,
    );
    expect(scoped).toEqual([{ n: 0 }]);
  });

  it('the database refuses a grant that names no subject', async () => {
    const insert = t.admin(
      `insert into access_grants (business_id, holder_party_id, subjects, operations, valid_from, granted_by)
       values ($1, $2, '[]', '["x"]', now(), 'system:test')`,
      [seeded.first.businessId, seeded.first.parties.operator],
    );
    expect(await failure(insert)).toMatch(/access_grants_shape_check/);
  });
});

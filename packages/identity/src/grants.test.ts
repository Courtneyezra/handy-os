/**
 * Scoped grants (slice 6, part urgent-report of HAO-1774): the permission check answers by subject as
 * well as by role, a grant is issued by one command and revoked by another, and the one home of a
 * grant is `access_grants`, not a column of `role_assignments`. Fixtures are the seeded businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { grantScoped, loadPrincipalWithGrants, readGrants, requireGrant, revokeScoped } from './grants';
import { can, PermissionDeniedError } from './permissions';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const OP = CLOSE_NIGHT_REPORT_NO_VISIT_OPERATION;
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
    const subject = randomUUID();
    expect(await asks(seeded.first.parties.owner, subject, T0)).toBe(false);
  });

  it('stops allowing the operation at the next read after the grant is revoked', async () => {
    const subject = randomUUID();
    const { grantId } = await give({ subject });
    const operator = seeded.first.parties.operator;
    const read = () =>
      withBusiness(t.db, seeded.first, (scope) =>
        requireGrant(scope, operator, { operation: OP, subject, at: minutes(1) }),
      );
    expect((await read()).grant.id).toBe(grantId);
    const revoked = await withBusiness(t.db, seeded.first, (scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(2) }),
    );
    expect(revoked).toEqual({ revoked: true, version: 2 });
    expect(await failure(read())).toMatch(/may not close_night_report_no_visit/);
    const again = await withBusiness(t.db, seeded.first, (scope) =>
      revokeScoped(scope, { grantorPartyId: seeded.first.parties.owner, grantId, at: minutes(3) }),
    );
    expect(again).toEqual({ revoked: false, version: 2 });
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

  it('refuses a grantor who cannot manage roles, a holder of another business, and a grant with no subject', async () => {
    const subject = randomUUID();
    const byTenant = give({ subject, grantorPartyId: seeded.first.parties.tenant });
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
    await expect(give({ subject, operations: ['*'] as never })).rejects.toThrow(/not an operation word/);
    await expect(byTenant).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('shows a holder their own grants and a manager anyone’s, and nobody else', async () => {
    const subject = randomUUID();
    await give({ subject, scope: 'the night report at the flat' });
    const read = (reader: string) =>
      withBusiness(t.db, seeded.first, (scope) => readGrants(scope, reader, seeded.first.parties.operator));
    expect((await read(seeded.first.parties.operator)).some((g) => g.subjects.includes(subject))).toBe(true);
    expect((await read(seeded.first.parties.owner)).some((g) => g.scope?.includes('night report'))).toBe(
      true,
    );
    expect(await failure(read(seeded.first.parties.tenant))).toMatch(/may not roles.manage/);
  });
});

describe('a grant has one home: access_grants', () => {
  it('role_assignments no longer has a scopes column, and access_grants has its own table', async () => {
    const columns = await t.admin<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_name in ('role_assignments', 'access_grants') and column_name in ('scopes', 'operations')`,
    );
    expect(columns).toEqual([{ table_name: 'access_grants', column_name: 'operations' }]);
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

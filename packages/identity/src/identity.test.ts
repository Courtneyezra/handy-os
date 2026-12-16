/**
 * Roles as data, the one permission check, and the auth seam, over two seeded businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  partyActor,
  ROLE_CAPABILITIES,
  ROLES,
  type Capability,
  type Role,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { authenticate, createStubAuthProvider, type AuthIdentity } from './auth';
import { linkLogin } from './logins';
import { addIdentifier, createParty, phonesOfParties } from './parties';
import { can, PermissionDeniedError, requireCapability, type Principal } from './permissions';
import { assignRole, loadPrincipal, revokeRole } from './roles';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const principal = (...roles: Role[]): Principal => ({
  businessId: randomUUID(),
  partyId: randomUUID(),
  roles,
});
const granted = (role: Role) => CAPABILITIES.filter((c) => can(principal(role), c));

describe('roles and permissions as data', () => {
  it('every role has its grants written down, and every grant is a known capability', () => {
    expect(Object.keys(ROLE_CAPABILITIES).sort()).toEqual([...ROLES].sort());
    for (const role of ROLES)
      for (const capability of ROLE_CAPABILITIES[role]) expect(CAPABILITIES).toContain(capability);
    for (const capability of CAPABILITIES) {
      expect(
        ROLES.some((role) => ROLE_CAPABILITIES[role].includes(capability)),
        `nobody holds ${capability}`,
      ).toBe(true);
    }
  });

  it('the owner can do everything staff can, and only the owner can change the business itself', () => {
    expect(granted('owner')).toEqual(expect.arrayContaining(granted('admin')));
    expect(ROLES.filter((role) => can(principal(role), 'business.manage'))).toEqual(['owner']);
  });

  it('the operator sees and decides, takes threads, keeps the diaries, the handymen and the landlords, but does not hand out other roles or change settings', () => {
    expect(granted('operator').sort()).toEqual([
      'approvals.decide',
      'contacts.lift_stop',
      'customers.see_contact',
      'data.erase',
      'desk.reply',
      'desk.view_all',
      'diaries.manage',
      'email.read',
      'feed.manage',
      'handymen.manage',
      'knowledge.approve',
      'knowledge.approve_reserved',
      'knowledge.edit',
      'landlords.manage',
      'offers.manage',
      'repairs.approve',
      'repairs.cancel',
      'repairs.change',
      'repairs.see_evidence',
      'repairs.sign_off',
      'showcase.manage',
      'threads.hold',
      'vitals.view',
    ]);
  });

  // Intent (the desk hub plan's answer on who sees Vitals): the founder and Ben, so an admin does not.
  it('only the founder and Ben see the desk’s vitals', () => {
    expect(ROLES.filter((role) => can(principal(role), 'vitals.view')).sort()).toEqual(['operator', 'owner']);
  });

  // Intent (HAO-723): offers are the founder's and Ben's alone, so an admin does not get them.
  it('only the founder and Ben manage offers', () => {
    expect(ROLES.filter((role) => can(principal(role), 'offers.manage')).sort()).toEqual([
      'operator',
      'owner',
    ]);
  });

  // Intent (the ask for the desk's call-back number): the office sees it, and nobody else ever does.
  it('only the office may see a customer’s own number', () => {
    expect(ROLES.filter((role) => can(principal(role), 'customers.see_contact')).sort()).toEqual([
      'admin',
      'operator',
      'owner',
    ]);
  });

  it('any admin signs an ordinary knowledge entry; a reserved one is Ben’s and the founder’s (rulings 140, 226)', () => {
    for (const role of ['owner', 'admin', 'operator'] as const) {
      expect(can(principal(role), 'knowledge.edit'), role).toBe(true);
      expect(can(principal(role), 'knowledge.approve'), role).toBe(true);
    }
    expect(can(principal('admin'), 'knowledge.approve_reserved')).toBe(false);
    expect(can(principal('operator'), 'knowledge.approve_reserved')).toBe(true);
    expect(can(principal('owner'), 'knowledge.approve_reserved')).toBe(true);
    expect(can(principal('contractor'), 'knowledge.edit')).toBe(false);
  });

  it('a handyman has his own work and nothing of the office’s', () => {
    const office: Capability[] = [
      'business.manage',
      'roles.manage',
      'settings.manage',
      'desk.view_all',
      'desk.reply',
      'approvals.decide',
      'diaries.manage',
      'handymen.manage',
      'showcase.manage',
      'feed.manage',
      'customers.see_contact',
    ];
    for (const capability of office) expect(can(principal('contractor'), capability), capability).toBe(false);
    expect(granted('contractor')).toEqual(
      expect.arrayContaining([
        'offers.respond',
        'quotes.approve_within_guardrails',
        'customers.contact_assigned',
        'jobs.report_progress',
        // He takes part in the handymen's Feed; only the office posts for Handy or takes posts down.
        'feed.take_part',
        // Ben or a handyman can take a thread (PRD.md requirement 11).
        'threads.hold',
        // He keeps his own diary; Ben keeps anyone's.
        'diary.manage_own',
      ]),
    );
  });

  it('a customer, a landlord and a tenant have only their own side; a landlord also approves at his properties', () => {
    for (const role of ['customer', 'landlord', 'tenant'] as const) {
      // A landlord's repair rights are their own side (checked against their home when used).
      for (const capability of ROLE_CAPABILITIES.owner.filter((c) => !c.startsWith('repairs.')))
        expect(can(principal(role), capability), `${role} ${capability}`).toBe(false);
      for (const capability of ROLE_CAPABILITIES.contractor)
        expect(can(principal(role), capability), `${role} ${capability}`).toBe(false);
    }
    expect(can(principal('landlord'), 'approvals.decide_own_properties')).toBe(true);
    expect(can(principal('tenant'), 'quotes.accept')).toBe(false);
  });

  // Intent: authority over a repair is for a manager and the desk; a tenant, a customer and a handyman have none.
  it('only a landlord or manager and the office hold the repair rights', () => {
    for (const capability of CAPABILITIES.filter((c) => c.startsWith('repairs.')))
      expect(ROLES.filter((role) => can(principal(role), capability)).sort(), capability).toEqual([
        'admin',
        'landlord',
        'operator',
        'owner',
      ]);
  });

  it('no role is no permission, and several roles are the sum of them', () => {
    for (const capability of CAPABILITIES) expect(can(principal(), capability)).toBe(false);
    const both = principal('contractor', 'customer');
    expect(can(both, 'offers.respond') && can(both, 'quotes.accept')).toBe(true);
    expect(() => requireCapability(principal('tenant'), 'approvals.decide')).toThrow(PermissionDeniedError);
    expect(() => requireCapability(principal('operator'), 'approvals.decide')).not.toThrow();
  });
});

describe('role assignments', () => {
  it('the seed gives each party the role it is named for, in its own business', async () => {
    for (const business of [seeded.first, seeded.second]) {
      const roles = await withBusiness(t.db, business, async (scope) => ({
        owner: (await loadPrincipal(scope, business.parties.owner))?.roles,
        operator: (await loadPrincipal(scope, business.parties.operator))?.roles,
        contractor: (await loadPrincipal(scope, business.parties.contractor))?.roles,
        landlordOrg: (await loadPrincipal(scope, business.parties.landlordOrg))?.roles,
      }));
      expect(roles).toEqual({
        owner: ['owner'],
        operator: ['operator'],
        contractor: ['contractor'],
        landlordOrg: [],
      });
    }
  });

  it('a party of one business is nobody in the other', async () => {
    const elsewhere = await withBusiness(t.db, seeded.second, (scope) =>
      loadPrincipal(scope, seeded.first.parties.owner),
    );
    expect(elsewhere).toBeNull();
    expect(await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, 'not-a-party'))).toBeNull();
  });

  it('assigning a role records who granted it, with an event; assigning it again changes nothing', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const partyId = seeded.first.parties.tenant;
    const first = await withBusiness(t.db, seeded.first, (scope) =>
      assignRole(scope, { partyId, role: 'customer', by }),
    );
    expect(first.assigned).toBe(true);
    const again = await withBusiness(t.db, seeded.first, (scope) =>
      assignRole(scope, { partyId, role: 'customer', by }),
    );
    expect(again).toEqual({ assignmentId: first.assignmentId, assigned: false });
    expect((await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, partyId)))?.roles).toEqual(
      ['customer', 'tenant'],
    );
    const recorded = await t.admin(
      `select type, actor, party_id, payload from events where subject_id = $1`,
      [first.assignmentId],
    );
    expect(recorded).toEqual([
      { type: 'role.assigned', actor: by, party_id: partyId, payload: { partyId, role: 'customer' } },
    ]);
  });

  it('revoking a role takes the permission away at once and keeps the row as history', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const partyId = seeded.first.parties.admin;
    const before = await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, partyId));
    expect(can(before!, 'roles.manage')).toBe(true);
    expect(
      await withBusiness(t.db, seeded.first, (scope) => revokeRole(scope, { partyId, role: 'admin', by })),
    ).toEqual({ revoked: true });
    expect(
      await withBusiness(t.db, seeded.first, (scope) => revokeRole(scope, { partyId, role: 'admin', by })),
    ).toEqual({ revoked: false });
    const after = await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, partyId));
    expect(after).toMatchObject({ partyId, roles: [] });
    expect(can(after!, 'roles.manage')).toBe(false);
    const rows = await t.admin(
      `select role, revoked_by, revoked_at is not null as revoked from role_assignments where party_id = $1`,
      [partyId],
    );
    expect(rows).toEqual([{ role: 'admin', revoked_by: by, revoked: true }]);
    const types = await t.admin(
      `select type from events where party_id = $1 and type like 'role.%' order by seq`,
      [partyId],
    );
    expect(types.map((r) => r.type)).toEqual(['role.assigned', 'role.revoked']);
    // The other business's admin, seeded the same way, is untouched.
    expect(
      (await withBusiness(t.db, seeded.second, (scope) => loadPrincipal(scope, seeded.second.parties.admin)))
        ?.roles,
    ).toEqual(['admin']);
  });

  it('refuses a role that is not one, and a role for a party the business does not hold', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const assign = (partyId: string, role: string) =>
      withBusiness(t.db, seeded.first, (scope) => assignRole(scope, { partyId, role: role as Role, by }));
    expect(await failure(assign(seeded.first.parties.customer, 'superuser'))).toMatch(
      /"superuser" is not a role/,
    );
    expect(await failure(assign(seeded.second.parties.customer, 'admin'))).toMatch(
      /role_assignments_party_fk/,
    );
    expect(
      await t.admin(`select 1 from role_assignments where party_id = $1 and role = 'admin'`, [
        seeded.second.parties.customer,
      ]),
    ).toEqual([]);
  });
});

// Intent (the ask for the desk's call-back number): of a customer's numbers it shows the one
// proven most recently, and the first they gave while none is proven.
describe('the number to ring a customer back on', () => {
  const by = partyActor(randomUUID());

  /** A new customer given these addresses one after another, each in its own transaction. */
  async function customer(...given: Array<{ phone?: string; email?: string; provenAt?: string }>) {
    const partyId = await withBusiness(t.db, seeded.first, (scope) =>
      createParty(scope, { createdFrom: 'whatsapp', by }),
    );
    for (const { phone, email, provenAt } of given)
      await withBusiness(t.db, seeded.first, (scope) =>
        addIdentifier(scope, {
          partyId,
          address: phone ? { kind: 'phone_e164', value: phone } : { kind: 'email', value: email! },
          source: 'whatsapp',
          ...(provenAt ? { provenOn: 'whatsapp' as const, at: new Date(provenAt) } : {}),
          by,
        }),
      );
    return partyId;
  }

  it('is the one proven most recently, else the first given; a customer with no number has none', async () => {
    const provenTwice = await customer(
      { phone: '+447700900901', provenAt: '2026-10-01T09:00:00Z' },
      { phone: '+447700900902', provenAt: '2026-10-05T09:00:00Z' },
    );
    const provenLater = await customer(
      { phone: '+447700900903' },
      { phone: '+447700900904', provenAt: '2026-10-01T09:00:00Z' },
    );
    const neverProven = await customer({ phone: '+447700900905' }, { phone: '+447700900906' });
    const emailOnly = await customer({ email: 'email.only@example.invalid' });
    const phones = await withBusiness(t.db, seeded.first, (scope) =>
      phonesOfParties(scope, [provenTwice, provenLater, neverProven, emailOnly]),
    );
    expect(Object.fromEntries(phones)).toEqual({
      [provenTwice]: '+447700900902',
      [provenLater]: '+447700900904',
      [neverProven]: '+447700900905',
    });
  });
});

describe('the auth seam', () => {
  const NOW = new Date('2026-10-06T12:00:00Z');
  const identity = (over: Partial<AuthIdentity> = {}): AuthIdentity => ({
    provider: 'clerk',
    subject: seeded.first.operatorLogin.subject,
    expiresAt: new Date('2026-10-06T13:00:00Z'),
    ...over,
  });

  it('turns an accepted credential into the party its login is linked to, with the roles they hold in that business', async () => {
    const provider = createStubAuthProvider({ 'operator-token': identity() });
    const who = await authenticate(
      t.db,
      provider,
      { credential: 'operator-token', businessId: seeded.first.businessId },
      NOW,
    );
    expect(who).toEqual({
      businessId: seeded.first.businessId,
      partyId: seeded.first.parties.operator,
      roles: ['operator'],
    });
    expect(can(who!, 'approvals.decide')).toBe(true);
  });

  it('the same login is a different party in each business, and only in a business that linked it', async () => {
    const provider = createStubAuthProvider({ token: identity() });
    const second = await authenticate(
      t.db,
      provider,
      { credential: 'token', businessId: seeded.second.businessId },
      NOW,
    );
    expect(second?.partyId).toBe(seeded.second.parties.operator);
    expect(second?.businessId).toBe(seeded.second.businessId);
  });

  it('answers nobody for no credential, an unknown one, a session that has run out, no business, and a login nobody linked', async () => {
    const provider = createStubAuthProvider({
      good: identity(),
      expired: identity({ expiresAt: NOW }),
      stranger: identity({ subject: 'user_nobodyinvited' }),
    });
    const here = seeded.first.businessId;
    const requests: Array<[string | null | undefined, string | null | undefined]> = [
      [null, here],
      [undefined, here],
      ['', here],
      ['unknown', here],
      ['expired', here],
      ['stranger', here],
      ['good', null],
      ['good', undefined],
      ['good', 'handy-services'],
      ['good', randomUUID()],
    ];
    for (const [credential, businessId] of requests) {
      expect(
        await authenticate(t.db, provider, { credential, businessId }, NOW),
        `${String(credential)} in ${String(businessId)}`,
      ).toBeNull();
    }
    expect(await authenticate(t.db, provider, { credential: 'good', businessId: here }, NOW)).not.toBeNull();
  });

  it('a linked login with no role may do nothing: there is no default role', async () => {
    const by = partyActor(seeded.second.parties.owner);
    const partyId = seeded.second.parties.admin;
    await withBusiness(t.db, seeded.second, async (scope) => {
      await linkLogin(scope, { partyId, provider: 'clerk', subject: 'user_formeradmin', by });
      await revokeRole(scope, { partyId, role: 'admin', by });
    });
    const provider = createStubAuthProvider({ token: identity({ subject: 'user_formeradmin' }) });
    const who = await authenticate(
      t.db,
      provider,
      { credential: 'token', businessId: seeded.second.businessId },
      NOW,
    );
    expect(who).toEqual({ businessId: seeded.second.businessId, partyId, roles: [] });
    for (const capability of CAPABILITIES) expect(can(who!, capability), capability).toBe(false);
  });

  it('the stub provider refuses to exist in production', () => {
    expect(() => createStubAuthProvider({}, { NODE_ENV: 'production' })).toThrow(/never production/);
  });
});

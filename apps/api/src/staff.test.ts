/**
 * The founder's staff page, through its routes: an owner invites a person by email with one role,
 * the person claims the link and holds the role, a link is good once and for seven days, taking a
 * person's logins away refuses their next request, the last owner who can sign in stays, an
 * operator is refused the page, and one business never sees another's staff. An embedded Postgres,
 * a stub login; every person and address here is invented.
 * Source: the task goal, "invite staff and give them roles from settings".
 */
import { API_ROUTES, BUSINESS_HEADER, INVITATION_CLAIM_PATH, systemActor } from '@handy-os/contracts';
import type { ApiResponse } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('staff-test');
const LOGINS = ['owner', 'operator', 'dana', 'eli', 'late', 'owner2', 'rival'] as const;
type Login = (typeof LOGINS)[number];

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let clock = NOW;

const app = () =>
  createApp({
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2026-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.owner,
      provider: 'clerk',
      subject: 'user_owner',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_operator',
      by,
    });
  });
  await withBusiness(t.db, seeded.second, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.second.parties.owner,
      provider: 'clerk',
      subject: 'user_owner2',
      by,
    });
  });
});
afterAll(() => t.close());

const call = (
  method: 'GET' | 'POST',
  path: string,
  as: Login | null,
  body?: unknown,
  business = seeded.first.businessId,
) =>
  app().request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(as ? { authorization: `Bearer ${as}` } : {}),
      [BUSINESS_HEADER]: business,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const staff = async (as: Login, business = seeded.first.businessId) =>
  (await (
    await call('GET', API_ROUTES.founderStaff.path, as, undefined, business)
  ).json()) as ApiResponse<'founderStaff'>;
const invite = (as: Login, body: unknown, business = seeded.first.businessId) =>
  call('POST', API_ROUTES.founderStaffInvite.path, as, body, business);
const revoke = (as: Login, partyId: string, body: unknown, business = seeded.first.businessId) =>
  call('POST', API_ROUTES.founderStaffRevoke.path.replace(':partyId', partyId), as, body, business);
const claim = (token: string, as: Login) =>
  app().request(`${ORIGIN}${INVITATION_CLAIM_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
const tokenOf = (made: { joinPath: string }) => made.joinPath.replace('/join/', '');
const member = async (partyId: string) => (await staff('owner')).members.find((m) => m.partyId === partyId);

describe('inviting staff and claiming the link', () => {
  let dana: string;
  let token: string;

  it('an invitation gives no role until its link is claimed, then the invited role, with its event', async () => {
    const response = await invite('owner', {
      name: 'Dana Example',
      email: 'Dana@Example.invalid',
      role: 'admin',
    });
    expect(response.status).toBe(200);
    const made = (await response.json()) as ApiResponse<'founderStaffInvite'>;
    dana = made.partyId;
    token = tokenOf(made);
    expect(made.expiresAt).toBe('2026-11-02T10:00:00.000Z');
    expect(await member(dana)).toMatchObject({
      name: 'Dana Example',
      contact: 'dana@example.invalid',
      roles: [],
      invitedAs: 'admin',
      login: 'invited',
    });
    expect((await call('GET', API_ROUTES.founderStaff.path, 'dana')).status).toBe(401);

    expect((await claim(token, 'dana')).status).toBe(200);
    expect(await member(dana)).toMatchObject({ roles: ['admin'], invitedAs: null, login: 'signed_in' });
    expect((await call('GET', API_ROUTES.founderStaff.path, 'dana')).status).toBe(200);
    const events = await withBusiness(t.db, seeded.first, async (scope) => {
      const principal = await loadPrincipal(scope, dana);
      const rows = await scope.tx
        .select({ type: schema.events.type })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.partyId, dana)));
      return { roles: principal?.roles, types: rows.map((r) => r.type) };
    });
    expect(events.roles).toEqual(['admin']);
    expect(events.types).toEqual(expect.arrayContaining(['login.invited', 'login.linked', 'role.assigned']));
  });

  it('refuses a link used a second time by another login', async () => {
    expect((await claim(token, 'eli')).status).toBe(409);
    expect((await call('GET', API_ROUTES.founderStaff.path, 'eli')).status).toBe(401);
  });

  it('refuses an expired link, and gives nothing', async () => {
    const made = (await (
      await invite('owner', { name: 'Lee Late', phone: '07700 900123', role: 'operator' })
    ).json()) as ApiResponse<'founderStaffInvite'>;
    clock = new Date(NOW.getTime() + 8 * 86_400_000);
    try {
      expect((await claim(tokenOf(made), 'late')).status).toBe(409);
      expect(await member(made.partyId)).toMatchObject({ roles: [], login: 'expired' });
    } finally {
      clock = NOW;
    }
  });

  it('refuses a role the page may not give, both contacts, none, and an unusable email', async () => {
    for (const body of [
      { name: 'X', email: 'x@example.invalid', role: 'contractor' },
      { name: 'X', email: 'x@example.invalid', phone: '07700 900124', role: 'admin' },
      { name: 'X', role: 'admin' },
    ])
      expect((await invite('owner', body)).status).toBe(400);
    const bad = await invite('owner', { name: 'X', email: 'not-an-address', role: 'admin' });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: 'contact_invalid' });
  });

  it('withdrawing every login refuses the person’s next request', async () => {
    const response = await revoke('owner', dana, { what: 'logins' });
    expect(response.status).toBe(200);
    expect((await call('GET', API_ROUTES.founderStaff.path, 'dana')).status).toBe(401);
    expect(await member(dana)).toMatchObject({ roles: ['admin'], login: 'none' });
  });

  it('taking the role away leaves the person with nothing to ask for', async () => {
    const made = (await (
      await invite('owner', { name: 'Eli Example', email: 'eli@example.invalid', role: 'admin' })
    ).json()) as ApiResponse<'founderStaffInvite'>;
    expect((await claim(tokenOf(made), 'eli')).status).toBe(200);
    expect((await revoke('owner', made.partyId, { what: 'role', role: 'admin' })).status).toBe(200);
    expect((await call('GET', API_ROUTES.founderStaff.path, 'eli')).status).toBe(403);
    expect((await revoke('owner', made.partyId, { what: 'role', role: 'admin' })).status).toBe(422);
  });
});

describe('the last owner', () => {
  it('cannot be demoted or signed out, until another owner can sign in', async () => {
    const owner = seeded.first.parties.owner;
    for (const body of [{ what: 'role', role: 'owner' }, { what: 'logins' }]) {
      const refused = await revoke('owner', owner, body);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: 'last_owner' });
    }
    expect(await member(owner)).toMatchObject({ roles: ['owner'], login: 'signed_in' });

    const second = (await (
      await invite('owner', { name: 'Fay Example', email: 'fay@example.invalid', role: 'owner' })
    ).json()) as ApiResponse<'founderStaffInvite'>;
    // An owner who has not signed in yet does not count: the invitation holds no role.
    expect((await revoke('owner', owner, { what: 'role', role: 'owner' })).status).toBe(409);
    expect((await claim(tokenOf(second), 'rival')).status).toBe(200);
    // With a second owner signed in, the first may step down; the second then cannot follow.
    expect((await revoke('owner', owner, { what: 'role', role: 'owner' })).status).toBe(200);
    expect((await revoke('rival', second.partyId, { what: 'role', role: 'owner' })).status).toBe(409);
    expect((await revoke('rival', second.partyId, { what: 'logins' })).status).toBe(409);
  });
});

describe('who may use the page, and separation between businesses', () => {
  it('refuses an operator, whose role holds no roles.manage', async () => {
    expect((await call('GET', API_ROUTES.founderStaff.path, 'operator')).status).toBe(403);
    expect((await invite('operator', { name: 'X', email: 'x@example.invalid', role: 'admin' })).status).toBe(
      403,
    );
    expect((await revoke('operator', seeded.first.parties.owner, { what: 'logins' })).status).toBe(403);
  });

  it('keeps each business’s staff apart', async () => {
    const made = (await (
      await invite(
        'owner2',
        { name: 'Gus Example', email: 'gus@example.invalid', role: 'admin' },
        seeded.second.businessId,
      )
    ).json()) as ApiResponse<'founderStaffInvite'>;
    const names = (view: ApiResponse<'founderStaff'>) => view.members.map((m) => m.name);
    expect(names(await staff('owner2', seeded.second.businessId))).toContain('Gus Example');
    expect(names(await staff('rival'))).not.toContain('Gus Example');
    // The first business's remaining owner cannot reach into the second's person, nor the second's owner the first's.
    const reach = await revoke('rival', made.partyId, { what: 'logins' });
    expect(reach.status).toBe(422);
    expect(await reach.json()).toMatchObject({ error: 'not_staff' });
    expect(
      (await revoke('owner2', seeded.first.parties.owner, { what: 'logins' }, seeded.second.businessId))
        .status,
    ).toBe(422);
    expect((await claim(tokenOf(made), 'dana')).status).toBe(200);
    expect((await staff('rival')).members.find((m) => m.partyId === made.partyId)).toBeUndefined();
  });
});

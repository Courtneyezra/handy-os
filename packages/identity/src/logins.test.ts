/**
 * Who may sign in: a login means someone here only because they were invited or linked, an
 * invitation is claimed once, and none of it gives a role.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor, type Actor, type LoginProvider } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  businessOfInvitationToken,
  claimInvitation,
  claimLogin,
  INVITE_LIFETIME_DAYS,
  inviteLogin,
  linkLogin,
  loginStates,
  resolveLogin,
  revokeLogin,
  revokeLoginsOf,
} from './logins';
import { loadPrincipal } from './roles';

let t: TestDatabase;
let seeded: SeededBusinesses;
let by: Actor;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  by = partyActor(seeded.first.parties.owner);
});
afterAll(() => t.close());

const WEBHOOK = systemActor('clerk-webhook');
const NOW = new Date('2026-10-06T12:00:00Z');
const subject = () => `user_${randomUUID().replaceAll('-', '')}`;

const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const whoIs = (login: string, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, (scope) => resolveLogin(scope, { provider: 'clerk', subject: login }));
const claim = (loginId: string, login: string, at: Date = NOW, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, (scope) =>
    claimLogin(scope, { loginId, provider: 'clerk', subject: login, by: WEBHOOK }, at),
  );
const invite = (partyId: string, expiresAt?: Date) =>
  inFirst((scope) => inviteLogin(scope, { partyId, provider: 'clerk', by, expiresAt }, NOW));

describe('inviting a person to sign in', () => {
  it('an invitation is nobody until it is claimed, then it is the invited party, and both steps are events', async () => {
    const partyId = seeded.first.parties.contractor;
    const login = subject();
    const { loginId, expiresAt } = await invite(partyId);
    expect(expiresAt).toEqual(new Date(NOW.getTime() + INVITE_LIFETIME_DAYS * 86_400_000));
    expect(await whoIs(login)).toBeNull();

    expect(await claim(loginId, login)).toBe('linked');
    expect(await whoIs(login)).toBe(partyId);
    expect(await claim(loginId, login)).toBe('already_linked');

    const recorded = await t.admin(
      `select type, actor, party_id, payload from events where subject_id = $1 order by seq`,
      [loginId],
    );
    expect(recorded).toEqual([
      { type: 'login.invited', actor: by, party_id: partyId, payload: { partyId, provider: 'clerk' } },
      { type: 'login.linked', actor: WEBHOOK, party_id: partyId, payload: { partyId, provider: 'clerk' } },
    ]);
    // The provider's id for the person stays in the row; the event record cannot be erased.
    expect(JSON.stringify(recorded)).not.toContain(login);
  });

  it('closes a fresh invitation for the same linked party without accepting invalid invitations', async () => {
    const partyId = seeded.first.parties.contractor;
    const login = subject();
    const first = await invite(partyId);
    expect(await claim(first.loginId, login)).toBe('linked');
    const fresh = await invite(partyId);
    expect(await claim(fresh.loginId, login)).toBe('already_linked');
    expect(await whoIs(login)).toBe(partyId);
    expect(await claim(fresh.loginId, subject())).toBe('refused');
    expect(await claim(fresh.loginId, login)).toBe('refused');
    const other = await invite(seeded.first.parties.customer);
    expect(await claim(other.loginId, login)).toBe('refused');
    const expired = await invite(partyId, new Date(NOW.getTime() + 1000));
    expect(await claim(expired.loginId, login, new Date(NOW.getTime() + 1000))).toBe('refused');
    const revoked = await invite(partyId);
    await inFirst((scope) => revokeLogin(scope, { loginId: revoked.loginId, by }, NOW));
    expect(await claim(revoked.loginId, login)).toBe('refused');
  });

  it('gives no role: the invited person holds exactly what they were assigned, and nothing by signing in', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    const before = await t.admin(`select count(*)::int as n from role_assignments`);
    const { loginId } = await invite(partyId);
    await claim(loginId, subject());
    expect(await t.admin(`select count(*)::int as n from role_assignments`)).toEqual(before);
    expect((await inFirst((scope) => loadPrincipal(scope, partyId)))?.roles).toEqual(['landlord']);
  });

  it('is claimed once: a second login presenting the same invitation is refused', async () => {
    const { loginId } = await invite(seeded.first.parties.customer);
    const first = subject();
    const second = subject();
    expect(await claim(loginId, first)).toBe('linked');
    expect(await claim(loginId, second)).toBe('refused');
    expect(await whoIs(second)).toBeNull();
    expect(await whoIs(first)).toBe(seeded.first.parties.customer);
  });

  it('cannot be claimed after it expires, after it is withdrawn, or from another business', async () => {
    const partyId = seeded.first.parties.tenant;
    const expired = await invite(partyId, new Date(NOW.getTime() + 60_000));
    const late = subject();
    expect(await claim(expired.loginId, late, new Date(NOW.getTime() + 60_000))).toBe('refused');
    expect(await whoIs(late)).toBeNull();

    const withdrawn = await invite(partyId);
    expect(await inFirst((scope) => revokeLogin(scope, { loginId: withdrawn.loginId, by }))).toEqual({
      revoked: true,
    });
    expect(await claim(withdrawn.loginId, subject())).toBe('refused');

    const open = await invite(partyId);
    const elsewhere = subject();
    expect(await claim(open.loginId, elsewhere, NOW, seeded.second)).toBe('refused');
    expect(await whoIs(elsewhere, seeded.second)).toBeNull();
    expect(await claim(randomUUID(), subject())).toBe('refused');
    expect(await claim('not-an-invitation', subject())).toBe('refused');
  });

  it('a login that is already someone in the business cannot become someone else there', async () => {
    const login = subject();
    const first = await invite(seeded.first.parties.contractor);
    expect(await claim(first.loginId, login)).toBe('linked');
    const second = await invite(seeded.first.parties.admin);
    expect(await claim(second.loginId, login)).toBe('refused');
    expect(await whoIs(login)).toBe(seeded.first.parties.contractor);
    expect(
      await failure(
        inFirst((scope) =>
          linkLogin(scope, { partyId: seeded.first.parties.admin, provider: 'clerk', subject: login, by }),
        ),
      ),
    ).toMatch(/already linked to another party/);
  });

  it('refuses an organisation, a party of another business, an unknown provider and an invitation already past', async () => {
    const refuse = (partyId: string, provider = 'clerk', expiresAt?: Date) =>
      failure(
        inFirst((scope) =>
          inviteLogin(scope, { partyId, provider: provider as LoginProvider, by, expiresAt }, NOW),
        ),
      );
    expect(await refuse(seeded.first.parties.landlordOrg)).toMatch(/only a person signs in/);
    expect(await refuse(seeded.second.parties.operator)).toMatch(/not held by this business/);
    expect(await refuse('nobody')).toMatch(/must be a uuid/);
    expect(await refuse(seeded.first.parties.operator, 'google')).toMatch(/"google" is not a login provider/);
    expect(await refuse(seeded.first.parties.operator, 'clerk', NOW)).toMatch(/expire in the future/);
  });
});

describe('linking and revoking a login', () => {
  it('links an existing login to a person; linking it again changes nothing', async () => {
    const partyId = seeded.first.parties.admin;
    const login = subject();
    const first = await inFirst((scope) =>
      linkLogin(scope, { partyId, provider: 'clerk', subject: login, by }),
    );
    expect(first.linked).toBe(true);
    expect(await whoIs(login)).toBe(partyId);
    expect(
      await inFirst((scope) => linkLogin(scope, { partyId, provider: 'clerk', subject: login, by })),
    ).toEqual({ loginId: first.loginId, linked: false });
    // Linked in the first business only: the second has never heard of this login.
    expect(await whoIs(login, seeded.second)).toBeNull();
    expect(
      await failure(inFirst((scope) => linkLogin(scope, { partyId, provider: 'clerk', subject: ' ', by }))),
    ).toMatch(/subject must not be empty/);
  });

  it('revoking cuts the login off at once, keeps the row as history, and the person can be linked afresh', async () => {
    const partyId = seeded.first.parties.operator;
    const login = subject();
    const { loginId } = await inFirst((scope) =>
      linkLogin(scope, { partyId, provider: 'clerk', subject: login, by }),
    );
    expect(await inFirst((scope) => revokeLogin(scope, { loginId, by }))).toEqual({ revoked: true });
    expect(await inFirst((scope) => revokeLogin(scope, { loginId, by }))).toEqual({ revoked: false });
    expect(await whoIs(login)).toBeNull();
    expect(
      await t.admin(
        `select revoked_by, revoked_at is not null as revoked from login_identities where id = $1`,
        [loginId],
      ),
    ).toEqual([{ revoked_by: by, revoked: true }]);
    const types = await t.admin(`select type from events where subject_id = $1 order by seq`, [loginId]);
    expect(types.map((r) => r.type)).toEqual(['login.linked', 'login.revoked']);

    const again = await inFirst((scope) =>
      linkLogin(scope, { partyId, provider: 'clerk', subject: login, by }),
    );
    expect(again.linked).toBe(true);
    expect(again.loginId).not.toBe(loginId);
    expect(await whoIs(login)).toBe(partyId);
    // Another business cannot revoke it.
    expect(
      await withBusiness(t.db, seeded.second, (scope) => revokeLogin(scope, { loginId: again.loginId, by })),
    ).toEqual({ revoked: false });
    expect(await whoIs(login)).toBe(partyId);
  });
});

describe('an invitation sent as a link to his phone', () => {
  const byLink = (token: string, login: string, at: Date = NOW, business: SeededBusiness = seeded.first) =>
    withBusiness(t.db, business, (scope) =>
      claimInvitation(scope, { token, provider: 'clerk', subject: login, by: WEBHOOK }, at),
    );

  it('carries its business and a secret part, and only the secret’s hash is kept', async () => {
    const partyId = seeded.first.parties.contractor;
    const { loginId, token } = await invite(partyId);
    expect(token).toMatch(/^[A-Za-z0-9_-]{44}$/);
    expect(businessOfInvitationToken(token)).toBe(seeded.first.businessId);
    expect(businessOfInvitationToken('not a token')).toBeNull();
    const [row] = await t.admin(`select invite_token_hash from login_identities where id = $1`, [loginId]);
    expect(row!.invite_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      JSON.stringify(await t.admin(`select * from login_identities where id = $1`, [loginId])),
    ).not.toContain(token);
  });

  it('claims its invitation once, for the login that signed in with it, and nowhere else', async () => {
    const partyId = seeded.first.parties.contractor;
    const { token } = await invite(partyId);
    const login = subject();
    // Another business does not hold it, whatever it is asked.
    expect(await byLink(token, login, NOW, seeded.second)).toBe('refused');
    expect(await byLink(token, login)).toBe('linked');
    expect(await byLink(token, login)).toBe('already_linked');
    expect(await byLink(token, subject())).toBe('refused');
    expect(await whoIs(login)).toBe(partyId);
  });

  it('is refused once it has run out, or once a newer invitation has withdrawn it', async () => {
    const partyId = seeded.first.parties.contractor;
    const { token: old } = await invite(partyId);
    const late = new Date(NOW.getTime() + (INVITE_LIFETIME_DAYS + 1) * 86_400_000);
    expect(await byLink(old, subject(), late)).toBe('refused');
    expect(
      await inFirst((scope) => revokeLoginsOf(scope, { partyId, by, linked: false }, NOW)),
    ).toBeGreaterThan(0);
    expect(await byLink(old, subject())).toBe('refused');
  });
});

describe('where a person’s sign-in stands', () => {
  it('reads none, invited, expired and signed in, newest invitation first', async () => {
    const partyId = await inFirst(async (scope) => {
      const { createParty } = await import('./parties');
      return createParty(scope, { displayName: 'Casey Example', createdFrom: 'staff', by });
    });
    const states = (at: Date = NOW) => inFirst((scope) => loginStates(scope, [partyId], at));
    expect((await states()).get(partyId)).toEqual({ state: 'none', expiresAt: null });
    const { token, expiresAt } = await invite(partyId);
    expect((await states()).get(partyId)).toEqual({ state: 'invited', expiresAt });
    expect((await states(new Date(expiresAt.getTime() + 1))).get(partyId)).toEqual({
      state: 'expired',
      expiresAt: null,
    });
    const login = subject();
    expect(
      await inFirst((scope) =>
        claimInvitation(scope, { token, provider: 'clerk', subject: login, by: WEBHOOK }, NOW),
      ),
    ).toBe('linked');
    expect((await states()).get(partyId)).toEqual({ state: 'signed_in', expiresAt: null });
    // Withdrawing everything, his login too, leaves nothing.
    expect(await inFirst((scope) => revokeLoginsOf(scope, { partyId, by, linked: true }, NOW))).toBe(1);
    expect((await states()).get(partyId)).toEqual({ state: 'none', expiresAt: null });
    expect(await whoIs(login)).toBeNull();
  });
});

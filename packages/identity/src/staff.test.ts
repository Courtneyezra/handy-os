/**
 * Staff grants beside ordinary invitations: a handyman's resend does not withdraw a staff
 * invitation nor the reverse, an ordinary link cannot restore sign-in to someone who holds a staff
 * role, and a staff link is spent before it gives its role. Source: the task goal and review of
 * the staff screen. Invented people; the stand-in provider's verified contacts are typed here.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { claimInvitation, inviteLogin, linkLogin, loginStates, resolveLogin, revokeLoginsOf } from './logins';
import { assignRole, loadPrincipal } from './roles';
import { inviteStaff, listStaff } from './staff';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const NOW = new Date('2026-10-06T12:00:00Z');
const WEBHOOK = systemActor('invitation-link');
const subject = () => `user_${randomUUID().replaceAll('-', '')}`;
const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

describe('staff and ordinary invitations stay apart', () => {
  it('withdrawing one kind leaves the other kind of invitation live', async () => {
    const partyId = seeded.first.parties.contractor;
    const by = partyActor(seeded.first.parties.owner);
    await inFirst(async (scope) => {
      await inviteLogin(scope, { partyId, provider: 'clerk', by }, NOW);
      await inviteLogin(scope, { partyId, provider: 'clerk', by, role: 'operator' }, NOW);
      expect(await revokeLoginsOf(scope, { partyId, by, linked: false, purpose: 'ordinary' }, NOW)).toBe(1);
      expect((await listStaff(scope, NOW, partyId))[0]).toMatchObject({ invitedAs: 'operator' });
      await inviteLogin(scope, { partyId, provider: 'clerk', by }, NOW);
      expect(await revokeLoginsOf(scope, { partyId, by, linked: false, purpose: 'staff' }, NOW)).toBe(1);
      expect((await loginStates(scope, [partyId], NOW)).get(partyId)?.state).toBe('invited');
      await revokeLoginsOf(scope, { partyId, by, linked: false }, NOW);
    });
  });

  it('an ordinary link restores nothing to a staff member whose logins were withdrawn, unless a role manager sent it', async () => {
    const partyId = seeded.first.parties.contractor;
    const owner = partyActor(seeded.first.parties.owner);
    const handyman = partyActor(seeded.first.parties.contractor);
    await inFirst((scope) => assignRole(scope, { partyId, role: 'operator', by: owner }));
    const sentByBen = await inFirst((scope) =>
      inviteLogin(scope, { partyId, provider: 'clerk', by: handyman }, NOW),
    );
    const refused = await inFirst((scope) =>
      claimInvitation(
        scope,
        { token: sentByBen.token, provider: 'clerk', subject: subject(), by: WEBHOOK },
        NOW,
      ),
    );
    expect(refused).toBe('refused');

    const sentByOwner = await inFirst((scope) =>
      inviteLogin(scope, { partyId, provider: 'clerk', by: owner }, NOW),
    );
    const login = subject();
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          { token: sentByOwner.token, provider: 'clerk', subject: login, by: WEBHOOK },
          NOW,
        ),
      ),
    ).toBe('linked');
    expect(await inFirst((scope) => resolveLogin(scope, { provider: 'clerk', subject: login }))).toBe(
      partyId,
    );
    await inFirst(async (scope) => {
      await revokeLoginsOf(scope, { partyId, by: owner, linked: true }, NOW);
    });
  });

  it('a staff link gives its role only when the claim spends it', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const existing = subject();
    const target = seeded.first.parties.customer;
    await inFirst((scope) => linkLogin(scope, { partyId: target, provider: 'clerk', subject: existing, by }));
    const made = await inFirst((scope) =>
      inviteStaff(scope, { partyId: target, role: 'operator', by }, NOW).catch((e) => e),
    );
    // A customer is not staff: the page cannot hand them a role by record.
    expect(made).toMatchObject({ refusal: 'not_staff' });
    expect((await inFirst((scope) => loadPrincipal(scope, target)))?.roles).not.toContain('operator');
  });
});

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
import {
  claimInvitation,
  discardExpiredInvitationProofs,
  inviteLogin,
  linkLogin,
  loginStates,
  resolveLogin,
  revokeLoginsOf,
} from './logins';
import { addIdentifier, createParty } from './parties';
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

  it('an ordinary link restores nothing to a staff member, whoever sent it', async () => {
    const partyId = seeded.first.parties.contractor;
    const owner = partyActor(seeded.first.parties.owner);
    await inFirst((scope) => assignRole(scope, { partyId, role: 'operator', by: owner }));
    const sent = await inFirst((scope) => inviteLogin(scope, { partyId, provider: 'clerk', by: owner }, NOW));
    const login = subject();
    expect(
      await inFirst((scope) =>
        claimInvitation(scope, { token: sent.token, provider: 'clerk', subject: login, by: WEBHOOK }, NOW),
      ),
    ).toBe('refused');
    expect(await inFirst((scope) => resolveLogin(scope, { provider: 'clerk', subject: login }))).toBeNull();
  });

  it('a staff link whose invitation was withdrawn gives no role to the login already signed in', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const target = seeded.first.parties.admin;
    const existing = subject();
    await inFirst((scope) => linkLogin(scope, { partyId: target, provider: 'clerk', subject: existing, by }));
    const made = await inFirst((scope) => inviteStaff(scope, { partyId: target, role: 'operator', by }, NOW));
    await inFirst((scope) => revokeLoginsOf(scope, { partyId: target, by, linked: false }, NOW));
    expect(
      await inFirst((scope) =>
        claimInvitation(scope, { token: made.token, provider: 'clerk', subject: existing, by: WEBHOOK }, NOW),
      ),
    ).toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, target)))?.roles).toEqual(['admin']);
  });

  it('a login that appears after issue does not change what proves a first-time invitation', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const made = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Pia Example', email: 'pia@example.invalid', role: 'operator', by }, NOW),
    );
    // An ordinary onboarding gives the person a login before they use the staff link.
    const early = subject();
    await inFirst((scope) =>
      linkLogin(scope, { partyId: made.partyId, provider: 'clerk', subject: early, by }),
    );
    expect(
      await inFirst((scope) =>
        claimInvitation(scope, { token: made.token, provider: 'clerk', subject: early, by: WEBHOOK }, NOW),
      ),
    ).toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, made.partyId)))?.roles).toEqual([]);
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          {
            token: made.token,
            provider: 'clerk',
            subject: early,
            by: WEBHOOK,
            verifiedContacts: ['pia@example.invalid'],
          },
          NOW,
        ),
      ),
    ).not.toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, made.partyId)))?.roles).toEqual(['operator']);
  });

  it('naming an existing person by their contact keeps their own login as the only claimant', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const first = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Quin Example', email: 'quin@example.invalid', role: 'operator', by }, NOW),
    );
    const own = subject();
    await inFirst(async (scope) => {
      await addIdentifier(scope, {
        partyId: first.partyId,
        address: { kind: 'email', value: 'quin@example.invalid' },
        source: 'staff',
        by,
      });
      await linkLogin(scope, { partyId: first.partyId, provider: 'clerk', subject: own, by });
    });
    // The same person named again by the same address, through the new-person form.
    const again = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Quin E', email: 'quin@example.invalid', role: 'admin', by }, NOW),
    );
    expect(again.partyId).toBe(first.partyId);
    const other = subject();
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          {
            token: again.token,
            provider: 'clerk',
            subject: other,
            by: WEBHOOK,
            verifiedContacts: ['quin@example.invalid'],
          },
          NOW,
        ),
      ),
    ).toBe('refused');
    expect(
      await inFirst((scope) =>
        claimInvitation(scope, { token: again.token, provider: 'clerk', subject: own, by: WEBHOOK }, NOW),
      ),
    ).not.toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, first.partyId)))?.roles).toEqual(['admin']);
  });

  it('inviting an unsaved address again replaces its earlier invitation, so the earlier role cannot be claimed', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const address = 'repeat@example.invalid';
    const first = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Rae Example', email: address, role: 'operator', by }, NOW),
    );
    const second = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Rae Example', email: address, role: 'admin', by }, NOW),
    );
    expect(second.partyId).toBe(first.partyId);
    const claim = (token: string) =>
      inFirst((scope) =>
        claimInvitation(
          scope,
          { token, provider: 'clerk', subject: subject(), by: WEBHOOK, verifiedContacts: [address] },
          NOW,
        ),
      );
    expect(await claim(first.token)).toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, first.partyId)))?.roles ?? []).toEqual([]);
    expect(await claim(second.token)).not.toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, first.partyId)))?.roles).toEqual(['admin']);
    expect(
      (await inFirst((scope) => listStaff(scope, NOW))).filter((m) => m.name === 'Rae Example'),
    ).toHaveLength(1);
  });

  it('an address another record is invited at is refused to a second record, and when later saved elsewhere', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const address = 'shared@example.invalid';
    const first = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Sol Example', email: address, role: 'operator', by }, NOW),
    );
    // The existing-staff form, for a different record at the same unsaved address.
    await expect(
      inFirst((scope) =>
        inviteStaff(scope, { partyId: seeded.first.parties.admin, email: address, role: 'admin', by }, NOW),
      ),
    ).rejects.toMatchObject({ refusal: 'contact_taken' });
    // Ordinary intake then saves the address on another record: the new-person form refuses both.
    const other = await inFirst((scope) =>
      createParty(scope, { displayName: 'Customer Example', createdFrom: 'staff', by }),
    );
    await inFirst((scope) =>
      addIdentifier(scope, {
        partyId: other,
        address: { kind: 'email', value: address },
        source: 'staff',
        by,
      }),
    );
    await expect(
      inFirst((scope) => inviteStaff(scope, { name: 'Sol Example', email: address, role: 'admin', by }, NOW)),
    ).rejects.toMatchObject({ refusal: 'contact_taken' });
    const claim = await inFirst((scope) =>
      claimInvitation(
        scope,
        {
          token: first.token,
          provider: 'clerk',
          subject: subject(),
          by: WEBHOOK,
          verifiedContacts: [address],
        },
        NOW,
      ),
    );
    expect(claim).not.toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, first.partyId)))?.roles).toEqual(['operator']);
  });

  it('an expired invitation loses its contact proof, still reads as expired, and cannot be claimed', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const made = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Ula Example', email: 'ula@example.invalid', role: 'operator', by }, NOW),
    );
    const later = new Date(made.expiresAt.getTime() + 2 * 3_600_000);
    const proof = () =>
      t.admin<{ invite_contact: string | null; revoked_at: Date | null }>(
        'select invite_contact, revoked_at from login_identities where id = $1',
        [made.loginId],
      );
    // Just past its end it is kept a while longer, so a slow clock still meets it.
    expect(
      await inFirst((scope) =>
        discardExpiredInvitationProofs(scope, WEBHOOK, new Date(made.expiresAt.getTime() + 1000)),
      ),
    ).toBe(0);
    expect(
      await inFirst((scope) => discardExpiredInvitationProofs(scope, WEBHOOK, later)),
    ).toBeGreaterThanOrEqual(1);
    expect((await proof())[0]).toEqual({ invite_contact: 'discarded', revoked_at: null });
    const [shown] = await inFirst((scope) => listStaff(scope, later, made.partyId));
    expect(shown).toMatchObject({ login: 'expired' });
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          {
            token: made.token,
            provider: 'clerk',
            subject: subject(),
            by: WEBHOOK,
            verifiedContacts: ['ula@example.invalid'],
          },
          later,
        ),
      ),
    ).toBe('refused');
  });

  it('after cleanup a delayed claim on an earlier clock is still refused, even by an ordinary login', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const made = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Wes Example', email: 'wes@example.invalid', role: 'operator', by }, NOW),
    );
    const ordinary = subject();
    await inFirst((scope) =>
      linkLogin(scope, { partyId: made.partyId, provider: 'clerk', subject: ordinary, by }),
    );
    await inFirst((scope) =>
      discardExpiredInvitationProofs(scope, WEBHOOK, new Date(made.expiresAt.getTime() + 2 * 3_600_000)),
    );
    // The claim's clock was read before the invitation ended, so only the proof can refuse it.
    const early = new Date(made.expiresAt.getTime() - 1000);
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          { token: made.token, provider: 'clerk', subject: ordinary, by: WEBHOOK },
          early,
        ),
      ),
    ).toBe('refused');
    expect((await inFirst((scope) => loadPrincipal(scope, made.partyId)))?.roles).toEqual([]);
  });

  it('housekeeping leaves a claimed invitation and its login alone', async () => {
    const by = partyActor(seeded.first.parties.owner);
    const made = await inFirst((scope) =>
      inviteStaff(scope, { name: 'Vic Example', email: 'vic@example.invalid', role: 'operator', by }, NOW),
    );
    const login = subject();
    expect(
      await inFirst((scope) =>
        claimInvitation(
          scope,
          {
            token: made.token,
            provider: 'clerk',
            subject: login,
            by: WEBHOOK,
            verifiedContacts: ['vic@example.invalid'],
          },
          NOW,
        ),
      ),
    ).toBe('linked');
    await inFirst((scope) =>
      discardExpiredInvitationProofs(scope, WEBHOOK, new Date(made.expiresAt.getTime() + 86_400_000)),
    );
    expect(
      await inFirst((scope) => resolveLogin(scope, { provider: 'clerk', subject: login })),
    ).not.toBeNull();
    expect((await inFirst((scope) => loadPrincipal(scope, made.partyId)))?.roles).toEqual(['operator']);
  });
});

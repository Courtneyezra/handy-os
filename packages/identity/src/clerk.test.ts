/**
 * The Clerk adapter, against a stand-in Clerk made of a key pair generated here: session tokens,
 * configuration, webhook signatures, and an invitation claimed end to end. No key from anywhere and
 * no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { SignJWT } from 'jose';
import { authenticate } from './auth';
import {
  applyClerkWebhook,
  ClerkConfigError,
  clerkInvitationMetadata,
  ClerkWebhookNotConfiguredError,
  ClerkWebhookVerificationError,
  createClerkAuthProvider,
  loadClerkConfig,
  verifyClerkWebhook,
} from './clerk';
import { inviteLogin } from './logins';
import { createTestClerk, TEST_ORIGIN, type TestClerk, type TestWebhook } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
let clerk: TestClerk;
let other: TestClerk;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  clerk = await createTestClerk();
  other = await createTestClerk();
});
afterAll(() => t.close());

const NOW = new Date('2026-10-06T12:00:00Z');
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe('a Clerk session token', () => {
  const provider = () => createClerkAuthProvider(clerk.config, { now: () => NOW });

  it('signed by the configured key is that user’s login until it expires', async () => {
    const token = await clerk.sessionToken({ subject: 'user_abc', now: NOW });
    expect(await provider().authenticate(token)).toEqual({
      provider: 'clerk',
      subject: 'user_abc',
      expiresAt: at(60),
    });
    const later = createClerkAuthProvider(clerk.config, { now: () => at(120) });
    expect(await later.authenticate(token)).toBeNull();
  });

  it('is verified the same against the key as a JWKS', async () => {
    const withJwks = createClerkAuthProvider(
      { verificationKey: { jwks: clerk.jwks }, authorizedParties: [TEST_ORIGIN] },
      { now: () => NOW },
    );
    expect(
      (await withJwks.authenticate(await clerk.sessionToken({ subject: 'user_abc', now: NOW })))?.subject,
    ).toBe('user_abc');
    expect(
      await withJwks.authenticate(await other.sessionToken({ subject: 'user_abc', now: NOW })),
    ).toBeNull();
  });

  it('is refused when another key signed it, when it is unsigned or signed with a shared secret, and when it is not a token', async () => {
    const claims = { sub: 'user_abc', sid: 'sess_1', exp: Math.floor(at(60).getTime() / 1000) };
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
    const refused = [
      await other.sessionToken({ subject: 'user_abc', now: NOW }),
      `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.`,
      await new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256' })
        .sign(new TextEncoder().encode('x'.repeat(32))),
      'not-a-token',
      'a.b.c',
      '',
    ];
    for (const token of refused) expect(await provider().authenticate(token), token).toBeNull();
    // A good token with its payload swapped keeps a signature that no longer matches.
    const [header, , signature] = (await clerk.sessionToken({ subject: 'user_abc', now: NOW })).split('.');
    expect(await provider().authenticate(`${header}.${encode(claims)}.${signature}`)).toBeNull();
  });

  it('is refused when it is not yet valid, is not a session token, is for a pending session, or was issued to another origin', async () => {
    const token = (claims: Record<string, unknown>) =>
      clerk.sessionToken({ subject: 'user_abc', now: NOW, claims });
    const refused = {
      'not yet valid': await token({ nbf: Math.floor(at(600).getTime() / 1000) }),
      'no session': await token({ sid: undefined }),
      'no user': await token({ sub: undefined }),
      'no expiry': await token({ exp: undefined }),
      'pending session': await token({ sts: 'pending' }),
      'another origin': await token({ azp: 'https://evil.example.invalid' }),
    };
    for (const [why, credential] of Object.entries(refused))
      expect(await provider().authenticate(credential), why).toBeNull();
    // A token from a native app names no origin; an active session says so or says nothing.
    expect(await provider().authenticate(await token({ azp: undefined }))).not.toBeNull();
    expect(await provider().authenticate(await token({ sts: 'active' }))).not.toBeNull();
  });

  it('throws rather than refuses when the configured key is not a key: it could not check', async () => {
    const broken = createClerkAuthProvider({ verificationKey: { pem: 'not a key' }, authorizedParties: [] });
    await expect(broken.authenticate(await clerk.sessionToken({ subject: 'user_abc' }))).rejects.toThrow();
  });
});

describe('the Clerk configuration', () => {
  it('is absent outside production when nothing is set, so tests and local work need no keys', () => {
    expect(loadClerkConfig({})).toBeNull();
    expect(loadClerkConfig({ NODE_ENV: 'test', CLERK_JWT_KEY: '  ' })).toBeNull();
  });

  it('stops production at startup, naming every variable that is missing', () => {
    expect(() => loadClerkConfig({ NODE_ENV: 'production' })).toThrow(ClerkConfigError);
    expect(() => loadClerkConfig({ NODE_ENV: 'production' })).toThrow(
      /CLERK_JWT_KEY \(or CLERK_JWKS\), CLERK_AUTHORIZED_PARTIES, CLERK_WEBHOOK_SIGNING_SECRET.*will not start/,
    );
    const noSecret = { ...clerk.env, CLERK_WEBHOOK_SIGNING_SECRET: '' };
    expect(() => loadClerkConfig({ NODE_ENV: 'production', ...noSecret })).toThrow(
      /set CLERK_WEBHOOK_SIGNING_SECRET\./,
    );
  });

  it('refuses a half-set configuration anywhere, and a key given twice', () => {
    expect(() => loadClerkConfig({ CLERK_JWT_KEY: clerk.env.CLERK_JWT_KEY })).toThrow(
      /CLERK_AUTHORIZED_PARTIES, CLERK_WEBHOOK_SIGNING_SECRET/,
    );
    expect(() => loadClerkConfig({ ...clerk.env, CLERK_JWKS: JSON.stringify(clerk.jwks) })).toThrow(
      /not both/,
    );
    const noKey = { ...clerk.env, CLERK_JWT_KEY: '' };
    expect(() => loadClerkConfig({ ...noKey, CLERK_JWKS: '{' })).toThrow(/not JSON/);
    expect(() => loadClerkConfig({ ...noKey, CLERK_JWKS: '{}' })).toThrow(/not a JWKS/);
  });

  it('reads a full configuration, with the key as PEM (line breaks escaped or not) or as a JWKS', async () => {
    const token = await clerk.sessionToken({ subject: 'user_abc' });
    const { CLERK_JWT_KEY: pem, ...rest } = clerk.env;
    const environments = [
      { NODE_ENV: 'production', ...clerk.env },
      { ...rest, CLERK_JWT_KEY: pem!.replaceAll('\n', '\\n') },
      { ...rest, CLERK_JWKS: JSON.stringify(clerk.jwks) },
      { ...clerk.env, CLERK_AUTHORIZED_PARTIES: ` https://other.example.invalid , ${TEST_ORIGIN} ` },
    ];
    for (const env of environments) {
      const config = loadClerkConfig(env);
      expect(config?.webhookSigningSecret).toBe(clerk.config.webhookSigningSecret);
      expect(config?.authorizedParties).toContain(TEST_ORIGIN);
      expect((await createClerkAuthProvider(config!).authenticate(token))?.subject).toBe('user_abc');
    }
  });
});

describe('a Clerk webhook', () => {
  const user = { id: 'user_abc', public_metadata: {} };
  const deliver = (
    event: Partial<TestWebhook> = {},
    secret: string | null = clerk.config.webhookSigningSecret,
  ) => {
    const { body, headers } = clerk.webhook({ type: 'user.created', data: user, now: NOW, ...event });
    return {
      secret,
      id: headers['svix-id'],
      timestamp: headers['svix-timestamp'],
      signature: headers['svix-signature'],
      body,
    };
  };

  it('with Clerk’s signature is read', () => {
    const delivery = deliver();
    expect(verifyClerkWebhook(delivery, NOW)).toEqual({
      deliveryId: delivery.id,
      type: 'user.created',
      data: user,
    });
    // While a secret is being rotated the header carries more than one signature.
    const rotated = { ...delivery, signature: `v1,${'A'.repeat(43)}= ${delivery.signature} v2,xyz` };
    expect(verifyClerkWebhook(rotated, NOW).type).toBe('user.created');
  });

  it('is refused unread when no signing secret is configured', () => {
    for (const secret of [null, undefined, '', '  ', 'whsec_']) {
      expect(() => verifyClerkWebhook({ ...deliver(), secret }, NOW)).toThrow(ClerkWebhookNotConfiguredError);
    }
  });

  it('is refused when it is signed with another secret, altered, replayed late, or missing a header', () => {
    const good = deliver();
    const refused = {
      forged: deliver({ secret: other.config.webhookSigningSecret }),
      'body altered': { ...good, body: good.body.replace('user_abc', 'user_xyz') },
      'id altered': { ...good, id: 'msg_other' },
      'timestamp altered': { ...good, timestamp: String(Number(good.timestamp) + 1) },
      stale: deliver({ now: at(-301) }),
      'from the future': deliver({ now: at(301) }),
      'no id': { ...good, id: null },
      'no timestamp': { ...good, timestamp: undefined },
      'no signature': { ...good, signature: '' },
      'timestamp not a number': { ...good, timestamp: 'now' },
      'signature of another version': { ...good, signature: good.signature!.replace('v1,', 'v2,') },
    };
    for (const [why, delivery] of Object.entries(refused))
      expect(() => verifyClerkWebhook(delivery, NOW), why).toThrow(ClerkWebhookVerificationError);
    expect(verifyClerkWebhook(deliver({ now: at(-299) }), NOW).type).toBe('user.created');
  });
});

describe('signing up at Clerk', () => {
  const counts = () =>
    t.admin(
      `select (select count(*) from parties)::int as parties,
              (select count(*) from login_identities)::int as logins,
              (select count(*) from role_assignments)::int as roles`,
    );
  const event = (type: string, data: Record<string, unknown>) =>
    verifyClerkWebhook(
      (() => {
        const { body, headers } = clerk.webhook({ type, data, now: NOW });
        return {
          secret: clerk.config.webhookSigningSecret,
          id: headers['svix-id'],
          timestamp: headers['svix-timestamp'],
          signature: headers['svix-signature'],
          body,
        };
      })(),
      NOW,
    );
  const signIn = async (subject: string, businessId: string) =>
    authenticate(
      t.db,
      createClerkAuthProvider(clerk.config, { now: () => NOW }),
      { credential: await clerk.sessionToken({ subject, now: NOW }), businessId },
      NOW,
    );

  it('without an invitation creates nothing: no party, no login, no role, and nobody is signed in', async () => {
    const before = await counts();
    const strangers = [
      event('user.created', { id: 'user_stranger', public_metadata: {} }),
      event('user.created', { id: 'user_stranger', public_metadata: { handy_os: 'admin' } }),
      event('user.created', { id: 'user_stranger', public_metadata: { handy_os: { role: 'owner' } } }),
      event('user.created', { id: 'user_stranger' }),
      event('session.created', { id: 'sess_1', user_id: 'user_stranger' }),
      event('user.deleted', { id: 'user_stranger', deleted: true }),
    ];
    for (const stranger of strangers) expect(await applyClerkWebhook(t.db, stranger, NOW)).toBe('ignored');
    // A pointer at an invitation that does not exist is refused, in a business that does or does not.
    for (const businessId of [seeded.first.businessId, randomUUID()]) {
      const pointer = clerkInvitationMetadata({ businessId, loginId: randomUUID() });
      expect(
        await applyClerkWebhook(
          t.db,
          event('user.created', { id: 'user_stranger', public_metadata: pointer }),
          NOW,
        ),
      ).toBe('refused');
    }
    expect(await counts()).toEqual(before);
    expect(await signIn('user_stranger', seeded.first.businessId)).toBeNull();
    expect(await signIn('user_stranger', seeded.second.businessId)).toBeNull();
  });

  it('with an invitation makes the new login the invited person, with the roles they were given and no others', async () => {
    const partyId = seeded.first.parties.contractor;
    const { loginId } = await withBusiness(t.db, seeded.first, (scope) =>
      inviteLogin(scope, { partyId, provider: 'clerk', by: partyActor(seeded.first.parties.operator) }, NOW),
    );
    const metadata = clerkInvitationMetadata({ businessId: seeded.first.businessId, loginId });
    expect(await signIn('user_handyman', seeded.first.businessId)).toBeNull();

    const created = event('user.created', { id: 'user_handyman', public_metadata: metadata });
    expect(await applyClerkWebhook(t.db, created, NOW)).toBe('linked');
    // Clerk retries a delivery, and sends user.updated with the same metadata: nothing changes.
    expect(await applyClerkWebhook(t.db, created, NOW)).toBe('already_linked');
    expect(
      await applyClerkWebhook(
        t.db,
        event('user.updated', { id: 'user_handyman', public_metadata: metadata }),
        NOW,
      ),
    ).toBe('already_linked');

    expect(await signIn('user_handyman', seeded.first.businessId)).toEqual({
      businessId: seeded.first.businessId,
      partyId,
      roles: ['contractor'],
    });
    expect(await signIn('user_handyman', seeded.second.businessId)).toBeNull();
    // The invitation is spent: another new user carrying the same pointer is refused.
    expect(
      await applyClerkWebhook(
        t.db,
        event('user.created', { id: 'user_impostor', public_metadata: metadata }),
        NOW,
      ),
    ).toBe('refused');
    expect(await signIn('user_impostor', seeded.first.businessId)).toBeNull();
  });
});

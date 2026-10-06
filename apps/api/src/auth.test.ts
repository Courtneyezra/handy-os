/**
 * The auth middleware and Clerk's webhook, over two seeded businesses and a stand-in Clerk. No keys
 * and no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  can,
  clerkInvitationMetadata,
  createStubAuthProvider,
  inviteLogin,
  type Principal,
} from '@handy-os/identity';
import { createTestClerk, type TestClerk } from '@handy-os/identity/testing';
import {
  authenticateRequest,
  BUSINESS_HEADER,
  createAuthFromEnv,
  credentialOf,
  requireAuth,
  type Auth,
} from './auth';
import { handleClerkWebhook } from './webhooks';

let t: TestDatabase;
let seeded: SeededBusinesses;
let clerk: TestClerk;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  clerk = await createTestClerk();
});
afterAll(() => t.close());

const URL = 'https://api.handy-os.example.invalid/v1/whoami';
const get = (headers: Record<string, string> = {}) => new Request(URL, { headers });

describe('the credential a request carries', () => {
  it('is its bearer token, or the session cookie', () => {
    expect(credentialOf(get({ authorization: 'Bearer abc.def.ghi' }))).toBe('abc.def.ghi');
    expect(credentialOf(get({ authorization: 'bearer   abc' }))).toBe('abc');
    expect(credentialOf(get({ cookie: 'theme=dark; __session=abc.def.ghi; other=1' }))).toBe('abc.def.ghi');
    expect(credentialOf(get())).toBeNull();
    expect(credentialOf(get({ cookie: 'theme=dark; x__session=abc; __session=' }))).toBeNull();
  });

  it('is never the cookie when an Authorization header was sent, even one that is not a bearer token', () => {
    expect(credentialOf(get({ authorization: 'Bearer header', cookie: '__session=cookie' }))).toBe('header');
    expect(credentialOf(get({ authorization: 'Basic dXNlcjpwYXNz', cookie: '__session=cookie' }))).toBeNull();
    expect(credentialOf(get({ authorization: 'Bearer', cookie: '__session=cookie' }))).toBeNull();
  });
});

describe('the auth middleware', () => {
  const stub = (): Auth => ({
    db: t.db,
    provider: createStubAuthProvider({
      operator: {
        provider: 'clerk',
        subject: seeded.first.operatorLogin.subject,
        expiresAt: new Date(Date.now() + 60_000),
      },
      stranger: {
        provider: 'clerk',
        subject: 'user_nobodyinvited',
        expiresAt: new Date(Date.now() + 60_000),
      },
    }),
    clerkWebhookSigningSecret: null,
  });
  const whoami = (auth: Auth) => {
    const seen: Principal[] = [];
    const handler = requireAuth(auth, (_request, principal) => {
      seen.push(principal);
      return Response.json({ partyId: principal.partyId, roles: principal.roles });
    });
    return { handler, seen };
  };

  it('hands the handler the party the login is linked to in the business the request names', async () => {
    const { handler, seen } = whoami(stub());
    const response = await handler(
      get({ authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ partyId: seeded.first.parties.operator, roles: ['operator'] });
    expect(can(seen[0]!, 'desk.view_all')).toBe(true);
    expect(can(seen[0]!, 'roles.manage')).toBe(false);
  });

  it('answers 401, without calling the handler, for no credential, a bad one, no business, and a login nobody invited', async () => {
    const { handler, seen } = whoami(stub());
    const business = { [BUSINESS_HEADER]: seeded.first.businessId };
    const requests = [
      get(business),
      get({ authorization: 'Bearer wrong', ...business }),
      get({ authorization: 'Bearer operator' }),
      get({ authorization: 'Bearer operator', [BUSINESS_HEADER]: 'handy-services' }),
      get({ authorization: 'Bearer stranger', ...business }),
      get({ authorization: 'Bearer stranger', [BUSINESS_HEADER]: seeded.second.businessId }),
    ];
    for (const request of requests) {
      const response = await handler(request);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'unauthenticated' });
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
    }
    expect(seen).toEqual([]);
  });

  it('with no provider configured, everyone is nobody: there is no fallback user', async () => {
    const auth = createAuthFromEnv(t.db, {});
    expect(auth.provider).toBeNull();
    expect(auth.clerkWebhookSigningSecret).toBeNull();
    const request = get({ authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId });
    expect(await authenticateRequest(auth, request)).toBeNull();
  });

  it('will not start in production without Clerk’s keys', () => {
    expect(() => createAuthFromEnv(t.db, { NODE_ENV: 'production' })).toThrow(
      /CLERK_JWT_KEY.*CLERK_AUTHORIZED_PARTIES.*CLERK_WEBHOOK_SIGNING_SECRET/,
    );
  });

  it('configured from the environment, accepts a Clerk session token as a bearer token or the session cookie', async () => {
    const auth = createAuthFromEnv(t.db, { NODE_ENV: 'production', ...clerk.env });
    const { handler } = whoami(auth);
    const subject = seeded.second.operatorLogin.subject;
    const token = await clerk.sessionToken({ subject });
    const business = { [BUSINESS_HEADER]: seeded.second.businessId };
    const credentials: Array<Record<string, string>> = [
      { authorization: `Bearer ${token}` },
      { cookie: `__session=${token}` },
    ];
    for (const credential of credentials) {
      const response = await handler(get({ ...credential, ...business }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ partyId: seeded.second.parties.operator, roles: ['operator'] });
    }
    const expired = await clerk.sessionToken({ subject, now: new Date(Date.now() - 3_600_000) });
    expect((await handler(get({ authorization: `Bearer ${expired}`, ...business }))).status).toBe(401);
    const forged = await (await createTestClerk()).sessionToken({ subject });
    expect((await handler(get({ authorization: `Bearer ${forged}`, ...business }))).status).toBe(401);
  });
});

describe('Clerk’s webhook', () => {
  const HOOK = 'https://api.handy-os.example.invalid/webhooks/clerk';
  const auth = (): Auth => createAuthFromEnv(t.db, clerk.env);
  const post = (delivery: { body: string; headers: Record<string, string> }) =>
    new Request(HOOK, { method: 'POST', body: delivery.body, headers: delivery.headers });
  const user = (public_metadata: Record<string, unknown> = {}) => ({
    type: 'user.created',
    data: { id: 'user_newhandyman', public_metadata },
  });

  it('is refused when no signing secret is configured, whatever it carries', async () => {
    const unconfigured = { db: t.db, clerkWebhookSigningSecret: null };
    const response = await handleClerkWebhook(unconfigured, post(clerk.webhook(user())));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'webhook_not_configured' });
  });

  it('is refused when the signature is not Clerk’s, and is only ever a POST', async () => {
    const forged = clerk.webhook({ ...user(), secret: 'whsec_c29tZW9uZSBlbHNlJ3Mgc2VjcmV0' });
    expect((await handleClerkWebhook(auth(), post(forged))).status).toBe(400);
    const good = clerk.webhook(user());
    const unsigned = new Request(HOOK, { method: 'POST', body: good.body });
    expect((await handleClerkWebhook(auth(), unsigned)).status).toBe(400);
    const altered = { ...good, body: good.body.replace('user_newhandyman', 'user_someoneelse') };
    expect((await handleClerkWebhook(auth(), post(altered))).status).toBe(400);
    expect((await handleClerkWebhook(auth(), new Request(HOOK, { headers: good.headers }))).status).toBe(405);
  });

  it('links an invited sign-up to its invitation, and makes nothing of an uninvited one', async () => {
    const uninvited = await handleClerkWebhook(auth(), post(clerk.webhook(user())));
    expect(uninvited.status).toBe(200);
    expect(await uninvited.json()).toEqual({ outcome: 'ignored' });

    const partyId = seeded.first.parties.contractor;
    const { loginId } = await withBusiness(t.db, seeded.first, (scope) =>
      inviteLogin(scope, { partyId, provider: 'clerk', by: partyActor(seeded.first.parties.owner) }),
    );
    const invited = clerk.webhook(
      user(clerkInvitationMetadata({ businessId: seeded.first.businessId, loginId })),
    );
    const response = await handleClerkWebhook(auth(), post(invited));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'linked' });
    expect(await (await handleClerkWebhook(auth(), post(invited))).json()).toEqual({
      outcome: 'already_linked',
    });

    const request = get({
      authorization: `Bearer ${await clerk.sessionToken({ subject: 'user_newhandyman' })}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
    });
    expect(await authenticateRequest(auth(), request)).toEqual({
      businessId: seeded.first.businessId,
      partyId,
      roles: ['contractor'],
    });
  });
});
